import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: mocked.getSupabaseUserOrNull,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { GET } from "./route";

describe("GET /api/model-catalog", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  function signedIn() {
    mocked.createSupabaseServerClient.mockResolvedValue({ rpc: mocked.rpc });
    mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-1" });
  }

  it("reads the catalog with the user's client and returns per-million display prices", async () => {
    signedIn();
    mocked.rpc.mockResolvedValue({
      data: [
        {
          provider: "openrouter",
          model_id: "openrouter/anthropic/claude-opus-5.5",
          canonical_slug: "anthropic/claude-opus-5.5-20261101",
          name: "Anthropic: Claude Opus 5.5",
          context_length: 1_000_000,
          max_completion_tokens: 128_000,
          pricing: { prompt: "0.000005", completion: "0.000025" },
          foreman_capable: true,
          tool_calling: true,
          delisted: false,
          last_seen_at: "2026-12-13T00:00:00Z",
        },
        {
          provider: "openrouter",
          model_id: "openrouter/acme/unpriced",
          canonical_slug: null,
          name: null,
          context_length: null,
          max_completion_tokens: null,
          pricing: null,
          foreman_capable: false,
          delisted: true,
          last_seen_at: "2026-12-01T00:00:00Z",
        },
      ],
      error: null,
    });

    const response = await GET();

    expect(response.status).toBe(200);
    expect(mocked.rpc).toHaveBeenCalledWith("list_provider_model_catalog");
    await expect(response.json()).resolves.toEqual({
      models: [
        {
          id: "openrouter/anthropic/claude-opus-5.5",
          name: "Anthropic: Claude Opus 5.5",
          contextLength: 1_000_000,
          inputPerMillion: 5,
          outputPerMillion: 25,
          foremanCapable: true,
          toolCalling: true,
          delisted: false,
        },
        {
          id: "openrouter/acme/unpriced",
          name: null,
          contextLength: null,
          inputPerMillion: null,
          outputPerMillion: null,
          foremanCapable: false,
          // The row had no `tool_calling` (a database before the bot model migration).
          toolCalling: false,
          delisted: true,
        },
      ],
    });
  });

  it("returns more models than PostgREST's 1000-row cap from the single JSON value", async () => {
    signedIn();
    const rows = Array.from({ length: 1500 }, (_, index) => ({
      provider: "openrouter",
      model_id: `openrouter/bulk/model-${index}`,
      canonical_slug: null,
      name: `Bulk ${index}`,
      context_length: 128_000,
      max_completion_tokens: null,
      pricing: { prompt: "0.000001", completion: "0.000002" },
      foreman_capable: true,
      delisted: false,
      last_seen_at: "2026-12-13T00:00:00Z",
    }));
    mocked.rpc.mockResolvedValue({ data: rows, error: null });

    const response = await GET();

    expect(response.status).toBe(200);
    const { models } = await response.json();
    expect(models).toHaveLength(1500);
    expect(models[1499]).toMatchObject({ id: "openrouter/bulk/model-1499", inputPerMillion: 1 });
  });

  it("refuses an answer that is not the catalog array", async () => {
    signedIn();
    mocked.rpc.mockResolvedValue({ data: { models: [] }, error: null });

    const response = await GET();

    expect(response.status).toBe(500);
  });

  it("requires a signed-in user", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue({ rpc: mocked.rpc });
    mocked.getSupabaseUserOrNull.mockResolvedValue(null);

    const response = await GET();

    expect(response.status).toBe(401);
    expect(mocked.rpc).not.toHaveBeenCalled();
  });

  it("does not cache a failed read", async () => {
    signedIn();
    mocked.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });

    const response = await GET();

    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});

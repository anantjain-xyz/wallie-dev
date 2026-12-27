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

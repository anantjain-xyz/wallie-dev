import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  checkProviderKey: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  encryptSecretValue: vi.fn((value: string) => `encrypted:${value}`),
  getSupabaseUserOrNull: vi.fn(),
  listOpenCodeProviderCredentialMeta: vi.fn(),
}));

vi.mock("@/lib/agent-credentials/provider-key-check", () => ({
  checkProviderKey: mocked.checkProviderKey,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: mocked.getSupabaseUserOrNull,
}));

vi.mock("@/lib/secrets/crypto", () => ({
  encryptSecretValue: mocked.encryptSecretValue,
}));

vi.mock("@/lib/opencode/tokens", () => ({
  listOpenCodeProviderCredentialMeta: mocked.listOpenCodeProviderCredentialMeta,
}));

import { DELETE, PUT } from "./route";

const USER_ID = "user-1";

function putRequest(body: unknown) {
  return new Request("http://localhost/api/opencode/providers/opencode-go", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
}

function context(providerId: string) {
  return { params: Promise.resolve({ providerId }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.checkProviderKey.mockResolvedValue({
    message: "Keys for the “opencode-go” provider can’t be checked automatically.",
    reason: "not_supported",
    retryable: false,
    service: null,
    status: "unverifiable",
  });
  mocked.createSupabaseServerClient.mockResolvedValue({});
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: USER_ID });
  mocked.listOpenCodeProviderCredentialMeta.mockResolvedValue([
    { providerId: "opencode-go", updatedAt: "2026-09-01T00:00:00.000Z" },
  ]);
});

describe("/api/opencode/providers/[providerId]", () => {
  it("stores a provider key encrypted and never echoes it", async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    mocked.createSupabaseAdminClient.mockReturnValue({ from: () => ({ upsert }) });
    const key = "opencode-go-key-1234567890";

    const response = await PUT(putRequest({ credential: key }), context("opencode-go"));

    expect(response.status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        encrypted_api_key: `encrypted:${key}`,
        provider_id: "opencode-go",
        user_id: USER_ID,
      }),
      { onConflict: "user_id,provider_id" },
    );
    const body = await response.json();
    expect(body).toEqual({
      checkedAt: expect.any(String),
      providerId: "opencode-go",
      providers: [{ providerId: "opencode-go", updatedAt: "2026-09-01T00:00:00.000Z" }],
      updatedAt: "2026-09-01T00:00:00.000Z",
      verification: {
        checkedAt: expect.any(String),
        message: "Keys for the “opencode-go” provider can’t be checked automatically.",
        retryable: false,
        status: "unverifiable",
      },
    });
    expect(mocked.checkProviderKey).toHaveBeenCalledWith(
      { kind: "opencode_provider_api_key", providerId: "opencode-go" },
      key,
    );
    expect(JSON.stringify(body)).not.toContain(key);
  });

  it("does not save a provider key the provider rejects", async () => {
    mocked.checkProviderKey.mockResolvedValue({
      message: "OpenRouter rejected this key. Check it.",
      service: "openrouter",
      status: "rejected",
    });

    const response = await PUT(
      putRequest({ credential: "sk-or-v1-abcdefghijklmnop" }),
      context("openrouter"),
    );

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: "OpenRouter rejected this key. Check it.",
      verification: expect.objectContaining({ status: "rejected" }),
    });
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("rejects the reserved Zen provider id", async () => {
    const response = await PUT(
      putRequest({ credential: "opencode-go-key-1234567890" }),
      context("opencode"),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: expect.stringContaining("reserved"),
    });
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("rejects malformed provider ids", async () => {
    const response = await PUT(
      putRequest({ credential: "opencode-go-key-1234567890" }),
      context("OpenRouter"),
    );

    expect(response.status).toBe(400);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("deletes the matching provider key for the current user", async () => {
    const generation = "11111111-1111-4111-8111-111111111111";
    const query = {
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { user_id: USER_ID }, error: null }),
    };
    const deleteFn = vi.fn(() => query);
    mocked.createSupabaseAdminClient.mockReturnValue({ from: () => ({ delete: deleteFn }) });

    const response = await DELETE(
      new Request("http://localhost", {
        method: "DELETE",
        headers: { "If-Match": `"${generation}"` },
      }),
      context("opencode-go"),
    );

    expect(response.status).toBe(204);
    expect(query.eq.mock.calls).toEqual([
      ["user_id", USER_ID],
      ["provider_id", "opencode-go"],
      ["credential_generation", generation],
    ]);
  });
});

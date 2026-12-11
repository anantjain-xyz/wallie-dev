import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  checkProviderKey: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  encryptSecretValue: vi.fn((value: string) => `encrypted:${value}`),
  getSupabaseUserOrNull: vi.fn(),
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

import { DELETE, GET, POST } from "./route";

const USER_ID = "user-1";
const GENERATION = "11111111-1111-4111-8111-111111111111";

function request(body: unknown) {
  return new Request("http://localhost/api/codex/connection", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.checkProviderKey.mockResolvedValue({
    message: "OpenAI accepted this key.",
    service: "openai",
    status: "verified",
  });
  mocked.createSupabaseServerClient.mockResolvedValue({});
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: USER_ID });
});

describe("/api/codex/connection", () => {
  it("returns disconnected status when no credential is saved", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    mocked.createSupabaseAdminClient.mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }),
    });

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ checkedAt: expect.any(String), connected: false });
  });

  it("returns saved credential metadata without returning the secret", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        access_token_expires_at: null,
        account_email: null,
        auth_cache_last_refresh: null,
        auth_reconnect_reason: null,
        auth_reconnect_required: false,
        credential_generation: GENERATION,
        credential_type: "platform_api_key",
        credential_version: 3,
        updated_at: "2026-05-18T00:00:00.000Z",
      },
      error: null,
    });
    mocked.createSupabaseAdminClient.mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }),
    });

    const response = await GET();

    expect(await response.json()).toEqual({
      accountEmail: null,
      authCacheLastRefresh: null,
      checkedAt: expect.any(String),
      connected: true,
      credentialTag: `${GENERATION}.3`,
      credentialType: "platform_api_key",
      expired: false,
      expiresAt: null,
      reconnectReason: null,
      reconnectRequired: false,
      updatedAt: "2026-05-18T00:00:00.000Z",
    });
  });

  it("marks expired saved credentials as disconnected", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        access_token_expires_at: "2000-01-01T00:00:00.000Z",
        account_email: null,
        auth_cache_last_refresh: null,
        auth_reconnect_reason: null,
        auth_reconnect_required: false,
        credential_generation: GENERATION,
        credential_type: "codex_access_token",
        credential_version: 1,
        updated_at: "2026-05-18T00:00:00.000Z",
      },
      error: null,
    });
    mocked.createSupabaseAdminClient.mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }),
    });

    const response = await GET();

    expect(await response.json()).toMatchObject({
      connected: false,
      credentialType: "codex_access_token",
      expired: true,
      expiresAt: "2000-01-01T00:00:00.000Z",
    });
  });

  it("saves a platform API key as one encrypted credential", async () => {
    const single = vi.fn().mockResolvedValue({
      data: {
        access_token_expires_at: null,
        account_email: null,
        auth_cache_last_refresh: null,
        auth_reconnect_reason: null,
        auth_reconnect_required: false,
        credential_type: "platform_api_key",
        credential_generation: GENERATION,
        credential_version: 4,
        updated_at: "2026-05-18T00:00:00.000Z",
      },
      error: null,
    });
    const select = vi.fn(() => ({ single }));
    const upsert = vi.fn(() => ({ select }));
    mocked.createSupabaseAdminClient.mockReturnValue({ from: () => ({ upsert }) });

    const response = await POST(
      request({
        credential: "sk-proj-abcdefghijklmnopqrstuvwxyz",
        credentialType: "platform_api_key",
      }),
    );

    expect(response.status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        access_token_expires_at: null,
        auth_cache_last_refresh: null,
        auth_reconnect_reason: null,
        auth_reconnect_required: false,
        credential_type: "platform_api_key",
        credential_version: 1,
        encrypted_credential: "encrypted:sk-proj-abcdefghijklmnopqrstuvwxyz",
        user_id: USER_ID,
      }),
      { onConflict: "user_id" },
    );
    expect(mocked.checkProviderKey).toHaveBeenCalledWith(
      { kind: "openai_api_key" },
      "sk-proj-abcdefghijklmnopqrstuvwxyz",
    );
    const payload = await response.json();
    expect(payload.credentialTag).toBe(`${GENERATION}.4`);
    expect(payload.verification).toEqual(expect.objectContaining({ status: "verified" }));
    expect(JSON.stringify(payload)).not.toContain("sk-proj");
  });

  it("does not save an API key OpenAI rejects", async () => {
    mocked.checkProviderKey.mockResolvedValue({
      message: "OpenAI rejected this key. Check it.",
      service: "openai",
      status: "rejected",
    });

    const response = await POST(
      request({
        credential: "sk-proj-abcdefghijklmnopqrstuvwxyz",
        credentialType: "platform_api_key",
      }),
    );

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: "OpenAI rejected this key. Check it.",
      verification: expect.objectContaining({ status: "rejected" }),
    });
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("saves a Codex access token with an optional expiration", async () => {
    const single = vi.fn().mockResolvedValue({
      data: {
        access_token_expires_at: "2099-06-01T00:00:00.000Z",
        account_email: null,
        auth_cache_last_refresh: null,
        auth_reconnect_reason: null,
        auth_reconnect_required: false,
        credential_type: "codex_access_token",
        credential_generation: GENERATION,
        credential_version: 1,
        updated_at: "2026-05-18T00:00:00.000Z",
      },
      error: null,
    });
    const upsert = vi.fn(() => ({ select: () => ({ single }) }));
    mocked.createSupabaseAdminClient.mockReturnValue({ from: () => ({ upsert }) });

    mocked.checkProviderKey.mockResolvedValue({
      message: "Codex access tokens can’t be checked automatically.",
      reason: "not_supported",
      retryable: false,
      service: null,
      status: "unverifiable",
    });

    const response = await POST(
      request({
        credential: "codex-access-token-value",
        credentialType: "codex_access_token",
        expiresAt: "2099-06-01T00:00:00.000Z",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocked.checkProviderKey).toHaveBeenCalledWith(
      { kind: "codex_access_token" },
      "codex-access-token-value",
    );
    expect((await response.clone().json()).verification).toEqual(
      expect.objectContaining({ retryable: false, status: "unverifiable" }),
    );
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        access_token_expires_at: "2099-06-01T00:00:00.000Z",
        auth_cache_last_refresh: null,
        auth_reconnect_reason: null,
        auth_reconnect_required: false,
        credential_type: "codex_access_token",
        credential_version: 1,
        encrypted_credential: "encrypted:codex-access-token-value",
      }),
      { onConflict: "user_id" },
    );
  });

  it("rejects manual ChatGPT auth cache posts", async () => {
    const response = await POST(
      request({
        credential: '{"auth_mode":"chatgpt"}',
        credentialType: "chatgpt_auth_json",
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Use Sign in with ChatGPT to connect a ChatGPT subscription.",
    });
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("rejects malformed API keys", async () => {
    const response = await POST(
      request({ credential: "not-an-openai-api-key", credentialType: "platform_api_key" }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "OpenAI API keys should start with sk-." });
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("deletes only the confirmed generation and version for the current user", async () => {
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
        headers: { "If-Match": `"${GENERATION}.7"` },
      }),
    );

    expect(response.status).toBe(204);
    expect(query.eq.mock.calls).toEqual([
      ["user_id", USER_ID],
      ["credential_version", 7],
      ["credential_generation", GENERATION],
    ]);
  });
});

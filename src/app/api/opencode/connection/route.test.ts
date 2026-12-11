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

import { DELETE, GET, POST } from "./route";

const USER_ID = "user-1";

function request(body: unknown) {
  return new Request("http://localhost/api/opencode/connection", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.checkProviderKey.mockResolvedValue({
    message: "OpenCode Zen keys can’t be checked automatically.",
    reason: "not_supported",
    retryable: false,
    service: null,
    status: "unverifiable",
  });
  mocked.createSupabaseServerClient.mockResolvedValue({});
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: USER_ID });
  mocked.listOpenCodeProviderCredentialMeta.mockResolvedValue([]);
});

describe("/api/opencode/connection", () => {
  it("returns disconnected status when no credential is saved", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    mocked.createSupabaseAdminClient.mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }),
    });

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      checkedAt: expect.any(String),
      connected: false,
      providers: [],
    });
  });

  it("returns saved metadata without returning the secret", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: { updated_at: "2026-08-30T00:00:00.000Z" },
      error: null,
    });
    mocked.createSupabaseAdminClient.mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }),
    });
    mocked.listOpenCodeProviderCredentialMeta.mockResolvedValue([
      { providerId: "opencode-go", updatedAt: "2026-09-01T00:00:00.000Z" },
    ]);

    const response = await GET();

    expect(await response.json()).toEqual({
      checkedAt: expect.any(String),
      connected: true,
      providers: [{ providerId: "opencode-go", updatedAt: "2026-09-01T00:00:00.000Z" }],
      updatedAt: "2026-08-30T00:00:00.000Z",
    });
  });

  it("applies length-only validation and stores the key encrypted", async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    mocked.createSupabaseAdminClient.mockReturnValue({
      from: () => ({
        upsert,
        select: () => ({
          eq: () => ({
            maybeSingle: vi
              .fn()
              .mockResolvedValue({ data: { updated_at: "2026-08-30T00:00:00.000Z" }, error: null }),
          }),
        }),
      }),
    });
    const arbitraryKey = "any-zen-key-format-12345";

    const response = await POST(request({ credential: arbitraryKey }));

    expect(response.status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        encrypted_api_key: `encrypted:${arbitraryKey}`,
        user_id: USER_ID,
      }),
      { onConflict: "user_id" },
    );
    expect(mocked.checkProviderKey).toHaveBeenCalledWith(
      { kind: "opencode_zen_api_key" },
      arbitraryKey,
    );
    const payload = await response.json();
    expect(payload.verification).toEqual(
      expect.objectContaining({ retryable: false, status: "unverifiable" }),
    );
    expect(JSON.stringify(payload)).not.toContain(arbitraryKey);
  });

  it("rejects only keys outside the allowed length", async () => {
    const response = await POST(request({ credential: "short" }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Credential is too short." });
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("deletes only the confirmed generation for the current user", async () => {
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
    );

    expect(response.status).toBe(204);
    expect(query.eq.mock.calls).toEqual([
      ["user_id", USER_ID],
      ["credential_generation", generation],
    ]);
  });
});

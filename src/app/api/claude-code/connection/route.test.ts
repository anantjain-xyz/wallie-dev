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

function request(body: unknown) {
  return new Request("http://localhost/api/claude-code/connection", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.checkProviderKey.mockResolvedValue({
    message: "Anthropic accepted this key.",
    service: "anthropic",
    status: "verified",
  });
  mocked.createSupabaseServerClient.mockResolvedValue({});
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: USER_ID });
});

describe("/api/claude-code/connection", () => {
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
      data: { updated_at: "2026-05-18T00:00:00.000Z" },
      error: null,
    });
    mocked.createSupabaseAdminClient.mockReturnValue({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }),
    });

    const response = await GET();

    expect(await response.json()).toEqual({
      checkedAt: expect.any(String),
      connected: true,
      updatedAt: "2026-05-18T00:00:00.000Z",
    });
  });

  it("saves an Anthropic API key encrypted", async () => {
    const single = vi.fn().mockResolvedValue({
      data: { updated_at: "2026-05-18T00:00:00.000Z" },
      error: null,
    });
    const select = vi.fn(() => ({ single }));
    const upsert = vi.fn(() => ({ select }));
    mocked.createSupabaseAdminClient.mockReturnValue({ from: () => ({ upsert }) });

    const response = await POST(request({ credential: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz" }));

    expect(response.status).toBe(200);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        encrypted_api_key: "encrypted:sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
        user_id: USER_ID,
      }),
      { onConflict: "user_id" },
    );
    expect(mocked.checkProviderKey).toHaveBeenCalledWith(
      { kind: "anthropic_api_key" },
      "sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
    );
    const payload = await response.json();
    expect(payload.verification).toEqual({
      checkedAt: expect.any(String),
      message: "Anthropic accepted this key.",
      retryable: false,
      status: "verified",
    });
    expect(JSON.stringify(payload)).not.toContain("sk-ant-api03");
  });

  it("does not save a key Anthropic rejects", async () => {
    mocked.checkProviderKey.mockResolvedValue({
      message: "Anthropic rejected this key. Check it.",
      service: "anthropic",
      status: "rejected",
    });

    const response = await POST(request({ credential: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz" }));

    expect(response.status).toBe(422);
    const payload = await response.json();
    expect(payload).toEqual({
      error: "Anthropic rejected this key. Check it.",
      verification: expect.objectContaining({ status: "rejected" }),
    });
    expect(JSON.stringify(payload)).not.toContain("sk-ant-api03");
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("saves the key but reports it unverified when Anthropic cannot be reached", async () => {
    mocked.checkProviderKey.mockResolvedValue({
      message: "Anthropic didn’t respond in time.",
      reason: "timeout",
      retryable: true,
      service: "anthropic",
      status: "unverifiable",
    });
    const single = vi.fn().mockResolvedValue({
      data: { updated_at: "2026-05-18T00:00:00.000Z" },
      error: null,
    });
    const upsert = vi.fn(() => ({ select: () => ({ single }) }));
    mocked.createSupabaseAdminClient.mockReturnValue({ from: () => ({ upsert }) });

    const response = await POST(request({ credential: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz" }));

    expect(response.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect((await response.json()).verification).toEqual({
      checkedAt: expect.any(String),
      message: "Anthropic didn’t respond in time.",
      retryable: true,
      status: "unverifiable",
    });
  });

  it("rejects malformed Anthropic API keys", async () => {
    const response = await POST(request({ credential: "not-an-anthropic-key" }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Anthropic API keys should start with sk-ant-.",
    });
    expect(mocked.checkProviderKey).not.toHaveBeenCalled();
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

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  checkProviderKey: vi.fn(),
  createSupabaseAdminClient: vi.fn(() => ({ admin: true })),
  createSupabaseServerClient: vi.fn(),
  getClaudeCodeCredentialForUser: vi.fn(),
  getCodexCredentialForUser: vi.fn(),
  getOpenCodeCredentialForUser: vi.fn(),
  getOpenCodeProviderCredentialForUser: vi.fn(),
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
vi.mock("@/lib/claude-code/tokens", async () => {
  class ClaudeCodeNotConnectedError extends Error {}
  return {
    ClaudeCodeNotConnectedError,
    getClaudeCodeCredentialForUser: mocked.getClaudeCodeCredentialForUser,
  };
});
vi.mock("@/lib/codex/tokens", async () => {
  class CodexNotConnectedError extends Error {}
  return { CodexNotConnectedError, getCodexCredentialForUser: mocked.getCodexCredentialForUser };
});
vi.mock("@/lib/opencode/tokens", async () => {
  class OpenCodeNotConnectedError extends Error {}
  return {
    getOpenCodeCredentialForUser: mocked.getOpenCodeCredentialForUser,
    getOpenCodeProviderCredentialForUser: mocked.getOpenCodeProviderCredentialForUser,
    OpenCodeNotConnectedError,
  };
});

import { ClaudeCodeNotConnectedError } from "@/lib/claude-code/tokens";

import { POST } from "./route";

const USER_ID = "user-1";
const SECRET = "sk-ant-api03-stored-secret-value";

function request(body: unknown) {
  return new Request("http://localhost/api/provider-access/verify", {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.createSupabaseServerClient.mockResolvedValue({});
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: USER_ID });
  mocked.checkProviderKey.mockResolvedValue({
    message: "Anthropic accepted this key.",
    service: "anthropic",
    status: "verified",
  });
});

describe("/api/provider-access/verify", () => {
  it("requires a signed-in user", async () => {
    mocked.getSupabaseUserOrNull.mockResolvedValue(null);

    const response = await POST(request({ provider: "claude-code" }));

    expect(response.status).toBe(401);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("rejects unknown providers", async () => {
    const response = await POST(request({ provider: "cursor" }));

    expect(response.status).toBe(400);
    expect(mocked.checkProviderKey).not.toHaveBeenCalled();
  });

  it("re-checks the caller's own saved Anthropic key without returning it", async () => {
    mocked.getClaudeCodeCredentialForUser.mockResolvedValue({ secret: SECRET });

    const response = await POST(request({ provider: "claude-code" }));

    expect(response.status).toBe(200);
    expect(mocked.getClaudeCodeCredentialForUser).toHaveBeenCalledWith({ admin: true }, USER_ID);
    expect(mocked.checkProviderKey).toHaveBeenCalledWith({ kind: "anthropic_api_key" }, SECRET);
    const body = await response.json();
    expect(body).toEqual({
      verification: {
        checkedAt: expect.any(String),
        message: "Anthropic accepted this key.",
        retryable: false,
        status: "verified",
      },
    });
    expect(JSON.stringify(body)).not.toContain(SECRET);
  });

  it("reports a rejected saved key as a verdict, not an error", async () => {
    mocked.getClaudeCodeCredentialForUser.mockResolvedValue({ secret: SECRET });
    mocked.checkProviderKey.mockResolvedValue({
      message: "Anthropic rejected this key.",
      service: "anthropic",
      status: "rejected",
    });

    const response = await POST(request({ provider: "claude-code" }));

    expect(response.status).toBe(200);
    expect((await response.json()).verification).toEqual(
      expect.objectContaining({ message: "Anthropic rejected this key.", status: "rejected" }),
    );
  });

  it("returns 404 without internal details when no key is saved", async () => {
    mocked.getClaudeCodeCredentialForUser.mockRejectedValue(
      new ClaudeCodeNotConnectedError(`Claude Code is not connected for user ${USER_ID}.`),
    );

    const response = await POST(request({ provider: "claude-code" }));

    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.error).toBe("No usable key is saved for this provider. Save one first.");
    expect(JSON.stringify(body)).not.toContain(USER_ID);
    expect(mocked.checkProviderKey).not.toHaveBeenCalled();
  });

  it("hides unexpected load errors", async () => {
    mocked.getClaudeCodeCredentialForUser.mockRejectedValue(new Error("decrypt failed: detail"));

    const response = await POST(request({ provider: "claude-code" }));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Wallie couldn’t load the saved key." });
  });

  it.each([
    ["platform_api_key", { kind: "openai_api_key" }],
    ["codex_access_token", { kind: "codex_access_token" }],
  ] as const)("checks a saved Codex %s", async (type, target) => {
    mocked.getCodexCredentialForUser.mockResolvedValue({ secret: SECRET, type });

    const response = await POST(request({ provider: "codex" }));

    expect(response.status).toBe(200);
    expect(mocked.checkProviderKey).toHaveBeenCalledWith(target, SECRET);
  });

  it("does not test a ChatGPT sign-in", async () => {
    mocked.getCodexCredentialForUser.mockResolvedValue({
      secret: "{}",
      type: "chatgpt_auth_json",
    });

    const response = await POST(request({ provider: "codex" }));

    expect(response.status).toBe(400);
    expect(mocked.checkProviderKey).not.toHaveBeenCalled();
  });

  it("checks the OpenCode Zen key by default", async () => {
    mocked.getOpenCodeCredentialForUser.mockResolvedValue({ secret: SECRET });

    const response = await POST(request({ provider: "opencode" }));

    expect(response.status).toBe(200);
    expect(mocked.checkProviderKey).toHaveBeenCalledWith({ kind: "opencode_zen_api_key" }, SECRET);
  });

  it("checks a saved OpenCode provider key", async () => {
    mocked.getOpenCodeProviderCredentialForUser.mockResolvedValue({ secret: SECRET });

    const response = await POST(request({ provider: "opencode", providerId: "openrouter" }));

    expect(response.status).toBe(200);
    expect(mocked.getOpenCodeProviderCredentialForUser).toHaveBeenCalledWith(
      { admin: true },
      USER_ID,
      "openrouter",
    );
    expect(mocked.checkProviderKey).toHaveBeenCalledWith(
      { kind: "opencode_provider_api_key", providerId: "openrouter" },
      SECRET,
    );
  });

  it("returns 404 when the OpenCode provider key is missing", async () => {
    mocked.getOpenCodeProviderCredentialForUser.mockResolvedValue(null);

    const response = await POST(request({ provider: "opencode", providerId: "openrouter" }));

    expect(response.status).toBe(404);
    expect(mocked.checkProviderKey).not.toHaveBeenCalled();
  });

  it("rejects malformed OpenCode provider ids", async () => {
    const response = await POST(request({ provider: "opencode", providerId: "Bad Id" }));

    expect(response.status).toBe(400);
    expect(mocked.getOpenCodeProviderCredentialForUser).not.toHaveBeenCalled();
  });
});

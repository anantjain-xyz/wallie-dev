import fc from "fast-check";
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
import { CodexNotConnectedError } from "@/lib/codex/tokens";
import { readProviderKeyVerification } from "@/lib/agent-credentials/provider-key-check-contracts";
import { OpenCodeNotConnectedError } from "@/lib/opencode/tokens";

import { POST } from "./route";

const requested = fc.oneof(
  fc.record({ provider: fc.constantFrom("claude-code", "codex") }),
  fc.record({
    provider: fc.constant("opencode"),
    providerId: fc.constantFrom("opencode", "openrouter", "not a provider!", ""),
  }),
);
const body = fc.oneof(
  { arbitrary: requested.map((value) => JSON.stringify(value)), weight: 4 },
  { arbitrary: fc.json(), weight: 1 },
  { arbitrary: fc.constantFrom("", "{", '{"provider":"openai"}'), weight: 3 },
);
const saved = fc.constantFrom(
  { secret: "stored", type: "platform_api_key" },
  { secret: "stored", type: "chatgpt_auth_json" },
  null,
  new ClaudeCodeNotConnectedError("none"),
  new CodexNotConnectedError("none"),
  new OpenCodeNotConnectedError("none"),
  new Error("connection reset"),
);

beforeEach(() => {
  vi.clearAllMocks();
  mocked.createSupabaseServerClient.mockResolvedValue({});
});

describe("Test key", () => {
  // Fix: 237783e2 (#66)
  it("answers every request with a verdict the page can read, or with a failure status and a message, never with neither", async () => {
    await fc.assert(
      fc.asyncProperty(
        body,
        saved,
        fc.boolean(),
        fc.constantFrom("verified", "rejected", "unverifiable"),
        async (text, credential, signedIn, status) => {
          mocked.getSupabaseUserOrNull.mockResolvedValue(signedIn ? { id: "user-1" } : null);
          for (const load of [
            mocked.getClaudeCodeCredentialForUser,
            mocked.getCodexCredentialForUser,
            mocked.getOpenCodeCredentialForUser,
            mocked.getOpenCodeProviderCredentialForUser,
          ]) {
            load.mockImplementation(async () => {
              if (credential instanceof Error) throw credential;
              return credential;
            });
          }
          mocked.checkProviderKey.mockResolvedValue({
            message: "The provider answered.",
            service: "anthropic",
            status,
          });

          const response = await POST(
            new Request("http://localhost/api/provider-access/verify", {
              body: text,
              method: "POST",
            }),
          );
          const answer = (await response.json()) as { error?: unknown; verification?: unknown };
          if (response.ok) {
            expect(readProviderKeyVerification(answer.verification)).toMatchObject({ status });
          } else {
            expect(answer).toEqual({ error: expect.stringMatching(/\w/) });
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

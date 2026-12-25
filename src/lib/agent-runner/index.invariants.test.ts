import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { AGENT_PROVIDERS, type AgentProvider } from "@/lib/agent-config/contracts";
import type { ChatGptCodexCredential } from "@/lib/codex/contracts";
import { FakeSandbox } from "@/lib/sandbox/fake";

import { createAgentRunner, type CreateAgentRunnerOptions } from "./index";

const secret = "credential-secret-value";
const chatGpt: ChatGptCodexCredential = {
  authCacheLastRefresh: null,
  credentialGeneration: "generation",
  credentialVersion: 1,
  expiresAt: null,
  reconnectReason: null,
  reconnectRequired: false,
  secret: JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: secret } }),
  type: "chatgpt_auth_json",
  userId: "user",
};
const codexKey = { expiresAt: null, secret, type: "platform_api_key" } as const;
const cursorKey = { expiresAt: "", generation: "generation", secret, userId: "user" };

type Launch = {
  options: CreateAgentRunnerOptions;
  provider: AgentProvider;
  resumes?: boolean;
  scoped?: boolean;
};

/** Every way a session starts each agent: signed in, with a key, or with a factory's scoped key. */
const launches: Record<string, Launch> = {
  "claude-code": {
    options: { claudeCode: { credential: { secret } } },
    provider: "claude-code",
    resumes: true,
  },
  "claude-code, scoped key": {
    options: { claudeCode: { credential: { secret } } },
    provider: "claude-code",
    scoped: true,
  },
  "codex, ChatGPT sign-in": {
    options: {
      codex: {
        chatGptAuthStore: {
          loadChatGptAuth: async () => chatGpt,
          markChatGptAuthReconnectRequired: async () => undefined,
          persistChatGptAuthJson: async () => true,
        },
        credential: chatGpt,
      },
    },
    provider: "codex",
  },
  "codex, access token": {
    options: { codex: { credential: { expiresAt: null, secret, type: "codex_access_token" } } },
    provider: "codex",
  },
  "codex, API key": { options: { codex: { credential: codexKey } }, provider: "codex" },
  "codex, scoped key": {
    options: { codex: { credential: codexKey } },
    provider: "codex",
    scoped: true,
  },
  cursor: { options: { cursor: { credential: cursorKey } }, provider: "cursor", resumes: true },
  "cursor, scoped key": {
    options: { cursor: { credential: cursorKey } },
    provider: "cursor",
    scoped: true,
  },
  opencode: {
    options: { openCode: { credential: { secret }, model: "opencode/test" } },
    provider: "opencode",
    resumes: true,
  },
  "opencode, scoped key": {
    options: { openCode: { credential: { secret }, model: "opencode/test" } },
    provider: "opencode",
    scoped: true,
  },
  pi: { options: { pi: { credential: { secret }, model: "opencode/test" } }, provider: "pi" },
  "pi, scoped key": {
    options: { pi: { credential: { secret }, model: "opencode/test" } },
    provider: "pi",
    scoped: true,
  },
};

const agentCommand: Record<AgentProvider, RegExp> = {
  "claude-code": /\bclaude '--print'/,
  codex: /\bcodex 'exec'/,
  cursor: /"\$cursor_bin" '-p'/,
  opencode: /\bopencode 'run'/,
  pi: /\bexec pi '/,
};

describe("the environment of an agent process", () => {
  it("is covered for every agent provider", () => {
    const covered = new Set(Object.values(launches).map(({ provider }) => provider));
    expect([...covered].sort()).toEqual([...AGENT_PROVIDERS].sort());
  });

  // Fix: 43b4c232 (#352)
  it.each(Object.keys(launches))(
    "makes the commits the agent creates itself authored and committed by a GitHub App bot account (%s)",
    async (name) => {
      const { options, provider, resumes, scoped } = launches[name];
      await fc.assert(
        fc.asyncProperty(
          fc.string(),
          resumes ? fc.option(fc.uuid(), { nil: undefined }) : fc.constant(undefined),
          async (prompt, continueSessionId) => {
            const sandbox = new FakeSandbox();
            const events = createAgentRunner(provider, options).start({
              continueSessionId,
              prompt,
              sandbox,
              sessionId: "session",
              ...(scoped ? { scopedCredential: true } : {}),
            });
            // The stand-in CLI prints nothing, which some runners report as an error.
            try {
              for await (const event of events) void event;
            } catch {}
            const processes = sandbox.calls.filter((call) =>
              call.args.some((arg) => agentCommand[provider].test(arg)),
            );
            expect(processes).toHaveLength(1);
            const env = processes[0].opts.env ?? {};
            const author = `${env.GIT_AUTHOR_NAME} <${env.GIT_AUTHOR_EMAIL}>`;
            // GitHub maps `<user id>+<login>@users.noreply.github.com` to that account.
            expect(author).toMatch(/^([a-z0-9-]+\[bot\]) <\d+\+\1@users\.noreply\.github\.com>$/);
            expect(`${env.GIT_COMMITTER_NAME} <${env.GIT_COMMITTER_EMAIL}>`).toBe(author);
          },
        ),
        { numRuns: 20 },
      );
    },
  );
});

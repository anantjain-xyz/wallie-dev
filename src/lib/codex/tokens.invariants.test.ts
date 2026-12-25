import { randomUUID } from "node:crypto";

import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CodexRunner } from "@/lib/agent-runner/codex";
import { harnessPath } from "@/lib/agent-runner/test-helpers";
import type { AgentEvent } from "@/lib/agent-runner/types";
import { createCodexChatGptAuthStore, getCodexCredentialForSession } from "@/lib/codex/tokens";
import { FakeSandbox } from "@/lib/sandbox/fake";
import { encryptSecretValue } from "@/lib/secrets/crypto";

const SESSION = { creator_member_id: "member-1", workspace_id: "workspace-1" };

function authJson(label: string): string {
  return JSON.stringify({
    auth_mode: "chatgpt",
    last_refresh: "2026-12-01T00:00:00.000Z",
    tokens: {
      access_token: `access-token-value-${label}`,
      refresh_token: `refresh-token-value-${label}`,
    },
  });
}

type CredentialRead = { generation: unknown; version: unknown };

/** One user's saved ChatGPT credential behind the two RPCs a run calls. */
function savedCredential() {
  const row = {
    access_token_expires_at: null,
    auth_cache_last_refresh: null,
    auth_reconnect_reason: null,
    auth_reconnect_required: false,
    credential_generation: randomUUID(),
    credential_type: "chatgpt_auth_json",
    credential_version: 1,
    encrypted_credential: encryptSecretValue(authJson("saved")),
    user_id: "user-1",
  };
  /** What each run last read, and what it handed back with its refresh. */
  const read: Record<number, CredentialRead> = {};
  const persisted: Record<number, CredentialRead> = {};
  const rpcFor = (run: number) => async (name: string, args: Record<string, unknown>) => {
    if (name === "load_session_codex_credential") {
      read[run] = { generation: row.credential_generation, version: row.credential_version };
      return { data: [{ ...row }], error: null };
    }
    if (name !== "persist_codex_auth_json") throw new Error(`Unexpected RPC ${name}`);
    persisted[run] = {
      generation: args.previous_credential_generation,
      version: args.previous_credential_version,
    };
    if (
      args.previous_credential_generation !== row.credential_generation ||
      args.previous_credential_version !== row.credential_version
    ) {
      return { data: [], error: null };
    }
    row.credential_version += 1;
    row.encrypted_credential = String(args.new_encrypted_credential);
    return { data: [{ credential_version: row.credential_version }], error: null };
  };
  /** The user signs in again: a new generation replaces the saved credential. */
  const reconnect = () => {
    row.credential_generation = randomUUID();
    row.credential_version += 1;
    row.encrypted_credential = encryptSecretValue(authJson("reconnected"));
  };
  return { persisted, read, reconnect, rpcFor };
}

function codexSandbox(label: string, refreshes: boolean): FakeSandbox {
  const sandbox = new FakeSandbox();
  sandbox.scriptExec(
    (call) => call.args[1]?.includes("codex 'exec'") ?? false,
    () => {
      if (refreshes) {
        sandbox.files.set(harnessPath(sandbox, "codex/auth.json"), {
          data: Buffer.from(authJson(label)),
        });
      }
      sandbox.files.set(harnessPath(sandbox, "final-output.md"), { data: Buffer.from(label) });
      return [
        { data: `${JSON.stringify({ type: "turn.completed", usage: {} })}\n`, stream: "stdout" },
      ];
    },
  );
  return sandbox;
}

beforeEach(() => {
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "codex-token-invariants-key");
});

describe("runs that share one ChatGPT sign-in", () => {
  // Fix: 34d15467 (#330)
  it("all complete, however many overlap and whichever of them refresh it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.array(fc.record({ eager: fc.boolean(), refreshes: fc.boolean() }), {
          maxLength: 5,
          minLength: 2,
        }),
        fc.nat({ max: 2 }),
        async (scheduler, runs, reconnects) => {
          const saved = savedCredential();
          for (let index = 0; index < reconnects; index += 1) {
            void scheduler.schedule(Promise.resolve(), "reconnect").then(saved.reconnect);
          }

          const start = async (run: (typeof runs)[number], index: number) => {
            const label = `run-${index}`;
            const admin = {
              rpc: scheduler.scheduleFunction(saved.rpcFor(index)),
            } as unknown as Parameters<typeof createCodexChatGptAuthStore>[0];
            const load = () => getCodexCredentialForSession(admin, SESSION);
            const sandbox = codexSandbox(label, run.refreshes);
            const exec = sandbox.exec.bind(sandbox);
            sandbox.exec = async (...args) => {
              await scheduler.schedule(Promise.resolve(), `${label} ${args[0]}`);
              return exec(...args);
            };
            const runner = new CodexRunner({
              chatGptAuthStore: createCodexChatGptAuthStore(admin, SESSION),
              ...(run.eager ? { credential: await load() } : { loadCredential: load }),
            });
            const events: AgentEvent[] = [];
            const input = { prompt: "p", sandbox, sessionId: label };
            for await (const event of runner.start(input)) events.push(event);
            return events.at(-1);
          };

          const settled = scheduler.waitFor(Promise.allSettled(runs.map(start)));
          expect(await settled).toEqual(
            runs.map((_run, index) => ({
              status: "fulfilled",
              value: expect.objectContaining({
                finalOutput: `run-${index}`,
                taskComplete: true,
                type: "completion",
              }),
            })),
          );
          // Every refresh reaches the database, which decides whether it is still current.
          expect(saved.persisted).toEqual(
            Object.fromEntries(
              runs.flatMap((run, index) => (run.refreshes ? [[index, saved.read[index]]] : [])),
            ),
          );
        },
      ),
      { numRuns: 60 },
    );
  });
});

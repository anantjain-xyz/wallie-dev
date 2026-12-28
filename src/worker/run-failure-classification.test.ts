import { readFileSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { AGENT_PROVIDERS, type AgentProvider } from "@/lib/agent-config/contracts";
import { createAgentRunner, type CreateAgentRunnerOptions } from "@/lib/agent-runner";
import {
  codexCredential,
  collectEvents,
  findLaunch,
} from "@/lib/agent-runner/runner-launch.fixtures";
import {
  processFactoryWorkflowJoinJob,
  type ManagedResources,
} from "@/lib/factory-workflows/join-worker-runtime";
import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxLogEntry } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";
import { EXECUTION_INTERRUPTED } from "./cloudflare/dispatch";

import { AttemptHandoffError } from "@/lib/pipeline/attempt-handoff";

/**
 * internal.terminal_run_failure recognizes a run's cause by the text of its
 * error. supabase/tests/run_failure_guidance.sql proves the cause of each
 * sentence it lists; these tests prove that Wallie still raises those exact
 * sentences. After changing one, add a migration that recognizes the new text.
 */
const classified = new Map(
  Array.from(
    readFileSync("supabase/tests/run_failure_guidance.sql", "utf8").matchAll(
      /^ {2}\('((?:[^']|'')+)','([a-z_]+)','(?:[^']|'')+'\),?$/gm,
    ),
    ([, sentence, code]) => [sentence.replaceAll("''", "'"), code],
  ),
);

const credential = { secret: "agent-credential" };
const runnerOptions: Record<AgentProvider, CreateAgentRunnerOptions> = {
  "claude-code": { claudeCode: { loadCredential: async () => credential } },
  codex: { codex: { credential: codexCredential("platform_api_key") } },
  cursor: {
    cursor: {
      loadCredential: async () => ({
        ...credential,
        expiresAt: "2099-01-01T00:00:00.000Z",
        generation: "generation-1",
        userId: "user-1",
      }),
    },
  },
  opencode: { openCode: { credential, model: "opencode/model" } },
  pi: { pi: { loadCredential: async () => credential, model: "openrouter/model" } },
};

const PROGRAMS: Record<AgentProvider, string> = {
  "claude-code": "claude",
  codex: "codex",
  cursor: "$cursor_bin",
  opencode: "opencode",
  pi: "pi",
};

async function runnerError(provider: AgentProvider, logs: SandboxLogEntry[], exitCode: number) {
  const sandbox = new FakeSandbox();
  sandbox.scriptExec((call) => findLaunch([call], PROGRAMS[provider]) !== undefined, logs, {
    exitCode,
  });
  const { events } = await collectEvents(
    createAgentRunner(provider, runnerOptions[provider]),
    sandbox,
  );
  return events.find((event) => event.type === "error")?.message;
}

const piEvent = (value: unknown): SandboxLogEntry => ({
  data: `${JSON.stringify(value)}\n`,
  stream: "stdout",
});
const piResponse = (stopReason: string) =>
  piEvent({ type: "message_end", message: { role: "assistant", content: [], stopReason } });

describe("errors the database classifies by their text", () => {
  it.each(AGENT_PROVIDERS)("a nonzero %s exit is an agent exit", async (provider) => {
    const error = await runnerError(provider, [], 7);
    const exit = error?.match(/^\w+ CLI exited with code 7: /)?.[0];

    expect(exit).toBeDefined();
    expect(classified.get(`${exit}api_key=private-value`)).toBe("agent_exit");
  });

  it.each([
    ["no response", []],
    ["an aborted run", [piEvent({ type: "agent_settled", aborted: true })]],
    ["the output limit", [piResponse("length")]],
    ["an unfinished response", [piResponse("toolUse")]],
  ])("Pi with %s is an incomplete result", async (_case, logs) => {
    expect(classified.get((await runnerError("pi", logs, 0))!)).toBe("agent_incomplete");
  });

  it("Cursor without a result is an incomplete result", async () => {
    expect(classified.get((await runnerError("cursor", [], 0))!)).toBe("agent_incomplete");
  });

  it("a missing Pi provider key is a credential failure", async () => {
    const runner = createAgentRunner("pi", {
      pi: { model: "openrouter/model", loadCredential: async () => ({ secret: "" }) },
    });
    const { error } = await collectEvents(runner, new FakeSandbox());
    expect(classified.get((error as Error).message)).toBe("credentials");
  });

  it.each([
    "attempt_timeout",
    "agent_timeout",
    "insufficient_runway",
    "validation_timeout",
    "finalization_timeout",
  ] as const)("the %s limit is a timeout", (code) => {
    expect(classified.get(new AttemptHandoffError(code).message)).toBe("timeout");
  });

  it("a validation command over its own time limit is a timeout", () => {
    const { message } = new AttemptHandoffError("validation_timeout", {
      stage: "commands",
      failure: "command_timeout",
      path: "commands.0.timeoutSeconds",
    });

    expect(classified.get(message)).toBe("timeout");
  });

  it("an elapsed workflow join is a timeout", async () => {
    const id = "00000000-0000-4000-8000-000000000001";
    const elapsed = new Date(Date.now() - 1_000).toISOString();
    const admin = createClient<Database>("https://supabase.invalid", "test-only", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async () =>
          Response.json({
            kind: "started",
            rootSessionId: id,
            workspaceId: id,
            factoryId: id,
            parentSessionId: id,
            joinId: id,
            jobId: id,
            runId: id,
            ownershipToken: id,
            attemptCount: 1,
            generation: 1,
            artifactVersion: 1,
            baseSha: "a".repeat(40),
            baseRef: null,
            deadlineAt: elapsed,
            deadlineReason: "worker",
          }),
      },
    });
    const error = await processFactoryWorkflowJoinJob({
      admin,
      job: { id, workspace_id: id, session_id: id, attempt_count: 1 },
      deadlineAt: elapsed,
      signal: new AbortController().signal,
      resources: {} as ManagedResources,
    }).catch((thrown: unknown) => thrown);

    expect(classified.get((error as Error).message)).toBe("timeout");
  });

  it("an interrupted Cloudflare execution is a timeout", () => {
    expect(classified.get(EXECUTION_INTERRUPTED)).toBe("timeout");
  });
});

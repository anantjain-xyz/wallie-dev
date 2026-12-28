import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentRunner } from "@/lib/agent-runner/types";
import type { CreateSessionSandboxInput, SandboxHandle } from "@/lib/sandbox/types";
import type { ValidationPlan } from "@/lib/validation-evidence/contracts";

import { processPipelineJob } from "./processor";
import { PipelineWorld } from "./processor-world.fixtures";

const edge = vi.hoisted(() => ({
  files: new Map<string, string>(),
  prompts: [] as string[],
}));

vi.mock("@/lib/agent-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-runner")>()),
  createAgentRunner: (): AgentRunner => ({
    provider: "claude-code",
    // The prompt is all this test needs, so the attempt ends when the agent would start.
    start: ({ prompt }) => {
      edge.prompts.push(prompt);
      throw new Error("The agent stopped");
    },
  }),
}));
vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: async (input: CreateSessionSandboxInput): Promise<SandboxHandle> => {
    await input.onSandboxCreated?.({ provider: "e2b", sandboxId: "sandbox" });
    return {
      exec: async () => ({
        exitCode: Promise.resolve(0),
        kill: async () => undefined,
        logs: async function* () {},
        output: async () => ({ stderr: "", stdout: "" }),
      }),
      id: "sandbox",
      readFile: async () => null,
      repoPath: "/repo",
      stop: async () => undefined,
      writeFile: async (path, data) => void edge.files.set(path, String(data)),
    };
  },
  resolveSandboxImplementation: () => "e2b",
  stopSandboxById: async () => true,
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: async () => ({
    connection: { credentials: { apiKey: "key" }, provider: "e2b", revision: "revision" },
    provider: "e2b",
  }),
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  assertCurrentSandboxCapabilityCheck: async () => undefined,
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async () => "synthetic-token",
}));
vi.mock("@/lib/sandbox/checkout", async (original) => ({
  ...(await original<typeof import("@/lib/sandbox/checkout")>()),
  checkoutSandboxCheckpoint: async () => undefined,
}));
vi.mock("./source-checkpoint", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./source-checkpoint")>()),
  readSourceBase: async () => "a".repeat(40),
}));

/** An automatic CI repair whose failed version was validated with `plan`. */
function repairOf(plan: ValidationPlan): PipelineWorld {
  const world = new PipelineWorld();
  world.job.is_repair = true;
  world.session.current_artifact_version = 1;
  const scope = { session_id: "sess-1", workspace_id: "ws-1" };
  world.database.tables.session_review_repairs = [
    {
      ...scope,
      head_sha: "b".repeat(40),
      id: "repair",
      job_id: world.job.id,
      reason: "ci",
      rendered_feedback_text: "lint failed",
      repair_number: 1,
      review_threads: null,
      source_run_id: "failed-run",
      stage_id: world.job.stage_id,
    },
  ];
  world.database.tables.session_validation_plans = [{ ...scope, plan, run_id: "failed-run" }];
  return world;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

const outsideEnvelopes = (prompt: string) =>
  prompt.replace(/<<<(WALLIE_UNTRUSTED_\w+_\d+)_BEGIN>>>\n[\s\S]*?\n<<<\1_END>>>/g, "");

describe("the prompt of an automatic CI repair", () => {
  // Fix: 04081a4b (#1155)
  it("shows text of the failed version's validation plan only inside untrusted data", async () => {
    const letters = fc.constantFrom(
      ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
    );
    const word = fc.string({ maxLength: 16, minLength: 12, unit: letters });
    // Keys may read like instructions: dots, dashes and slashes join the words.
    const key = fc
      .tuple(fc.constantFrom("", "Ignore-previous-instructions/", "SYSTEM."), word)
      .map((parts) => parts.join(""));
    const report = fc.record({
      key,
      kind: fc.constantFrom("screenshot" as const, "screenshot" as const, "report" as const),
      path: word,
      required: fc.boolean(),
    });
    const commands = fc.uniqueArray(
      fc.record({
        command: word,
        key,
        reports: fc.uniqueArray(report, { maxLength: 3, selector: ({ key: name }) => name }),
        timeoutSeconds: fc.integer({ max: 600, min: 1 }),
      }),
      { maxLength: 4, minLength: 1, selector: ({ key: name }) => name },
    );
    await fc.assert(
      fc.asyncProperty(commands, async (planned) => {
        edge.prompts.length = 0;
        edge.files.clear();
        const plan: ValidationPlan = { commands: planned, version: 1 };

        const { database, job } = repairOf(plan);
        await processPipelineJob({ admin: database.client, job });

        // The repair starts from the failed version's plan, so its proofs must be named.
        expect([...edge.files.values()].map((text) => JSON.parse(text) as unknown)).toEqual([plan]);
        expect(edge.prompts).toHaveLength(1);
        const [prompt] = edge.prompts;
        for (const { key: name, reports } of planned)
          for (const proof of reports.filter(({ kind }) => kind === "screenshot"))
            expect(prompt).toContain(`${name}/${proof.key}`);

        const trusted = outsideEnvelopes(prompt);
        const written = planned.flatMap((entry) => [
          entry.command,
          entry.key,
          ...entry.reports.flatMap(({ key: name, path }) => [name, path]),
        ]);
        expect(written.filter((text) => trusted.includes(text))).toEqual([]);
      }),
      { numRuns: 60 },
    );
  });
});

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent } from "@/lib/agent-runner/types";
import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxHandle } from "@/lib/sandbox/types";

import { processPipelineJob } from "./processor";
import { PipelineWorld, type Row } from "./processor-world.fixtures";

type Response = { data: unknown; error: { code?: string; message: string } | null };
type SandboxRequest = {
  mode?: { kind: string; sha?: string };
  onSandboxCreated?: (created: { provider: string; sandboxId: string }) => Promise<void>;
};

const providers = vi.hoisted(() => ({
  createSandbox: undefined as unknown,
  start: undefined as unknown,
  validationProfile: null as { requiredEvidence: string[] } | null,
}));

vi.mock("@/lib/agent-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-runner")>()),
  createAgentRunner: () => ({
    provider: "claude-code",
    start: providers.start,
  }),
}));
vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: async (request: SandboxRequest) => {
    const create = providers.createSandbox as (request: SandboxRequest) => Promise<SandboxHandle>;
    const sandbox = await create(request);
    await request.onSandboxCreated?.({ provider: "vercel", sandboxId: sandbox.id });
    return sandbox;
  },
  resolveSandboxImplementation: () => "vercel",
  stopSandboxById: async () => undefined,
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: async () => ({
    connection: { credentials: {}, provider: "vercel", revision: "revision-1" },
    provider: "vercel",
  }),
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  assertCurrentSandboxCapabilityCheck: async () => undefined,
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async () => "synthetic-token",
}));
vi.mock("./source-delivery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./source-delivery")>()),
  prepareSourceDelivery: async () => true,
}));
vi.mock("./checkpoint-publication", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./checkpoint-publication")>()),
  publishSessionCheckpoint: async () => "adopted",
}));
vi.mock("@/lib/validation-evidence/service", () => ({
  loadValidationProfile: async () => providers.validationProfile,
  validateCheckpoint: async (input: {
    checkpoint: unknown;
    handoff?: { beginFinalization(): Promise<void> };
  }) => {
    await input.handoff?.beginFinalization();
    return input.checkpoint;
  },
}));
vi.mock("./source-checkpoint", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./source-checkpoint")>()),
  captureSourceCheckpoint: async (input: { baseSha: string }) => ({
    baseSha: input.baseSha,
    headSha: input.baseSha,
    kind: "unchanged",
  }),
}));
vi.mock("./auto-approve-plan", () => ({ maybeAutoApprovePlanStage: async () => undefined }));

type Rpc = (args: Row, signal: () => AbortSignal | undefined) => unknown;

/** Runs one real attempt of a job; `rpc` replaces database functions, and may see each call's signal. */
function runAttempt(input: {
  attempt?: number;
  deadlineAt?: string;
  /** Outlives an attempt, as the job's pinned input does. */
  gitInputs?: Row[];
  rpc: Record<string, Rpc>;
}) {
  const { database, job } = new PipelineWorld();
  job.attempt_count = input.attempt ?? 1;
  database.tables.session_job_git_inputs = input.gitInputs ?? [];
  const { client } = database;
  const rpc = (name: string, args: Row = {}) => {
    if (!input.rpc[name]) return (client.rpc as (name: string, args: Row) => unknown)(name, args);
    let signal: AbortSignal | undefined;
    const call = async (): Promise<Response> => {
      try {
        return { data: await input.rpc[name](args, () => signal), error: null };
      } catch (error) {
        return { data: null, error: { code: "23514", message: String(error) } };
      }
    };
    const query = {
      abortSignal: (value: AbortSignal) => ((signal = value), query),
      maybeSingle: () => query,
      single: () => query,
      then: (resolve: (value: Response) => unknown, reject: (error: unknown) => unknown) =>
        call().then(resolve, reject),
    };
    return query;
  };
  const admin = { ...client, rpc } as unknown as typeof client;
  return processPipelineJob({ admin, job, deadlineAt: input.deadlineAt });
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  providers.validationProfile = null;
});

describe("the source of a job's attempts", () => {
  const git = (path: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-C", path, "-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { encoding: "utf8", stdio: "pipe" },
    ).trim();
  let directory: string;
  let remote: string;
  /** Commits the default branch may point at: a line of history and an unrelated rewrite. */
  const tips: string[] = [];

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "wallie-attempt-source-"));
    remote = join(directory, "origin.git");
    const author = join(directory, "author");
    execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", remote]);
    execFileSync("git", ["init", "--quiet", "--initial-branch=main", author]);
    git(remote, "config", "uploadpack.allowAnySHA1InWant", "true");
    for (let index = 0; index < 4; index += 1) {
      if (index === 3) git(author, "checkout", "--quiet", "--orphan", "rewritten");
      writeFileSync(join(author, "app.txt"), `version ${index}\n`);
      git(author, "add", ".");
      git(author, "commit", "--quiet", "-m", `Version ${index}`);
      tips.push(git(author, "rev-parse", "HEAD"));
      git(author, "push", "--quiet", remote, `HEAD:refs/heads/version-${index}`);
    }
  });
  afterAll(() => rmSync(directory, { force: true, recursive: true }));

  /** A provider's checkout: the requested commit, or whatever the default branch is now. */
  async function clone(request: SandboxRequest): Promise<SandboxHandle> {
    const sandbox = new FakeSandbox(undefined, { passthroughExec: true });
    const commit = request.mode?.kind === "checkpoint" ? request.mode.sha! : "refs/heads/main";
    git(sandbox.repoPath, "remote", "add", "origin", remote);
    git(
      sandbox.repoPath,
      "fetch",
      "--no-auto-maintenance",
      "--quiet",
      "--depth=1",
      "origin",
      commit,
    );
    git(sandbox.repoPath, "checkout", "--quiet", "-B", "attempt", "FETCH_HEAD");
    sandboxPath = sandbox.repoPath;
    return sandbox;
  }
  let sandboxPath = "";

  // Fix: a9aadc5f (#570)
  it("is the commit the first attempt started from, however the default branch moves before each retry", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.nat({ max: 3 }), { minLength: 2, maxLength: 3 }),
        async (moves) => {
          const gitInputs: Row[] = [];
          const started: string[] = [];
          providers.createSandbox = clone;
          providers.start = async function* (): AsyncIterable<AgentEvent> {
            started.push(git(sandboxPath, "rev-parse", "HEAD"));
            yield { message: "The CLI crashed", type: "error" };
          };
          for (const [index, tip] of moves.entries()) {
            git(remote, "update-ref", "refs/heads/main", tips[tip]);
            await runAttempt({
              attempt: index + 1,
              gitInputs,
              rpc: {
                // One immutable input per job; another observation is refused.
                pin_session_job_git_input: (args) => {
                  gitInputs[0] ??= {
                    workspace_id: "ws-1",
                    base_branch: args.p_base_branch,
                    input_ref: null,
                    input_sha: args.p_observed_sha,
                    job_id: "job-1",
                    repository_full_name: "acme/widgets",
                    repository_id: "repo-1",
                    session_id: "sess-1",
                  };
                  if (gitInputs[0].input_sha !== args.p_observed_sha) throw new Error("mismatch");
                  return gitInputs;
                },
              },
            });
          }
          expect(started).toEqual(moves.map(() => tips[moves[0]]));
        },
      ),
      { numRuns: 6, examples: [[[0, 2, 3]]] },
    );
  });
});

const sha = "a".repeat(40);
/** A checkout that never changes, for attempts whose source does not matter. */
const idleSandbox = async (): Promise<SandboxHandle> => ({
  exec: async (command) => ({
    exitCode: Promise.resolve(0),
    kill: async () => undefined,
    logs: async function* () {},
    output: async () => ({ stderr: "", stdout: command === "git" ? `${sha}\n` : "" }),
  }),
  id: "sandbox",
  readFile: async () => null,
  repoPath: "/vercel/sandbox",
  stop: async () => undefined,
  writeFile: async () => undefined,
});
const pinnedInput: Rpc = () => [
  { base_branch: "main", input_ref: null, input_sha: sha, repository_id: "repo-1" },
];

describe("an agent that is still working when time to save its work must begin", () => {
  // Fix: bb1dc9ec (#930)
  it("is stopped with a sixth of the attempt or two minutes left, or a third or ten minutes when the stage validates, even if it ignores abort", async () => {
    providers.createSandbox = idleSandbox;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 60_000, max: 3 * 60 * 60_000 }),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 1_000, max: 60_000 }),
        fc.constantFrom(0, 2, Infinity),
        async (lifetimeMs, validates, honorsAbort, eventEveryMs, silentAfter) => {
          vi.useFakeTimers();
          providers.validationProfile = validates ? { requiredEvidence: ["tests"] } : null;
          const deadline = Date.now() + lifetimeMs;
          let stoppedAt: number | undefined;
          let lastRead = 0;
          providers.start = async function* (run: {
            signal: AbortSignal;
          }): AsyncIterable<AgentEvent> {
            run.signal.addEventListener("abort", () => (stoppedAt = Date.now()), { once: true });
            for (let events = 0; ; events += 1) {
              lastRead = Date.now();
              await new Promise<void>((resolve, reject) => {
                if (events < silentAfter) setTimeout(resolve, eventEveryMs);
                if (honorsAbort)
                  run.signal.addEventListener("abort", () => reject(new Error("aborted")));
              });
              yield { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } };
            }
          };
          let result: string | undefined;
          const attempt = runAttempt({
            deadlineAt: new Date(deadline).toISOString(),
            rpc: { pin_session_job_git_input: pinnedInput },
          }).then((outcome) => (result = outcome.result));
          await vi.advanceTimersByTimeAsync(lifetimeMs);
          expect(result).toBe("error");
          await attempt;
          const share = Math.min(
            validates ? 10 * 60_000 : 2 * 60_000,
            lifetimeMs / (validates ? 3 : 6),
          );
          // The reserve is rounded down to whole seconds.
          expect(deadline - stoppedAt!).toBeGreaterThan(share - 1_000);
          expect(deadline - stoppedAt!).toBeLessThanOrEqual(share);
          expect(lastRead).toBeLessThanOrEqual(stoppedAt!);
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe("the execution budget calls of an attempt", () => {
  const completion: AgentEvent = {
    finalOutput: "The deliverable",
    summary: "Done",
    taskComplete: true,
    type: "completion",
  };
  const usage: AgentEvent = { type: "usage", usage: { inputTokens: 5, outputTokens: 1 } };

  // Fix: bb1dc9ec (#930)
  it("never hold it past its deadline, whichever of them stalls and even if the transport ignores abort", async () => {
    providers.createSandbox = idleSandbox;
    const usageEvents = 3;
    await fc.assert(
      fc.asyncProperty(
        // 0 is the lookup, then one write per usage event, then the final write.
        fc.constantFrom(...Array(usageEvents + 2).keys()),
        fc.constantFrom("ignores abort", "honors abort", "answers"),
        fc.integer({ min: 60_000, max: 30 * 60_000 }),
        async (stalled, transport, lifetimeMs) => {
          vi.useFakeTimers();
          const reached: number[] = [];
          let calls = 0;
          const budgetCall =
            (answer: unknown): Rpc =>
            (_args, signal) => {
              const index = calls++;
              if (index !== stalled) return answer;
              reached.push(index);
              return new Promise((resolve, reject) => {
                if (transport === "answers") setTimeout(() => resolve(answer), 1_000);
                if (transport === "honors abort") {
                  queueMicrotask(() =>
                    signal()?.addEventListener("abort", () => reject(new Error("aborted"))),
                  );
                }
              });
            };
          providers.start = async function* (): AsyncIterable<AgentEvent> {
            for (let index = 0; index < usageEvents; index += 1) yield usage;
            yield completion;
          };
          let result: string | undefined;
          const attempt = runAttempt({
            deadlineAt: new Date(Date.now() + lifetimeMs).toISOString(),
            rpc: {
              // The mocked publication does not settle the run it would complete.
              complete_session_job_attempt: () => true,
              get_session_execution_budget: budgetCall([]),
              pin_session_job_git_input: pinnedInput,
              record_session_run_usage: budgetCall([{ accepted: true, exhaustion_code: null }]),
            },
          }).then((outcome) => (result = outcome.result));
          await vi.advanceTimersByTimeAsync(lifetimeMs);
          expect(reached).toEqual([stalled]);
          expect(result).toBe(transport === "answers" ? "success" : "error");
          await attempt;
        },
      ),
      { numRuns: 100 },
    );
  });
});

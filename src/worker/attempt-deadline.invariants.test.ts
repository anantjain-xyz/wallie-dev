import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runBenchmarkTrial } from "@/lib/factory-benchmarks/qualified-trial";
import {
  withIsolatedBenchmarkReplay,
  withQualifiedBenchmarkReplay,
} from "@/lib/factory-benchmarks/replay-sandbox";
import { processPipelineJob } from "@/lib/pipeline/processor";
import { WorkerAttemptDeadlineError } from "@/lib/pipeline/worker-attempt-deadline";
import { loadRequiredWorkspaceSandboxConnection } from "@/lib/sandbox-connections/server";
import type { Database, Tables } from "@/lib/supabase/database.types";

import { dispatchWork, recoverAttempt } from "./cloudflare/dispatch";
import { runClaimedJob } from "./loop";

vi.mock("@/lib/pipeline/processor", () => ({ processPipelineJob: vi.fn() }));
vi.mock("@/lib/factory-workflows/join-worker-runtime", () => ({
  processFactoryWorkflowJoinJob: vi.fn(async () => "ordinary"),
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: vi.fn(),
}));
vi.mock("@/lib/factory-benchmarks/replay-sandbox", () => ({
  withIsolatedBenchmarkReplay: vi.fn(),
  withQualifiedBenchmarkReplay: vi.fn(),
}));

const id = (part: number) => `c0211e3f-0000-4000-8000-${String(part).padStart(12, "0")}`;
const job = {
  id: id(1),
  workspace_id: id(2),
  session_id: id(3),
  attempt_count: 1,
} as Tables<"agent_jobs">;
const runId = id(4);
const connectionRevision = id(5);

const recordedTrial = (deadlineAt: string) => ({
  id: id(6),
  workspace_id: job.workspace_id,
  factory_id: id(7),
  actor_user_id: id(8),
  task_revision_id: id(9),
  policy_revision_id: id(10),
  policy_digest: "1".repeat(64),
  fixture_key: "2".repeat(64),
  runner_revision: "recorded-fixture-v1",
  sandbox_connection_revision: connectionRevision,
  session_id: job.session_id,
  job_id: job.id,
  run_id: runId,
  replay_execution_id: id(6),
  attempt_count: 1,
  deadline_at: deadlineAt,
});
const liveTrial = (deadlineAt: string) => ({
  runnerRevision: "openai-responses-v1",
  identity: {
    trialId: id(6),
    jobId: job.id,
    runId,
    workspaceId: job.workspace_id,
    factoryId: id(7),
    sessionId: job.session_id,
    actorUserId: id(8),
    attemptCount: 1,
  },
  deadlineAt,
  taskRevisionId: id(9),
  policyRevisionId: id(10),
  policyDigest: "1".repeat(64),
  workerRuntime: "node",
  sandboxConnectionRevision: connectionRevision,
  inferenceConnectionRevision: id(11),
  candidate: {
    definitionRevisionId: id(12),
    definitionDigest: "3".repeat(64),
    effectiveExecutionDigest: "4".repeat(64),
    qualificationId: id(13),
    harness: "codex",
    upstreamModel: "gpt-4.1-2025-04-14",
    nativeModel: "gpt-4.1-2025-04-14",
    toolchain: {
      image: `vcr.vercel.com/vercel/sandbox/universal@sha256:${"5".repeat(64)}`,
      cliVersion: "1.2.3",
      cliDigest: "6".repeat(64),
    },
  },
});

// Answers database requests by table or RPC name and records the RPC names in order.
function database(answer: (name: string) => unknown) {
  const calls: string[] = [];
  const admin = createClient<Database>("https://database.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input) => {
        const { pathname } = new URL(String(input));
        const name = pathname.split("/").at(-1) ?? "";
        if (pathname.includes("/rpc/")) calls.push(name);
        return Response.json(await answer(name));
      },
    },
  });
  return { admin, calls };
}

const retirements = (calls: string[]) =>
  calls.filter((name) => /^fail_\w+_job_attempt$/.test(name));

const failure = fc.constantFrom(
  () => new Error("The provider answered with status 500."),
  () => new DOMException("The provider timed out.", "TimeoutError"),
  () => new DOMException("The request was aborted.", "AbortError"),
  () => Object.assign(new Error("Deadline exceeded."), { name: "TimeoutError", code: "ETIMEDOUT" }),
);
// A deadline that has already passed in one of five cases.
const limitMs = (max: number) =>
  fc.oneof(
    { weight: 4, arbitrary: fc.integer({ min: 1, max }) },
    { weight: 1, arbitrary: fc.integer({ min: -5_000, max: 0 }) },
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://wallie.example");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("benchmark attempt deadlines", () => {
  // Fix: c0211e3f (#732)
  it("retires an attempt as past its deadline if and only if its worker, dispatch or trial deadline ended it, wherever it was waiting", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          runner: fc.constantFrom("recorded-fixture-v1", "openai-responses-v1"),
          at: fc.constantFrom("processor", "start", "start", "sandbox", "recording"),
          fails: fc.option(failure, { freq: 2 }),
          workerMs: fc.integer({ min: 1, max: 600_000 }),
          dispatchMs: limitMs(600_000),
          trialMs: limitMs(200_000),
        }),
        async ({ runner, at, fails, workerMs, dispatchMs, trialMs }) => {
          const begun = Date.now();
          const reach = async (step: string, reached: unknown) => {
            if (step !== at) return reached;
            if (fails) throw fails();
            return new Promise(() => {});
          };
          const after = (ms: number) => new Date(begun + ms).toISOString();
          const { admin, calls } = database((name) => {
            switch (name) {
              case "factory_benchmark_trials":
                return { runner_revision: runner };
              case "start_factory_benchmark_trial":
                return reach("start", recordedTrial(after(trialMs)));
              case "start_factory_benchmark_live_trial":
                return reach("start", liveTrial(after(trialMs)));
              case "fail_factory_benchmark_trial":
                return reach("recording", true);
              case "agent_runs":
                return { id: runId };
              default:
                return "error";
            }
          });
          vi.mocked(loadRequiredWorkspaceSandboxConnection).mockResolvedValue({
            provider: "vercel",
            connection: {
              provider: "vercel",
              revision: connectionRevision,
              credentials: { projectId: "project", teamId: "team", token: "token" },
            },
          });
          const sandbox = async () => {
            await reach("sandbox", null);
            throw new Error("The sandbox could not be created.");
          };
          vi.mocked(withIsolatedBenchmarkReplay).mockImplementation(sandbox);
          vi.mocked(withQualifiedBenchmarkReplay).mockImplementation(sandbox);
          vi.mocked(processPipelineJob).mockImplementation(async (input) => {
            await reach("processor", null);
            return runBenchmarkTrial({
              ...input,
              admin: input.admin ?? admin,
              workerRuntime: "node",
            });
          });

          let settled = false;
          const attempt = runClaimedJob(admin, job, {
            captureOrderedEvents: false,
            timeoutMs: workerMs,
            deadlineAt: after(dispatchMs),
          }).then(() => (settled = true));
          // Lets every reply arrive before the clock moves on to the next deadline.
          for (let pause = 0; pause < 40 && !settled; pause += 1) {
            await new Promise((resolve) => setImmediate(resolve));
          }
          await vi.advanceTimersByTimeAsync(600_000);
          await attempt;

          const expired =
            dispatchMs <= 0 || (trialMs <= 0 && (at === "sandbox" || at === "recording"));
          const expected =
            expired || !fails
              ? ["fail_deadline_session_job_attempt"]
              : at === "sandbox"
                ? []
                : ["fail_stalled_session_job_attempt"];
          expect(retirements(calls)).toEqual(expected);
          // The runner records an ordinary sandbox failure itself.
          if (expected.length === 0) expect(calls.at(-1)).toBe("fail_factory_benchmark_trial");
        },
      ),
      { numRuns: 400 },
    );
  });

  // Fix: c0211e3f (#732)
  it("ends a start that is never answered as past its deadline, at that deadline, without a signal from the worker", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("recorded-fixture-v1", "openai-responses-v1"),
        fc.integer({ min: 1, max: 600_000 }),
        async (runner, remainingMs) => {
          const { admin, calls } = database((name) =>
            name === "factory_benchmark_trials"
              ? { runner_revision: runner }
              : new Promise(() => {}),
          );
          let ended: unknown = "running";
          const trial = runBenchmarkTrial({
            admin,
            job,
            deadlineAt: new Date(Date.now() + remainingMs).toISOString(),
            workerRuntime: "node",
          }).then(
            () => (ended = "completed"),
            (error: unknown) => (ended = error),
          );
          // Lets the start request go out before the clock moves on to the deadline.
          for (let pause = 0; pause < 40 && !calls.length; pause += 1) {
            await new Promise((resolve) => setImmediate(resolve));
          }
          expect(calls).toHaveLength(1);
          await vi.advanceTimersByTimeAsync(remainingMs - 1);
          expect(ended).toBe("running");
          await vi.advanceTimersByTimeAsync(1);
          await trial;
          expect(ended).toBeInstanceOf(WorkerAttemptDeadlineError);
        },
      ),
    );
  });

  // Fix: c0211e3f (#732)
  it("recovers a dispatched attempt as past its deadline if and only if that deadline is what ended it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.constantFrom("running", "error"), { nil: null }),
        fc.integer({ min: -100_000, max: 100_000 }),
        fc.option(fc.lorem({ mode: "sentences", maxCount: 1 })),
        async (runStatus, remainingMs, interruption) => {
          const dispatch = {
            job_id: job.id,
            attempt_count: 1,
            workflow_id: "workflow",
            deadline_at: new Date(Date.now() + remainingMs).toISOString(),
          };
          const { admin, calls } = database((name) => {
            switch (name) {
              case "agent_jobs":
                return { status: "running", attempt_count: 1 };
              case "agent_runs":
                return runStatus && { id: runId, status: runStatus };
              case "worker_dispatches":
                return [dispatch];
              case "claim_next_worker_dispatch":
              case "worker_auth_dispatches":
              case "claim_next_worker_auth_dispatch":
                return [];
              default:
                return "error";
            }
          });
          if (interruption !== null) {
            await recoverAttempt(admin, job.id, 1, interruption);
            expect(retirements(calls)).toEqual(["fail_stalled_session_job_attempt"]);
            calls.length = 0;
          }
          await recoverAttempt(admin, job.id, 1, new WorkerAttemptDeadlineError("Too late."));
          expect(retirements(calls)).toEqual(["fail_deadline_session_job_attempt"]);
          calls.length = 0;

          const workflows = { create: vi.fn(async () => {}), get: vi.fn() };
          await dispatchWork(
            admin,
            { attempts: workflows, auth: workflows },
            { maxConcurrent: 1, timeoutMs: 60_000 },
          );
          expect(retirements(calls)).toEqual(
            remainingMs <= 0 ? ["fail_deadline_session_job_attempt"] : [],
          );
          expect(workflows.create).toHaveBeenCalledTimes(remainingMs <= 0 ? 0 : 1);
        },
      ),
    );
  });
});

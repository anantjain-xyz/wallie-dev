import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Tables } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({
  processPipelineJob: vi.fn(),
  processFactoryWorkflowJoinJob: vi.fn(),
}));

vi.mock("@/lib/pipeline/processor", () => ({ processPipelineJob: mocked.processPipelineJob }));
vi.mock("@/lib/factory-workflows/join-worker-runtime", () => ({
  processFactoryWorkflowJoinJob: mocked.processFactoryWorkflowJoinJob,
}));

import { runClaimedJob } from "./loop";

type Work = { ends: "resolves" | "rejects"; at: number } | { ends: "never" | "when aborted" };
type DatabaseStep = "answers" | "fails" | "never answers" | "waits for abort";

const START = Date.parse("2026-06-01T00:00:00Z");

function waitForAbort(signal: AbortSignal) {
  return new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function perform(work: Work, signal: AbortSignal): Promise<unknown> {
  switch (work.ends) {
    case "resolves":
      return new Promise((resolve) => setTimeout(resolve, work.at));
    case "rejects":
      return new Promise((_, reject) =>
        setTimeout(() => reject(new Error("provider failed")), work.at),
      );
    case "when aborted":
      return waitForAbort(signal);
    case "never":
      return new Promise(() => {});
  }
}

/** The three writes and reads attempt recovery makes, each with its own behaviour. */
function recoveryDatabase(
  runId: string | null,
  steps: Record<"lookup" | "retire" | "history", DatabaseStep>,
) {
  const rpcs: { name: string; args: Record<string, unknown> }[] = [];
  const answer = (step: DatabaseStep, signal: AbortSignal, data: unknown): Promise<unknown> => {
    if (step === "never answers") return new Promise(() => {});
    if (step === "waits for abort") return waitForAbort(signal);
    return Promise.resolve(
      step === "fails"
        ? { data: null, error: { message: "database unavailable" } }
        : { data, error: null },
    );
  };
  const admin = {
    from: (table: string) => {
      const lookup = {
        eq: () => lookup,
        abortSignal: (signal: AbortSignal) => ({
          maybeSingle: () => answer(steps.lookup, signal, runId ? { id: runId } : null),
        }),
      };
      return {
        select: () => {
          if (table !== "agent_runs") throw new Error(`Unexpected read of ${table}`);
          return lookup;
        },
        insert: () => ({
          abortSignal: (signal: AbortSignal) => answer(steps.history, signal, null),
        }),
      };
    },
    rpc: (name: string, args: Record<string, unknown>) => ({
      abortSignal: (signal: AbortSignal) => {
        rpcs.push({ name, args });
        return answer(steps.retire, signal, "error");
      },
    }),
  };
  return { admin, rpcs };
}

const databaseStep = fc.oneof(
  { weight: 4, arbitrary: fc.constant<DatabaseStep>("answers") },
  {
    weight: 2,
    arbitrary: fc.constantFrom<DatabaseStep>("fails", "never answers", "waits for abort"),
  },
);

const scenario = fc
  .record({
    timeoutMs: fc.integer({ min: 2, max: 60_000 }),
    recoveryMs: fc.integer({ min: 1, max: 20_000 }),
  })
  .chain(({ timeoutMs, recoveryMs }) =>
    fc.record({
      timeoutMs: fc.constant(timeoutMs),
      recoveryMs: fc.constant(recoveryMs),
      // A dispatched attempt also carries an absolute deadline; the earlier one binds.
      absoluteAfter: fc.option(fc.integer({ min: 2, max: 60_000 }), { nil: undefined }),
      stage: fc.constantFrom("workflow join", "pipeline"),
      work: fc.oneof(
        {
          weight: 2,
          arbitrary: fc.record({
            ends: fc.constantFrom("resolves" as const, "rejects" as const),
            at: fc.nat(120_000),
          }),
        },
        {
          weight: 2,
          arbitrary: fc.record({
            ends: fc.constantFrom("never" as const, "when aborted" as const),
          }),
        },
      ),
      runId: fc.option(fc.constant("run-7"), { nil: null }),
      steps: fc.record({ lookup: databaseStep, retire: databaseStep, history: databaseStep }),
    }),
  );

const job = { id: "job-7", attempt_count: 4, workspace_id: "ws-1" } as Tables<"agent_jobs">;

describe("runClaimedJob invariants", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  // Fix: de94f57a (#558)
  it("releases its slot by the attempt deadline plus the recovery limit, whatever the processor or the database does", async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async (input) => {
        vi.setSystemTime(START);
        const deadlineMs = Math.min(input.timeoutMs, input.absoluteAfter ?? Infinity);
        // Work ending in the deadline's own millisecond has no defined winner; end it just after.
        const work: Work =
          "at" in input.work && input.work.at === deadlineMs
            ? { ...input.work, at: deadlineMs + 1 }
            : input.work;
        const endsAt = "at" in work ? work.at : Infinity;
        let signal: AbortSignal | undefined;
        const run = (execution: { signal: AbortSignal }) => {
          signal = execution.signal;
          return perform(work, execution.signal);
        };
        mocked.processFactoryWorkflowJoinJob.mockImplementation(async (execution) => {
          if (input.stage === "pipeline") return "ordinary";
          await run(execution);
          return "handled";
        });
        mocked.processPipelineJob.mockImplementation(run);
        const { admin, rpcs } = recoveryDatabase(input.runId, input.steps);

        let releasedAt = Infinity;
        void runClaimedJob(admin as never, job, {
          timeoutMs: input.timeoutMs,
          recoveryTimeoutMs: input.recoveryMs,
          ...(input.absoluteAfter
            ? { deadlineAt: new Date(START + input.absoluteAfter).toISOString() }
            : {}),
        }).then(() => {
          releasedAt = Date.now() - START;
        });
        await vi.advanceTimersByTimeAsync(300_000);

        const stoppedAt = Math.min(endsAt, deadlineMs);
        expect(releasedAt).toBeGreaterThanOrEqual(stoppedAt);
        expect(releasedAt).toBeLessThanOrEqual(stoppedAt + input.recoveryMs);

        const finished = work.ends === "resolves" && endsAt < deadlineMs;
        expect(signal?.aborted).toBe(!finished);
        if (finished) {
          expect(releasedAt).toBe(endsAt);
          expect(rpcs).toEqual([]);
          return;
        }
        // Recovery only ever names this attempt, and says whether its deadline passed.
        const expected = {
          name:
            endsAt < deadlineMs
              ? "fail_stalled_session_job_attempt"
              : "fail_deadline_session_job_attempt",
          args: expect.objectContaining({
            p_job_id: job.id,
            p_attempt_count: job.attempt_count,
            p_run_id: input.runId ?? undefined,
          }),
        };
        expect(rpcs).toEqual(input.steps.lookup === "answers" ? [expected] : []);
      }),
      { numRuns: 200 },
    );
  });
});

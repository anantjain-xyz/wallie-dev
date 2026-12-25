import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dispatchWork } from "./dispatch";

const NOW = Date.UTC(2026, 11, 1, 12);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Attempt = {
  offsetMs: number;
  hasRun: boolean;
  sourceRecovery: boolean;
  maxRetries: number;
};

/** A database with one undelivered dispatch per attempt, all of them running. */
function database(attempts: readonly Attempt[]) {
  const jobs = attempts.map((attempt, index) => ({
    ...attempt,
    id: `job-${index}`,
    status: "running",
    settlements: 0,
    delivered: 0,
  }));
  const jobOf = (id: unknown) => jobs.find((job) => job.id === id)!;
  const from = (table: string) => {
    const filters: Record<string, unknown> = {};
    const query = {
      select: () => query,
      update: () => query,
      is: () => query,
      in: () => query,
      gt: () => query,
      order: () => query,
      limit: () => query,
      eq: (column: string, value: unknown) => {
        filters[column] = value;
        return query;
      },
      maybeSingle: async () => {
        if (table === "agent_jobs") {
          return { data: { status: jobOf(filters.id).status, attempt_count: 1 }, error: null };
        }
        if (table === "agent_runs") {
          const job = jobOf(filters.agent_job_id);
          const run = {
            id: `run-${job.id}`,
            status: "running",
            source_recovery_required: job.sourceRecovery,
            workspace_id: job.id,
            session_id: "session",
          };
          return { data: job.hasRun ? run : null, error: null };
        }
        return { data: { value_json: jobOf(filters.workspace_id).maxRetries }, error: null };
      },
      then: (resolve: (value: unknown) => unknown) => {
        const pending = jobs.map((job) => ({
          job_id: job.id,
          attempt_count: 1,
          workflow_id: `${job.id}-1`,
          deadline_at: new Date(NOW + job.offsetMs).toISOString(),
        }));
        return Promise.resolve({
          data: table === "worker_dispatches" ? pending : [],
          error: null,
        }).then(resolve);
      },
    };
    return query;
  };
  const rpc = async (name: string, args: Record<string, unknown>) => {
    if (!name.startsWith("fail_")) return { data: [], error: null };
    const job = jobOf(args.p_job_id);
    // As in Postgres: only the retrying RPC can queue the job again.
    job.status = args.p_retry === true ? "queued" : "error";
    job.settlements += 1;
    return { data: job.status, error: null };
  };
  const binding = {
    create: async ({ params }: { params: { jobId: string } }) => {
      jobOf(params.jobId).delivered += 1;
    },
    get: async () => ({ status: async () => ({ status: "running" }) }),
  };
  return { jobs, admin: { from, rpc }, binding };
}

describe("dispatching captured attempts", () => {
  // The dispatch half of c0211e3f (#732). It was right before that fix too: the
  // regression test is cloudflare/tests/session-attempt.invariants.test.ts.
  it("settles every attempt whose deadline has passed exactly once, never queued again or delivered, and delivers every other attempt", async () => {
    const attempt = fc.record({
      offsetMs: fc.oneof(
        fc.constantFrom(-1, 0, 1),
        fc.integer({ min: -3_600_000, max: 3_600_000 }),
      ),
      hasRun: fc.boolean(),
      sourceRecovery: fc.boolean(),
      maxRetries: fc.integer({ min: 0, max: 10 }),
    });
    const expiredAttempt = { offsetMs: 0, hasRun: true, sourceRecovery: false, maxRetries: 3 };
    await fc.assert(
      fc.asyncProperty(fc.array(attempt, { maxLength: 6 }), async (attempts) => {
        const { jobs, admin, binding } = database(attempts);
        await dispatchWork(
          admin as unknown as Parameters<typeof dispatchWork>[0],
          { attempts: binding, auth: binding as never },
          { maxConcurrent: 1, timeoutMs: 60_000 },
        );
        expect(
          jobs.map(({ offsetMs, status, settlements, delivered }) => ({
            offsetMs,
            status,
            settlements,
            delivered,
          })),
        ).toEqual(
          attempts.map(({ offsetMs }) =>
            offsetMs <= 0
              ? { offsetMs, status: "error", settlements: 1, delivered: 0 }
              : { offsetMs, status: "running", settlements: 0, delivered: 1 },
          ),
        );
      }),
      { examples: [[[expiredAttempt]]] },
    );
  });
});

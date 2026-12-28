import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const HOUR = 3_600_000;
const STALL_TIMEOUT = 5 * 60_000;
const FRESH_WINDOW = 60_000;
const HEARTBEAT_INTERVAL = 10_000;
const POLL_INTERVAL = 2_000;

type Row = Record<string, unknown>;

const mocked = vi.hoisted(() => ({
  admin: { from: vi.fn(), rpc: vi.fn() },
  runClaimedJob: vi.fn(),
  claimNextJob: vi.fn(),
  drainConnectors: vi.fn(),
  stoppedSandboxes: [] as string[],
}));

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => mocked.admin }));
vi.mock("@/lib/cursor/auth-processor", () => ({
  startCursorAuthProcessor: () => ({ stop: async () => {} }),
}));
vi.mock("@/lib/pipeline/cancel", () => ({
  isActiveAgentRunStatus: (status: string) => ["queued", "started", "running"].includes(status),
  stopRunSandbox: async (_admin: unknown, run: { sandbox_id: string }) => {
    mocked.stoppedSandboxes.push(run.sandbox_id);
    return true;
  },
}));
vi.mock("./invariant-monitor", () => ({
  monitorRuntimeInvariants: async () => {},
  RUNTIME_INVARIANT_MONITOR_INTERVAL_MS: 1e9,
}));
vi.mock("./loop", () => ({
  claimNextJob: mocked.claimNextJob,
  runClaimedJob: mocked.runClaimedJob,
}));
// Only the heartbeat and scheduler run here: other timers are idle or far in the future.
vi.mock("@/lib/bots/pool", () => ({ createBotTurnPool: () => ({ fill: () => {} }) }));
vi.mock("./connector-drains", () => ({ createConnectorDrains: () => mocked.drainConnectors }));
vi.mock("@/lib/bots/events", () => ({
  createBotSessionEventDrainer: () => ({ run: () => {} }),
}));
vi.mock("@/lib/pipeline/canonical-pr-publisher", () => ({
  drainCanonicalPullRequests: async () => {},
}));
vi.mock("@/lib/pipeline/pr-merge", () => ({ drainSessionPrMerges: async () => {} }));
vi.mock("./config", () => ({
  parseWorkerConfig: () => ({
    jobTimeoutMs: 1_800_000,
    defaultConcurrencyLimit: 2,
    defaultStallTimeoutMs: STALL_TIMEOUT,
    heartbeatIntervalMs: HEARTBEAT_INTERVAL,
    maxConcurrentJobs: 3,
    pollIntervalMs: POLL_INTERVAL,
    reconcileIntervalMs: 1e9,
    sandboxReapIntervalMs: 1e9,
    stallSweepIntervalMs: 1e9,
    workerId: "worker-1",
  }),
}));

import { sweepStalledRuns } from "./stall-detector";

/** An in-memory PostgREST that applies every filter the worker sends. */
function database(tables: Record<string, Row[]>) {
  const retired: string[] = [];
  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const filters: ((row: Row) => boolean)[] = [];
    let order: string | undefined;
    let range: [number, number] | undefined;
    let change: Row | undefined;
    let remove = false;
    const execute = async () => {
      const selected = rows.filter((row) => filters.every((matches) => matches(row)));
      if (change) for (const row of selected) Object.assign(row, structuredClone(change));
      if (remove) for (const row of selected) rows.splice(rows.indexOf(row), 1);
      if (order) selected.sort((a, b) => (String(a[order!]) < String(b[order!]) ? -1 : 1));
      return {
        data: structuredClone(range ? selected.slice(range[0], range[1] + 1) : selected),
        error: null,
      };
    };
    const query = {
      select: () => query,
      update: (values: Row) => ((change = values), query),
      delete: () => ((remove = true), query),
      insert: async (row: Row) => (rows.push(row), { error: null }),
      upsert: async (row: Row, options: { onConflict: string }) => {
        const index = rows.findIndex(
          (item) => item[options.onConflict] === row[options.onConflict],
        );
        rows.splice(index < 0 ? rows.length : index, index < 0 ? 0 : 1, structuredClone(row));
        return { error: null };
      },
      eq: (key: string, value: unknown) => (filters.push((row) => row[key] === value), query),
      in: (key: string, values: readonly unknown[]) => (
        filters.push((row) => values.includes(row[key])),
        query
      ),
      gte: (key: string, value: string) => (
        filters.push((row) => Date.parse(String(row[key])) >= Date.parse(value)),
        query
      ),
      order: (key: string) => ((order = key), query),
      range: (start: number, end: number) => ((range = [start, end]), query),
      maybeSingle: async () => {
        const { data } = await execute();
        return { data: data[0] ?? null, error: null };
      },
      then: (resolve: (value: Awaited<ReturnType<typeof execute>>) => unknown) =>
        execute().then(resolve),
    };
    return query;
  };
  const rpc = async (name: string, args: { p_job_id: string }) => {
    if (name !== "fail_stalled_session_job_attempt") throw new Error(`Unexpected RPC ${name}`);
    retired.push(args.p_job_id);
    const run = tables.agent_runs?.find((row) => row.agent_job_id === args.p_job_id);
    if (run) run.status = "error";
    return { data: "queued", error: null };
  };
  return { from, retired, rpc, tables };
}

/** A claimed job and the run of its current attempt, last active `idleMs` ago. */
function claimed(id: string, idleMs: number, now: number, sourceNeeded = false) {
  const at = new Date(now - idleMs).toISOString();
  const owner = { workspace_id: "ws-1", attempt_count: 1, created_at: at, status: "running" };
  return {
    job: { ...owner, id, session_id: `session-${id}`, started_at: at },
    run: {
      ...owner,
      id: `run-${id}`,
      agent_job_id: id,
      last_activity_at: at,
      sandbox_id: `box-${id}`,
      source_recovery_required: sourceNeeded,
    },
  };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("heartbeat job ownership invariants", () => {
  beforeAll(() => {
    vi.useFakeTimers({
      now: new Date("2026-06-01T00:00:00Z"),
      toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
    });
  });
  afterAll(() => {
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Fix: 3ff6f36b (#142), 04fd262f (#42)
  it("the stall sweep retires a stalled attempt, and stops its sandbox unless the source needs it, exactly when no recent worker heartbeat lists it and it is not publishing", async () => {
    const jobIds = Array.from({ length: 8 }, (_, index) => `job-${index}`);
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            idle: fc.constantFrom(0, STALL_TIMEOUT - 1, STALL_TIMEOUT, STALL_TIMEOUT + 1, HOUR),
            // A sandbox still holding the only copy of the source is kept for recovery.
            sourceNeeded: fc.oneof(
              { weight: 4, arbitrary: fc.constant(false) },
              { weight: 1, arbitrary: fc.constant(true) },
            ),
            publication: fc.oneof(
              { weight: 3, arbitrary: fc.constant(null) },
              {
                weight: 1,
                arbitrary: fc.record({
                  status: fc.constantFrom("pending", "claimed", "adopted", "stale"),
                  deadlineIn: fc.constantFrom(-1, 0, 1, HOUR),
                }),
              },
            ),
          }),
          { minLength: 1, maxLength: jobIds.length },
        ),
        fc.array(
          fc.record({
            age: fc.constantFrom(0, 30_000, FRESH_WINDOW, FRESH_WINDOW + 1, HOUR),
            jobs: fc.subarray(jobIds),
          }),
          { maxLength: 4 },
        ),
        async (cases, heartbeats) => {
          const now = Date.now();
          const attempts = cases.map(({ idle, sourceNeeded }, index) =>
            claimed(jobIds[index]!, idle, now, sourceNeeded),
          );
          const db = database({
            agent_jobs: attempts.map((attempt) => attempt.job),
            agent_runs: attempts.map((attempt) => attempt.run),
            session_checkpoint_publications: cases.flatMap(({ publication }, index) =>
              publication
                ? [
                    {
                      job_id: jobIds[index],
                      run_id: `run-${jobIds[index]}`,
                      attempt_count: 1,
                      workspace_id: "ws-1",
                      status: publication.status,
                      deadline_at: new Date(now + publication.deadlineIn).toISOString(),
                    },
                  ]
                : [],
            ),
            worker_heartbeats: heartbeats.map(({ age, jobs }, index) => ({
              worker_id: `worker-${index}`,
              last_heartbeat_at: new Date(now - age).toISOString(),
              active_job_ids: jobs,
            })),
          });

          mocked.stoppedSandboxes.length = 0;
          await sweepStalledRuns(db as never, STALL_TIMEOUT);

          const listed = new Set(
            heartbeats.filter(({ age }) => age <= FRESH_WINDOW).flatMap(({ jobs }) => jobs),
          );
          const abandoned = cases
            .map((attempt, index) => ({ ...attempt, id: jobIds[index]! }))
            .filter(({ id, idle, publication }) => {
              const publishing =
                publication !== null &&
                ["pending", "claimed"].includes(publication.status) &&
                publication.deadlineIn > 0;
              return idle >= STALL_TIMEOUT && !listed.has(id) && !publishing;
            });
          expect(db.retired.sort()).toEqual(abandoned.map(({ id }) => id));
          expect(mocked.stoppedSandboxes.sort()).toEqual(
            abandoned.filter((attempt) => !attempt.sourceNeeded).map(({ id }) => `box-${id}`),
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  describe("running worker", () => {
    const db = database({});
    const running = new Map<string, () => void>();
    const signals = new Map<string, () => void>();
    let ready: string[] = [];

    beforeAll(async () => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      vi.spyOn(process, "on").mockImplementation((event, listener) => {
        signals.set(String(event), listener as () => void);
        return process;
      });
      mocked.admin.from.mockImplementation(db.from);
      mocked.admin.rpc.mockImplementation(db.rpc);
      mocked.claimNextJob.mockImplementation(async () => {
        const id = ready.shift();
        return id
          ? { outcome: "claimed", job: { id, attempt_count: 1, workspace_id: "ws-1" } }
          : { outcome: "idle" };
      });
      mocked.runClaimedJob.mockImplementation(
        (_admin: unknown, job: { id: string }) =>
          new Promise<void>((resolve) => {
            running.set(job.id, () => {
              running.delete(job.id);
              resolve();
            });
          }),
      );
      await import("./index");
      await settle();
    }, 60_000);

    afterAll(async () => {
      signals.get("SIGTERM")?.();
      for (const finish of [...running.values()]) finish();
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL * 2);
      await settle();
      expect(db.tables.worker_heartbeats).toEqual([]);
    });

    it("connector replies and Slack mentions are drained at the poll cadence, not by the reconcile timer", async () => {
      mocked.drainConnectors.mockClear();
      await vi.advanceTimersByTimeAsync(5 * POLL_INTERVAL);
      expect(mocked.drainConnectors).toHaveBeenCalledTimes(5);
    });

    // Fix: 3ff6f36b (#142)
    it("a live worker's heartbeat always lists exactly its running jobs, so no sweep retires one of them", async () => {
      let sequence = 0;
      await fc.assert(
        fc.asyncProperty(
          fc.array(
            fc.record({
              arrive: fc.nat(2),
              finish: fc.option(fc.nat(10), { nil: null }),
              wait: fc.constantFrom(POLL_INTERVAL, HEARTBEAT_INTERVAL, 45_000, 5 * FRESH_WINDOW),
            }),
            { minLength: 2, maxLength: 8 },
          ),
          async (steps) => {
            for (const step of steps) {
              for (let index = 0; index < step.arrive; index += 1) ready.push(`run-${++sequence}`);
              const finish = [...running.values()][step.finish ?? -1];
              finish?.();
              await vi.advanceTimersByTimeAsync(step.wait);
              await settle();

              const owned = [...running.keys()].sort();
              const [row] = db.tables.worker_heartbeats!;
              expect([...(row!.active_job_ids as string[])].sort()).toEqual(owned);

              const attempts = [...owned, "abandoned"].map((id) => claimed(id, HOUR, Date.now()));
              db.tables.agent_jobs = attempts.map((attempt) => attempt.job);
              db.tables.agent_runs = attempts.map((attempt) => attempt.run);
              db.retired.length = 0;
              await sweepStalledRuns(db as never, STALL_TIMEOUT);
              expect(db.retired).toEqual(["abandoned"]);
            }
            ready = [];
            while (running.size > 0) {
              for (const finish of [...running.values()]) finish();
              await settle();
            }
          },
        ),
        { numRuns: 40 },
      );
    });

    it("a worker still unwinding an old attempt does not hold off recovery of the attempt that replaced it", async () => {
      ready.push("retaken");
      await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL);
      await settle();
      expect([...running.keys()]).toEqual(["retaken"]);

      // Another worker claimed attempt 2 and crashed an hour ago.
      const replacement = claimed("retaken", HOUR, Date.now());
      db.tables.agent_jobs = [{ ...replacement.job, attempt_count: 2 }];
      db.tables.agent_runs = [{ ...replacement.run, attempt_count: 2 }];
      db.retired.length = 0;
      await sweepStalledRuns(db as never, STALL_TIMEOUT);
      expect(db.retired).toEqual(["retaken"]);

      // The attempt this worker still holds stays protected.
      db.tables.agent_jobs = [replacement.job];
      db.tables.agent_runs = [replacement.run];
      db.retired.length = 0;
      await sweepStalledRuns(db as never, STALL_TIMEOUT);
      expect(db.retired).toEqual([]);

      running.get("retaken")?.();
      await settle();
    });
  });
});

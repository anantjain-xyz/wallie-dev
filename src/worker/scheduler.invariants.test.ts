import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Tables } from "@/lib/supabase/database.types";
import type { ActiveAttempt } from "@/lib/worker/heartbeat-attempts";

import type { WorkerConfig } from "./config";
import type { ClaimNextResult } from "./loop";

const mocked = vi.hoisted(() => ({
  claimNextJob: vi.fn(),
  runClaimedJob: vi.fn(),
  sendHeartbeat: vi.fn(),
}));

vi.mock("./loop", () => ({
  claimNextJob: mocked.claimNextJob,
  runClaimedJob: mocked.runClaimedJob,
}));

vi.mock("./heartbeat", () => ({ sendHeartbeat: mocked.sendHeartbeat }));

import { createScheduler } from "./scheduler";

type Job = Tables<"agent_jobs">;
type ReadyJob = { id: string; attempt: number; benchmark: boolean };
type Pending = { label: string; finish: () => void };

const config: WorkerConfig = {
  jobTimeoutMs: 1_800_000,
  defaultConcurrencyLimit: 2,
  defaultStallTimeoutMs: 900_000,
  heartbeatIntervalMs: 10_000,
  maxConcurrentJobs: 3,
  pollIntervalMs: 2_000,
  reconcileIntervalMs: 60_000,
  sandboxReapIntervalMs: 60_000,
  stallSweepIntervalMs: 30_000,
  workerId: "worker-test",
};

/** Lets every queued microtask run; nothing in these tests waits on a clock. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The real scheduler over a queue, attempts, polls and heartbeats that only the test advances. */
function harness(maxConcurrentJobs: number, options: { holdHeartbeats: boolean }) {
  const ready: ReadyJob[] = [];
  const running: (Pending & { jobId: string })[] = [];
  const heartbeats: Pending[] = [];
  const reported: string[][] = [];
  let peak = 0;
  let shuttingDown = false;
  let wake: (() => void)[] = [];
  let hold = false;

  mocked.claimNextJob.mockImplementation(
    async (
      _admin: unknown,
      _config: unknown,
      claim: { acceptBenchmarkTrials: boolean },
    ): Promise<ClaimNextResult> => {
      const index = [
        ready.findIndex((job) => !job.benchmark),
        claim.acceptBenchmarkTrials ? ready.findIndex((job) => job.benchmark) : -1,
      ].find((candidate) => candidate >= 0);
      if (index === undefined) return { outcome: "idle" };
      const [next] = ready.splice(index, 1);
      return {
        outcome: "claimed",
        job: { id: next!.id, attempt_count: next!.attempt, workspace_id: "ws-1" } as Job,
      };
    },
  );
  mocked.runClaimedJob.mockImplementation(
    (_admin: unknown, job: Job) =>
      new Promise<void>((resolve) => {
        const attempt = {
          jobId: job.id,
          label: `${job.id}:${job.attempt_count}`,
          finish: () => {
            running.splice(running.indexOf(attempt), 1);
            resolve();
          },
        };
        running.push(attempt);
        peak = Math.max(peak, running.length);
      }),
  );
  mocked.sendHeartbeat.mockImplementation(
    (_admin: unknown, _workerId: string, attempts: ActiveAttempt[]) => {
      reported.push(attempts.map(({ jobId, attemptCount }) => `${jobId}:${attemptCount}`).sort());
      if (!hold) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const heartbeat = {
          label: "heartbeat",
          finish: () => {
            heartbeats.splice(heartbeats.indexOf(heartbeat), 1);
            resolve();
          },
        };
        heartbeats.push(heartbeat);
      });
    },
  );

  const scheduler = createScheduler(
    {} as never,
    { ...config, maxConcurrentJobs },
    {
      isShuttingDown: () => shuttingDown,
      delay: () => new Promise<void>((resolve) => wake.push(resolve)),
    },
  );
  const stopped = scheduler.run();

  return {
    ready,
    running,
    heartbeats,
    reported,
    scheduler,
    peak: () => peak,
    async poll() {
      const sleepers = wake;
      wake = [];
      for (const resume of sleepers) resume();
      await settle();
    },
    async stop() {
      shuttingDown = true;
      const sleepers = wake;
      wake = [];
      for (const resume of sleepers) resume();
      await settle();
      await stopped;
      hold = options.holdHeartbeats;
    },
  };
}

const step = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("arrive"), benchmark: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("finish"), pick: fc.nat(20) }) },
);

describe("scheduler invariants", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  // Fix: 09a9ca11 (#192)
  it("after every poll no production job waits while a slot is free and no benchmark waits beside a second free slot", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 5 }),
        fc.array(step, { minLength: 1, maxLength: 25 }),
        async (capacity, steps) => {
          const worker = harness(capacity, { holdHeartbeats: false });
          await settle();
          let sequence = 0;
          for (const next of steps) {
            if ("benchmark" in next) {
              worker.ready.push({
                id: `job-${++sequence}`,
                attempt: 1,
                benchmark: next.benchmark,
              });
            } else if (worker.running.length > 0) {
              worker.running[next.pick % worker.running.length]!.finish();
            }
            await worker.poll();

            const free = capacity - worker.running.length;
            const waiting = {
              production: worker.ready.filter((job) => !job.benchmark).length,
              benchmark: worker.ready.filter((job) => job.benchmark).length,
            };
            expect(free).toBeGreaterThanOrEqual(0);
            if (free > 0) expect(waiting.production, `${free} slots are free`).toBe(0);
            if (free > (capacity === 1 ? 0 : 1)) {
              expect(waiting.benchmark, `${free} slots are free`).toBe(0);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // Fix: 472e8e15 (#536)
  it("counts and advertises every attempt still running, even when a newer attempt of the same job overlaps it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 4 }),
        fc.array(
          fc.oneof(
            { weight: 3, arbitrary: fc.record({ claim: fc.constantFrom("a", "b", "c") }) },
            { weight: 2, arbitrary: fc.record({ finish: fc.nat(20) }) },
          ),
          { minLength: 4, maxLength: 25 },
        ),
        async (capacity, steps) => {
          const worker = harness(capacity, { holdHeartbeats: false });
          await settle();
          const attempts = new Map<string, number>();
          const expectTracked = () => {
            const advertised = [...new Set(worker.running.map((attempt) => attempt.jobId))].sort();
            expect([...worker.scheduler.getActiveJobIds()].sort()).toEqual(advertised);
            if (worker.reported.length > 0) {
              const held = worker.running.map((attempt) => attempt.label).sort();
              expect(worker.reported.at(-1)).toEqual(held);
            }
          };
          for (const next of steps) {
            if ("claim" in next) {
              const attempt = (attempts.get(next.claim) ?? 0) + 1;
              attempts.set(next.claim, attempt);
              worker.ready.push({ id: next.claim, attempt, benchmark: false });
            } else if (worker.running.length > 0) {
              worker.running[next.finish % worker.running.length]!.finish();
            }
            await worker.poll();
            expectTracked();
            expect(worker.peak()).toBeLessThanOrEqual(capacity);
          }

          await worker.stop();
          let drained = false;
          void worker.scheduler.waitForIdle().then(() => {
            drained = true;
          });
          await settle();
          while (worker.running.length > 0) {
            expect(drained, "drained with attempts still running").toBe(false);
            worker.running[0]!.finish();
            await settle();
            expectTracked();
          }
          expect(drained).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  // Fix: 075d4cad (#477)
  it("once the claim loop has stopped, waitForIdle resolves exactly when no claimed job and no heartbeat write is pending", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 4 }),
        fc.nat(8),
        fc.array(fc.nat(20), { minLength: 8, maxLength: 8 }),
        async (jobs, askAfter, picks) => {
          const worker = harness(5, { holdHeartbeats: true });
          await settle();
          for (let index = 0; index < jobs; index += 1) {
            worker.ready.push({ id: `job-${index}`, attempt: 1, benchmark: false });
          }
          await worker.poll();
          await worker.stop();
          expect(worker.running).toHaveLength(jobs);

          let idle: boolean | null = null;
          const ask = () => {
            idle = false;
            void worker.scheduler.waitForIdle().then(() => {
              idle = true;
            });
          };
          // Every job finishes, then its own heartbeat write does: two steps per job.
          for (let index = 0; index <= jobs * 2; index += 1) {
            if (idle === null && index >= Math.min(askAfter, jobs * 2)) ask();
            await settle();
            const pending: Pending[] = [...worker.running, ...worker.heartbeats];
            if (idle !== null) {
              expect(idle, `pending: ${pending.map((item) => item.label).join(", ")}`).toBe(
                pending.length === 0,
              );
            }
            if (pending.length > 0) pending[picks[index]! % pending.length]!.finish();
          }
          expect(idle).toBe(true);
        },
      ),
      { numRuns: 150 },
    );
  });
});

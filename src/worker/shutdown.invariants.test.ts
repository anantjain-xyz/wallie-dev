import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loop = vi.hoisted(() => ({ claimNextJob: vi.fn(), runClaimedJob: vi.fn() }));
vi.mock("./loop", () => loop);

import type { WorkerConfig } from "./config";
import { deregisterWorker, sendHeartbeat } from "./heartbeat";
import { createWorkerLifecycle } from "./lifecycle";
import { createScheduler } from "./scheduler";
import { createTimerTaskTracker, finishWorkerShutdown } from "./shutdown";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Node reports an unhandled rejection once the current turn's microtasks are done. */
const nodeTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const taskArb = fc.record({
  durationMs: fc.integer({ min: 0, max: 500 }),
  ends: fc.constantFrom("resolves", "rejects", "throws"),
  reason: fc.oneof(
    fc.string().map((message) => new Error(message)),
    fc.string(),
    fc.integer(),
    fc.constantFrom(undefined, null),
  ),
});
type GeneratedTask = typeof taskArb extends fc.Arbitrary<infer T> ? T : never;

function start(task: GeneratedTask): Promise<void> {
  if (task.ends === "throws") throw task.reason;
  return wait(task.durationMs).then(() => {
    if (task.ends === "rejects") throw task.reason;
  });
}

describe("timer task tracker", () => {
  // Fix: 575740cd (#168)
  it("reports every failed timer task once, lets no rejection escape, and keeps running later ticks", async () => {
    const escaped: unknown[] = [];
    const onEscape = (reason: unknown) => escaped.push(reason);
    process.on("unhandledRejection", onEscape);
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.array(taskArb, { minLength: 1, maxLength: 8 }),
          fc.integer({ min: 1, max: 300 }),
          async (tasks, intervalMs) => {
            const reported: Array<[string, unknown]> = [];
            const started: string[] = [];
            const tracker = createTimerTaskTracker((label, error) => reported.push([label, error]));
            const timer = setInterval(() => {
              const tick = started.length;
              if (tick >= tasks.length) return;
              tracker.run(`tick ${tick}`, () => {
                started.push(`tick ${tick}`);
                return start(tasks[tick]!);
              });
            }, intervalMs);
            await vi.advanceTimersByTimeAsync(intervalMs * tasks.length + 500);
            clearInterval(timer);
            await nodeTurn();

            const failing = tasks.flatMap((task, tick) =>
              task.ends === "resolves" ? [] : [[`tick ${tick}`, task.reason]],
            );
            expect(escaped.splice(0), "unhandled rejections").toEqual([]);
            expect(started).toEqual(tasks.map((_, tick) => `tick ${tick}`));
            expect(
              reported.sort(([a], [b]) => a.localeCompare(b)),
              "reported failures",
            ).toEqual(failing);
          },
        ),
        {
          numRuns: 60,
          includeErrorInReport: true,
          examples: [[[{ durationMs: 5, ends: "rejects", reason: "down" }], 10]],
        },
      );
    } finally {
      process.off("unhandledRejection", onEscape);
    }
  });
});

const config: WorkerConfig = {
  jobTimeoutMs: 1_800_000,
  defaultConcurrencyLimit: 2,
  defaultStallTimeoutMs: 900_000,
  heartbeatIntervalMs: 10_000,
  maxConcurrentJobs: 10,
  pollIntervalMs: 2_000,
  reconcileIntervalMs: 60_000,
  sandboxReapIntervalMs: 60_000,
  stallSweepIntervalMs: 30_000,
  workerId: "worker-1",
};

/** A worker_heartbeats table whose updates land `latencyMs` after they are sent. */
function heartbeatTable(log: string[], latencies: number[]) {
  let writes = 0;
  const admin = {
    from: () => ({
      update: () => ({
        eq: async () => {
          await wait(latencies[writes++ % latencies.length]!);
          log.push("heartbeat written");
          return { error: null };
        },
      }),
      delete: () => ({
        eq: async () => {
          log.push("deregistered");
          return { error: null };
        },
      }),
    }),
  };
  return admin as never;
}

describe("graceful shutdown", () => {
  // Fix: 67a6e579 (#346)
  it("deregisters the worker only after every job in flight at the stop signal has settled", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({ durationMs: fc.integer({ min: 1, max: 60_000 }), fails: fc.boolean() }),
          {
            maxLength: 6,
          },
        ),
        fc.integer({ min: 0, max: 40 }),
        fc.oneof(fc.integer({ min: 0, max: 200 }), fc.integer({ min: 0, max: 30_000 })),
        fc.array(fc.integer({ min: 0, max: 50 }), { minLength: 1, maxLength: 4 }),
        async (jobs, claimMs, stopAfterMs, latencies) => {
          const log: string[] = [];
          const running = new Set<string>();
          const queue = jobs.map((job, index) => ({ ...job, id: `job-${index}` }));
          loop.claimNextJob.mockImplementation(async () => {
            await wait(claimMs);
            const next = queue.shift();
            return next
              ? { outcome: "claimed", job: { ...next, attempt_count: 1 } }
              : { outcome: "idle" };
          });
          loop.runClaimedJob.mockImplementation(
            async (_admin: unknown, job: (typeof queue)[number]) => {
              running.add(job.id);
              await wait(job.durationMs);
              running.delete(job.id);
              log.push(`${job.id} settled`);
              if (job.fails) throw new Error("job failed");
            },
          );
          const admin = heartbeatTable(log, latencies);
          let stopping = false;
          const scheduler = createScheduler(admin, config, { isShuttingDown: () => stopping });
          const claiming = scheduler.run();
          await vi.advanceTimersByTimeAsync(stopAfterMs);
          stopping = true;
          let abandoned: string[] | undefined;
          const shutdown = claiming.then(() =>
            finishWorkerShutdown({
              deregister: async () => {
                abandoned = [...running];
                await deregisterWorker(admin, config.workerId);
              },
              scheduler,
              stopTimers: () => {},
              timerTasks: createTimerTaskTracker(),
            }),
          );
          await vi.advanceTimersByTimeAsync(70_000);
          await shutdown;
          expect(abandoned, "jobs still running at deregistration").toEqual([]);
          expect(log.filter((entry) => entry.endsWith("settled"))).toHaveLength(
            jobs.length - queue.length,
          );
        },
      ),
      {
        numRuns: 60,
        includeErrorInReport: true,
        examples: [[[{ durationMs: 60_000, fails: false }], 5, 0, [0]]],
      },
    );
  });

  // Fix: 67a6e579 (#346)
  it("deregisters the worker only after every timer task started before the timers stop has settled", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(taskArb, { maxLength: 5 }),
        fc.array(fc.integer({ min: 0, max: 400 }), { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 0, max: 400 }),
        fc.integer({ min: 0, max: 400 }),
        async (tasks, latencies, stopAfterMs, jobsDrainMs) => {
          const log: string[] = [];
          const admin = heartbeatTable(log, latencies);
          const timerTasks = createTimerTaskTracker(() => {});
          const unsettled = new Set<string>();
          const tracked = (label: string, task: () => Promise<void>) =>
            timerTasks.run(label, async () => {
              unsettled.add(label);
              try {
                await task();
              } finally {
                unsettled.delete(label);
              }
            });
          let beats = 0;
          const heartbeat = () =>
            tracked(`heartbeat ${beats++}`, () => sendHeartbeat(admin, config.workerId, []));
          const timer = setInterval(heartbeat, 50);
          tasks.forEach((task, index) => tracked(`task ${index}`, () => start(task)));
          heartbeat();
          await vi.advanceTimersByTimeAsync(stopAfterMs);

          let outlived: string[] | undefined;
          const shutdown = finishWorkerShutdown({
            deregister: async () => {
              outlived = [...unsettled];
              await deregisterWorker(admin, config.workerId);
            },
            scheduler: { waitForIdle: () => wait(jobsDrainMs) },
            stopTimers: () => clearInterval(timer),
            timerTasks,
          });
          await vi.advanceTimersByTimeAsync(2_000);
          await shutdown;
          expect(outlived, "timer tasks still running at deregistration").toEqual([]);
          expect(log.at(-1)).toBe("deregistered");
        },
      ),
      { numRuns: 100, includeErrorInReport: true, examples: [[[], [400], 0, 0]] },
    );
  });

  // Fix: 67a6e579 (#346)
  it("deregisters a drained worker only after every maintenance task started before the drain has settled", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(taskArb, { minLength: 1, maxLength: 5 }),
        fc.integer({ min: 0, max: 400 }),
        fc.option(fc.integer({ min: 0, max: 800 }), { nil: null }),
        fc.integer({ min: 0, max: 400 }),
        async (tasks, drainAfterMs, stopAfterDrainMs, jobsDrainMs) => {
          const maintenance = createTimerTaskTracker(() => {});
          const unsettled = new Set<number>();
          const lifecycle = createWorkerLifecycle({
            stopClaiming: () => {},
            stopMaintenance: () => {},
            stopAuxiliaryWork: async () => {},
            waitForJobs: () => wait(jobsDrainMs),
            waitForMaintenance: () => maintenance.waitForIdle(),
          });
          tasks.forEach((task, index) =>
            maintenance.run(`task ${index}`, async () => {
              unsettled.add(index);
              try {
                await start(task);
              } finally {
                unsettled.delete(index);
              }
            }),
          );
          let outlived: number[] | undefined;
          const shutdown = lifecycle.waitForStop().then(() =>
            finishWorkerShutdown({
              deregister: async () => {
                outlived = [...unsettled];
              },
              scheduler: { waitForIdle: async () => {} },
              stopTimers: () => {},
              timerTasks: createTimerTaskTracker(),
            }),
          );
          await vi.advanceTimersByTimeAsync(drainAfterMs);
          // Some stops follow an earlier drain request; the others start the drain themselves.
          if (stopAfterDrainMs !== null) {
            lifecycle.requestDrain();
            await vi.advanceTimersByTimeAsync(stopAfterDrainMs);
          }
          lifecycle.requestStop();
          await vi.advanceTimersByTimeAsync(2_000);
          await shutdown;
          expect(outlived, "maintenance tasks still running at deregistration").toEqual([]);
        },
      ),
      {
        numRuns: 100,
        includeErrorInReport: true,
        examples: [[[{ durationMs: 500, ends: "resolves", reason: "" }], 1, null, 0]],
      },
    );
  });
});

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

const config: WorkerConfig = {
  jobTimeoutMs: 1_800_000,
  defaultConcurrencyLimit: 2,
  defaultStallTimeoutMs: 900_000,
  heartbeatIntervalMs: 10_000,
  maxConcurrentJobs: 1,
  pollIntervalMs: 2_000,
  reconcileIntervalMs: 60_000,
  sandboxReapIntervalMs: 60_000,
  stallSweepIntervalMs: 30_000,
  workerId: "worker-test",
};

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe("jobs a worker reports as its own", () => {
  // Fix: 575740cd (#168)
  it("are exactly the jobs still being processed, whichever first heartbeat or job fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.record({ heartbeatFails: fc.boolean(), jobFails: fc.boolean() }), {
          minLength: 1,
          maxLength: 6,
        }),
        fc.integer({ min: 1, max: 4 }),
        fc.array(fc.nat(20), { minLength: 6, maxLength: 6 }),
        async (jobs, capacity, picks) => {
          const ready = jobs.map((job, index) => ({ ...job, id: `job-${index}` }));
          const running: { id: string; finish: () => void }[] = [];
          const announced = new Set<string>();
          let shuttingDown = false;
          let wake: (() => void)[] = [];

          mocked.claimNextJob.mockImplementation(async (): Promise<ClaimNextResult> => {
            const next = ready.shift();
            if (!next) return { outcome: "idle" };
            const job = { id: next.id, attempt_count: 1 } as Tables<"agent_jobs">;
            return { outcome: "claimed", job };
          });
          mocked.runClaimedJob.mockImplementation(
            (_admin: unknown, { id }: { id: string }) =>
              new Promise<void>((resolve, reject) => {
                const attempt = {
                  id,
                  finish: () => {
                    running.splice(running.indexOf(attempt), 1);
                    if (jobs[Number(id.slice(4))]!.jobFails) reject(new Error("Job failed."));
                    else resolve();
                  },
                };
                running.push(attempt);
              }),
          );
          // Only the first heartbeat that names a job can fail; later ones are recorded.
          mocked.sendHeartbeat.mockImplementation(
            async (_admin: unknown, _worker: string, attempts: ActiveAttempt[]) => {
              const ids = attempts.map(({ jobId }) => jobId);
              const added = ids.filter((id) => !announced.has(id));
              for (const id of added) announced.add(id);
              if (added.some((id) => jobs[Number(id.slice(4))]!.heartbeatFails))
                throw new Error("The heartbeat could not be written.");
            },
          );

          const scheduler = createScheduler(
            {} as never,
            { ...config, maxConcurrentJobs: capacity },
            {
              isShuttingDown: () => shuttingDown,
              delay: () => new Promise<void>((resolve) => wake.push(resolve)),
            },
          );
          const stopped = scheduler.run().catch(() => undefined);
          const poll = async () => {
            const sleepers = wake;
            wake = [];
            for (const resume of sleepers) resume();
            await settle();
          };
          await settle();
          expect(running.length).toBeGreaterThan(0);
          for (const pick of picks) {
            expect([...scheduler.getActiveJobIds()].sort()).toEqual(
              running.map(({ id }) => id).sort(),
            );
            if (running.length > 0) running[pick % running.length]!.finish();
            await poll();
          }
          while (running.length > 0) running[0]!.finish();
          shuttingDown = true;
          await poll();
          await stopped;
          await scheduler.waitForIdle();
          expect(scheduler.getActiveJobIds()).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  });
});

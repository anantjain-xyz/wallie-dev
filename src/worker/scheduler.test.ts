import { afterEach, describe, expect, it, vi } from "vitest";

import { testWorkerConfig } from "./config.fixtures";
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

vi.mock("./heartbeat", () => ({
  sendHeartbeat: mocked.sendHeartbeat,
}));

import { createScheduler } from "./scheduler";

const config = { ...testWorkerConfig, maxConcurrentJobs: 3 };

const admin = {} as never;

function job(id: string, attemptCount = 1): ClaimNextResult {
  return {
    job: { id, attempt_count: attemptCount, workspace_id: "ws-1" } as never,
    outcome: "claimed",
  };
}

describe("createScheduler", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("does not claim when already shutting down", async () => {
    const scheduler = createScheduler(admin, config, { isShuttingDown: () => true });

    await scheduler.run();

    expect(mocked.claimNextJob).not.toHaveBeenCalled();
  });

  it("never exceeds maxConcurrentJobs and reports the full in-flight set", async () => {
    let claimCount = 0;
    mocked.claimNextJob.mockImplementation(async () => job(`job-${++claimCount}`));
    // Jobs stay in flight so capacity fills up.
    mocked.runClaimedJob.mockReturnValue(new Promise<void>(() => {}));
    mocked.sendHeartbeat.mockResolvedValue(undefined);

    const scheduler = createScheduler(admin, config, {
      // Stop once the cap's worth of jobs have been claimed.
      isShuttingDown: () => claimCount >= config.maxConcurrentJobs,
      delay: async () => {},
    });

    await scheduler.run();

    // Filled exactly to the cap — no 4th claim while 3 are in flight.
    expect(mocked.claimNextJob).toHaveBeenCalledTimes(3);
    expect(scheduler.getActiveJobIds()).toEqual(["job-1", "job-2", "job-3"]);
    expect(mocked.sendHeartbeat).toHaveBeenLastCalledWith(admin, "worker-test", [
      { jobId: "job-1", attemptCount: 1 },
      { jobId: "job-2", attemptCount: 1 },
      { jobId: "job-3", attemptCount: 1 },
    ]);
  });

  it("can claim production arriving while the benchmark lane is full", async () => {
    const benchmark = Promise.withResolvers<void>();
    const production = Promise.withResolvers<void>();
    const limitedConfig = { ...config, maxConcurrentJobs: 2 };
    let productionReady = false;
    let productionClaimed = false;
    mocked.claimNextJob.mockImplementation(
      async (_admin, _config, options: { acceptBenchmarkTrials: boolean }) => {
        if (options.acceptBenchmarkTrials) return job("benchmark");
        if (!productionReady) return { outcome: "idle" };
        productionClaimed = true;
        return job("production");
      },
    );
    mocked.runClaimedJob.mockImplementation((_admin, claimed: { id: string }) =>
      claimed.id === "benchmark" ? benchmark.promise : production.promise,
    );
    mocked.sendHeartbeat.mockResolvedValue(undefined);
    const scheduler = createScheduler(admin, limitedConfig, {
      isShuttingDown: () => productionClaimed || mocked.claimNextJob.mock.calls.length > 3,
      delay: async () => {
        productionReady = true;
      },
    });

    await scheduler.run();

    expect(scheduler.getActiveJobIds()).toEqual(["benchmark", "production"]);
    expect(mocked.claimNextJob.mock.calls.map((call) => call[2])).toEqual([
      { acceptBenchmarkTrials: true },
      { acceptBenchmarkTrials: false },
      { acceptBenchmarkTrials: false },
    ]);
    benchmark.resolve();
    production.resolve();
    await scheduler.waitForIdle();
  });

  it("waits on the poll interval when there is no work", async () => {
    mocked.claimNextJob.mockResolvedValue({ outcome: "idle" });
    let shuttingDown = false;
    const delay = vi.fn(async () => {
      shuttingDown = true;
    });

    const scheduler = createScheduler(admin, config, {
      isShuttingDown: () => shuttingDown,
      delay,
    });

    await scheduler.run();

    expect(mocked.runClaimedJob).not.toHaveBeenCalled();
    expect(delay).toHaveBeenCalledWith(config.pollIntervalMs);
  });

  it("isolates a failing job and keeps claiming its siblings", async () => {
    const claims: ClaimNextResult[] = [job("job-1"), job("job-2"), { outcome: "idle" }];
    mocked.claimNextJob.mockImplementation(async () => claims.shift() ?? { outcome: "idle" });
    mocked.runClaimedJob.mockImplementation((_admin: never, j: { id: string }) =>
      j.id === "job-1" ? Promise.reject(new Error("boom")) : Promise.resolve(),
    );
    mocked.sendHeartbeat.mockResolvedValue(undefined);

    let shuttingDown = false;
    const scheduler = createScheduler(admin, config, {
      isShuttingDown: () => shuttingDown,
      // Shut down after the first wait phase so the loop is bounded.
      delay: async () => {
        shuttingDown = true;
      },
    });

    await expect(scheduler.run()).resolves.toBeUndefined();

    const ranIds = mocked.runClaimedJob.mock.calls.map((call) => call[1].id);
    expect(ranIds).toContain("job-1");
    expect(ranIds).toContain("job-2");
  });

  it("backs off when the claim RPC reports an error", async () => {
    mocked.claimNextJob.mockResolvedValue({ outcome: "error" });
    let shuttingDown = false;
    const delay = vi.fn(async () => {
      shuttingDown = true;
    });

    const scheduler = createScheduler(admin, config, {
      isShuttingDown: () => shuttingDown,
      delay,
    });

    await scheduler.run();

    expect(delay).toHaveBeenCalledWith(config.pollIntervalMs * 2);
    expect(mocked.runClaimedJob).not.toHaveBeenCalled();
  });

  it("drains a job returned by an outstanding claim after intake closes", async () => {
    const pendingClaim = Promise.withResolvers<ClaimNextResult>();
    const activeJob = Promise.withResolvers<void>();
    mocked.claimNextJob.mockReturnValue(pendingClaim.promise);
    mocked.runClaimedJob.mockReturnValue(activeJob.promise);
    mocked.sendHeartbeat.mockResolvedValue(undefined);
    let draining = false;
    const scheduler = createScheduler(admin, config, { isShuttingDown: () => draining });
    const running = scheduler.run();

    draining = true;
    expect(scheduler.getActiveJobIds()).toEqual([]);
    pendingClaim.resolve(job("late-claim"));
    await running;

    expect(mocked.claimNextJob).toHaveBeenCalledOnce();
    expect(mocked.runClaimedJob).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({ id: "late-claim" }),
      { timeoutMs: config.jobTimeoutMs },
    );
    expect(scheduler.getActiveJobIds()).toEqual(["late-claim"]);
    let idle = false;
    const waiting = scheduler.waitForIdle().then(() => {
      idle = true;
    });
    await Promise.resolve();
    expect(idle).toBe(false);
    activeJob.resolve();
    await waiting;
    expect(idle).toBe(true);
  });

  it("logs the message of an unexpected failure that is a plain object", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let draining = false;
    mocked.claimNextJob.mockImplementation(async () => {
      draining = true;
      return job("job-1");
    });
    mocked.runClaimedJob.mockRejectedValue({ code: "57014", message: "statement timeout" });
    mocked.sendHeartbeat.mockResolvedValue(undefined);
    try {
      const scheduler = createScheduler(admin, config, { isShuttingDown: () => draining });
      await scheduler.run();
      await scheduler.waitForIdle();
      expect(consoleError).toHaveBeenCalledExactlyOnceWith("[worker] unexpected job failure", {
        error: "statement timeout",
        jobId: "job-1",
      });
    } finally {
      consoleError.mockRestore();
    }
  });
});

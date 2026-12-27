import { afterEach, describe, expect, it, vi } from "vitest";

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

vi.mock("./heartbeat", () => ({
  sendHeartbeat: mocked.sendHeartbeat,
}));

import { createScheduler } from "./scheduler";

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

const admin = {} as never;

function job(id: string, attemptCount = 1): ClaimNextResult {
  return {
    job: { id, attempt_count: attemptCount, workspace_id: "ws-1" } as never,
    outcome: "claimed",
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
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

  it("resolves waitForIdle immediately when no jobs are active", async () => {
    const scheduler = createScheduler(admin, config, { isShuttingDown: () => true });

    await expect(scheduler.waitForIdle()).resolves.toBeUndefined();
  });

  it("waits for every active job to settle before becoming idle", async () => {
    const first = deferred();
    const second = deferred();
    let claimCount = 0;
    mocked.claimNextJob.mockImplementation(async () => job(`job-${++claimCount}`));
    mocked.runClaimedJob.mockImplementation((_admin: never, claimed: { id: string }) =>
      claimed.id === "job-1" ? first.promise : second.promise,
    );
    mocked.sendHeartbeat.mockResolvedValue(undefined);

    const scheduler = createScheduler(admin, config, {
      isShuttingDown: () => claimCount >= 2,
      delay: async () => {},
    });

    await scheduler.run();
    expect(scheduler.getActiveJobIds()).toEqual(["job-1", "job-2"]);

    let drained = false;
    const draining = scheduler.waitForIdle().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);

    first.resolve();
    await first.promise;
    await Promise.resolve();
    expect(drained).toBe(false);
    expect(scheduler.getActiveJobIds()).toEqual(["job-2"]);

    second.resolve();
    await draining;
    expect(drained).toBe(true);
    expect(scheduler.getActiveJobIds()).toEqual([]);
    expect(mocked.sendHeartbeat).toHaveBeenLastCalledWith(admin, "worker-test", []);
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

  it("counts overlapping attempts separately and keeps the replacement tracked after old completion", async () => {
    const oldAttempt = deferred();
    const replacement = deferred();
    let claimCount = 0;
    let shuttingDown = false;
    mocked.claimNextJob.mockImplementation(async () => job("retried-job", ++claimCount));
    mocked.runClaimedJob.mockImplementation((_admin: never, claimed: { attempt_count: number }) =>
      claimed.attempt_count === 1 ? oldAttempt.promise : replacement.promise,
    );
    mocked.sendHeartbeat.mockResolvedValue(undefined);

    const scheduler = createScheduler(
      admin,
      { ...config, maxConcurrentJobs: 2 },
      {
        // Bound a broken implementation that counts one job instead of two
        // local attempts, so it fails without hanging the test.
        isShuttingDown: () => shuttingDown || claimCount >= 3,
        delay: async () => {
          shuttingDown = true;
        },
      },
    );
    await scheduler.run();

    expect(mocked.claimNextJob).toHaveBeenCalledTimes(2);
    expect(scheduler.getActiveJobIds()).toEqual(["retried-job"]);
    expect(mocked.sendHeartbeat).toHaveBeenLastCalledWith(admin, "worker-test", [
      { jobId: "retried-job", attemptCount: 1 },
      { jobId: "retried-job", attemptCount: 2 },
    ]);

    let drained = false;
    const draining = scheduler.waitForIdle().then(() => {
      drained = true;
    });
    oldAttempt.resolve();
    await oldAttempt.promise;
    await Promise.resolve();
    expect(drained).toBe(false);
    expect(scheduler.getActiveJobIds()).toEqual(["retried-job"]);
    expect(mocked.sendHeartbeat).toHaveBeenLastCalledWith(admin, "worker-test", [
      { jobId: "retried-job", attemptCount: 2 },
    ]);

    replacement.resolve();
    await draining;
    expect(drained).toBe(true);
    expect(scheduler.getActiveJobIds()).toEqual([]);
    expect(mocked.sendHeartbeat).toHaveBeenLastCalledWith(admin, "worker-test", []);
  });

  it("can claim production arriving while the benchmark lane is full", async () => {
    const benchmark = deferred();
    const production = deferred();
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

  it("allows the shared priority queue to fill a single-slot worker", async () => {
    const limitedConfig = { ...config, maxConcurrentJobs: 1 };
    let shuttingDown = false;
    mocked.claimNextJob.mockResolvedValue({ outcome: "idle" });
    const scheduler = createScheduler(admin, limitedConfig, {
      isShuttingDown: () => shuttingDown,
      delay: async () => {
        shuttingDown = true;
      },
    });

    await scheduler.run();

    expect(mocked.claimNextJob).toHaveBeenCalledExactlyOnceWith(admin, limitedConfig, {
      acceptBenchmarkTrials: true,
    });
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
    let finishClaim!: (result: ClaimNextResult) => void;
    const pendingClaim = new Promise<ClaimNextResult>((resolve) => {
      finishClaim = resolve;
    });
    const activeJob = deferred();
    mocked.claimNextJob.mockReturnValue(pendingClaim);
    mocked.runClaimedJob.mockReturnValue(activeJob.promise);
    mocked.sendHeartbeat.mockResolvedValue(undefined);
    let draining = false;
    const scheduler = createScheduler(admin, config, { isShuttingDown: () => draining });
    const running = scheduler.run();

    draining = true;
    expect(scheduler.getActiveJobIds()).toEqual([]);
    finishClaim(job("late-claim"));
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

  it("waits for a completion heartbeat after the active job list is empty", async () => {
    const completionHeartbeat = deferred();
    let draining = false;
    mocked.claimNextJob.mockImplementation(async () => {
      draining = true;
      return job("job-1");
    });
    mocked.runClaimedJob.mockResolvedValue(undefined);
    mocked.sendHeartbeat.mockImplementation((_admin, _workerId, activeAttempts: unknown[]) =>
      activeAttempts.length === 0 ? completionHeartbeat.promise : Promise.resolve(),
    );
    const scheduler = createScheduler(admin, config, { isShuttingDown: () => draining });
    await scheduler.run();
    expect(scheduler.getActiveJobIds()).toEqual([]);

    let idle = false;
    const waiting = scheduler.waitForIdle().then(() => {
      idle = true;
    });
    await Promise.resolve();
    expect(idle).toBe(false);
    completionHeartbeat.resolve();
    await waiting;
    expect(idle).toBe(true);
  });
});

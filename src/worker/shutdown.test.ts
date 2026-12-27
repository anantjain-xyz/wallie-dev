import { describe, expect, it, vi } from "vitest";

import { createWorkerLifecycle } from "./lifecycle";
import { createTimerTaskTracker, finishWorkerShutdown } from "./shutdown";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("finishWorkerShutdown", () => {
  it("keeps registration active until jobs and running timer tasks drain", async () => {
    const schedulerIdle = deferred();
    const timerTasksIdle = deferred();
    const order: string[] = [];
    const stopTimers = vi.fn(() => order.push("timers"));
    const deregister = vi.fn(async () => {
      order.push("deregister");
    });

    const shutdown = finishWorkerShutdown({
      deregister,
      scheduler: { waitForIdle: () => schedulerIdle.promise },
      stopTimers,
      timerTasks: { waitForIdle: () => timerTasksIdle.promise },
    });

    await Promise.resolve();
    expect(stopTimers).not.toHaveBeenCalled();
    expect(deregister).not.toHaveBeenCalled();

    schedulerIdle.resolve();
    await schedulerIdle.promise;
    await Promise.resolve();
    expect(stopTimers).toHaveBeenCalledOnce();
    expect(deregister).not.toHaveBeenCalled();

    timerTasksIdle.resolve();
    await shutdown;

    expect(order).toEqual(["timers", "deregister"]);
  });
});

describe("createTimerTaskTracker", () => {
  it("waits for callbacks already running when timers are stopped", async () => {
    const task = deferred();
    const tracker = createTimerTaskTracker();
    tracker.run("sandbox reap", () => task.promise);

    let idle = false;
    const waiting = tracker.waitForIdle().then(() => {
      idle = true;
    });
    await Promise.resolve();
    expect(idle).toBe(false);

    task.resolve();
    await waiting;
    expect(idle).toBe(true);
  });

  it("waits for a callback that a running callback starts", async () => {
    const sweep = deferred();
    const followUp = deferred();
    const tracker = createTimerTaskTracker();
    tracker.run("stall sweep", async () => {
      await sweep.promise;
      tracker.run("canonical PR retry", () => followUp.promise);
    });
    const lifecycle = createWorkerLifecycle({
      stopClaiming: () => {},
      stopMaintenance: () => {},
      stopAuxiliaryWork: async () => {},
      waitForJobs: async () => {},
      waitForMaintenance: () => tracker.waitForIdle(),
    });
    const settle = () => new Promise((done) => setTimeout(done, 0));
    lifecycle.requestDrain();
    sweep.resolve();
    await settle();
    expect(lifecycle.getPhase()).toBe("draining");

    followUp.resolve();
    await settle();
    expect(lifecycle.getPhase()).toBe("drained");
  });

  it("reports callback failures without rejecting shutdown", async () => {
    const onError = vi.fn();
    const tracker = createTimerTaskTracker(onError);
    const error = new Error("provider timeout");

    tracker.run("sandbox reap", async () => {
      throw error;
    });
    await expect(tracker.waitForIdle()).resolves.toBeUndefined();

    expect(onError).toHaveBeenCalledWith("sandbox reap", error);
  });

  it.each([
    [
      "a plain PostgREST error",
      { code: "57014", message: "canceling statement due to statement timeout" },
      "canceling statement due to statement timeout",
    ],
    [
      "a wrapped error with its cause",
      new Error("Could not expire delivery dispatches.", {
        cause: { code: "57014", message: "canceling statement due to statement timeout" },
      }),
      "Error: Could not expire delivery dispatches. <- caused by: canceling statement due to statement timeout",
    ],
    [
      "a transport error without its credential",
      new Error("request failed: Authorization: Bearer abcdefghijklmnopqrstuvwxyz"),
      expect.not.stringContaining("abcdefghijklmnopqrstuvwxyz"),
    ],
  ])("logs %s by default", async (_, error, logged) => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const tracker = createTimerTaskTracker();
      tracker.run("sandbox reap", async () => {
        throw error;
      });
      await tracker.waitForIdle();
      expect(consoleError.mock.calls).toEqual([
        ["[worker] sandbox reap failed", { error: logged }],
      ]);
    } finally {
      consoleError.mockRestore();
    }
  });
});

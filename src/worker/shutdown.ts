import { redactedLogError } from "@/lib/worker/log-error";

import type { Scheduler } from "./scheduler";

export interface FinishWorkerShutdownInput {
  deregister: () => Promise<void>;
  scheduler: Pick<Scheduler, "waitForIdle">;
  stopTimers: () => void;
  timerTasks: Pick<TimerTaskTracker, "waitForIdle">;
}

export interface TimerTaskTracker {
  run(label: string, task: () => Promise<unknown>): void;
  /** Like `run`, but skips the task while the previous one with this label is running. */
  runSingle(label: string, task: () => Promise<unknown>): void;
  waitForIdle(): Promise<void>;
}

type TimerTaskErrorHandler = (label: string, error: unknown) => void;

/** Track fire-and-forget timer callbacks so graceful shutdown can await them. */
export function createTimerTaskTracker(
  onError: TimerTaskErrorHandler = logTimerTaskError,
): TimerTaskTracker {
  const activeTasks = new Set<Promise<unknown>>();

  const runningLabels = new Set<string>();

  function run(label: string, task: () => Promise<unknown>): void {
    const trackedTask: Promise<unknown> = Promise.resolve()
      .then(task)
      .catch((error) => onError(label, error))
      .finally(() => activeTasks.delete(trackedTask));
    activeTasks.add(trackedTask);
  }

  function runSingle(label: string, task: () => Promise<unknown>): void {
    if (runningLabels.has(label)) return;
    runningLabels.add(label);
    run(label, async () => {
      try {
        await task();
      } finally {
        runningLabels.delete(label);
      }
    });
  }

  async function waitForIdle(): Promise<void> {
    // A finishing task can start another one, so one snapshot is not enough.
    while (activeTasks.size > 0) await Promise.allSettled([...activeTasks]);
  }

  return { run, runSingle, waitForIdle };
}

/**
 * Finish shutdown after work has drained. Heartbeats remain active until this
 * final step; settle interval and scheduler heartbeat writes before deregistering.
 */
export async function finishWorkerShutdown(input: FinishWorkerShutdownInput): Promise<void> {
  await input.scheduler.waitForIdle();
  input.stopTimers();
  await input.timerTasks.waitForIdle();
  await input.deregister();
}

function logTimerTaskError(label: string, error: unknown): void {
  console.error(`[worker] ${label} failed`, {
    error: redactedLogError(error),
  });
}

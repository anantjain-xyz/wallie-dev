import type { WorkflowStep } from "cloudflare:workers";

import { redactedLogError } from "@/lib/worker/log-error";

export type MaintenanceTask = readonly [name: string, run: () => unknown];

const TASK_TIMEOUT_MINUTES = 5;

function warnRetry(task: string, error: unknown) {
  console.warn("[cloudflare-maintenance] task will retry next cycle", {
    task,
    error: redactedLogError(error),
  });
}

/** Stops waiting after the limit; like a step timeout, it does not cancel the task's own work. */
async function withTaskTimeout(run: () => unknown) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => run())(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error(`Maintenance task timed out after ${TASK_TIMEOUT_MINUTES} minutes.`)),
          TASK_TIMEOUT_MINUTES * 60_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs maintenance tasks in order inside one Workflow step, because Cloudflare bills every step.
 * A task that fails or times out is logged and the next one still runs. Only a crash of the
 * runtime loses the rest of the group, until the next cycle.
 */
export async function runMaintenanceStep(
  step: Pick<WorkflowStep, "do">,
  name: string,
  tasks: readonly MaintenanceTask[],
) {
  try {
    await step.do(
      name,
      {
        // Longer than every task's own limit together, so it never cuts off a later task.
        timeout: `${tasks.length * TASK_TIMEOUT_MINUTES + 1} minutes`,
        retries: { limit: 0, delay: "1 second" },
      },
      async () => {
        for (const [task, run] of tasks) {
          try {
            await withTaskTimeout(run);
          } catch (error) {
            warnRetry(task, error);
          }
        }
      },
    );
  } catch (error) {
    warnRetry(name, error);
  }
}

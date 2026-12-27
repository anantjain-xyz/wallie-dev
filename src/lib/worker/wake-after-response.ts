import "server-only";

import { after } from "next/server";

import { wakeWorker } from "@/lib/worker/wake";

/**
 * Starts the worker wake now without making the response wait for it. Web routes
 * only: the worker daemon must not load next/*, so shared modules take this as
 * their `wake` argument and otherwise await `wakeWorker`.
 */
export async function wakeWorkerAfterResponse(): Promise<void> {
  // The work is already committed, so nothing here may fail the action.
  const wake = wakeWorker().catch(() => undefined);
  try {
    after(wake);
  } catch {
    // Without a request to keep the function alive, wait for the wake instead.
    await wake;
  }
}

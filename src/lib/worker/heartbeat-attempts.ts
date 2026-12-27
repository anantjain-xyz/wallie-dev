import type { Json, Tables } from "@/lib/supabase/database.types";

import { attemptKey } from "./recovery-events";

/** One claimed attempt a worker process is still executing. */
export interface ActiveAttempt {
  jobId: string;
  attemptCount: number;
}

/**
 * The `worker_heartbeats` fields that say which attempts a worker holds.
 * `metadata.activeAttempts` lists their attempt keys. `active_job_ids` stays
 * complete for operators and for code that predates the attempt keys.
 */
export function heartbeatOwnership(attempts: readonly ActiveAttempt[]) {
  return {
    active_job_ids: [...new Set(attempts.map(({ jobId }) => jobId))],
    metadata: {
      activeAttempts: attempts.map(({ jobId, attemptCount }) => attemptKey(jobId, attemptCount)),
    },
  };
}

/**
 * Whether any of these heartbeats vouches for an exact attempt. A worker can
 * still be unwinding an attempt whose job was claimed again elsewhere, so a job
 * id alone does not vouch for the current attempt. Heartbeats without attempt
 * keys come from an older worker version and vouch for every attempt of the
 * jobs they list. `internal.runtime_invariant_violations()` applies the same rule.
 */
export function heldAttempts(
  heartbeats: readonly Pick<Tables<"worker_heartbeats">, "active_job_ids" | "metadata">[],
): (jobId: string, attemptCount: number) => boolean {
  const attemptKeys = new Set<Json | undefined>();
  const legacyJobIds = new Set<string>();
  for (const { active_job_ids: jobIds, metadata } of heartbeats) {
    const keys =
      metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? metadata.activeAttempts
        : undefined;
    if (Array.isArray(keys)) for (const key of keys) attemptKeys.add(key);
    else for (const jobId of jobIds) legacyJobIds.add(jobId);
  }
  return (jobId, attemptCount) =>
    legacyJobIds.has(jobId) || attemptKeys.has(attemptKey(jobId, attemptCount));
}

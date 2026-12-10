import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Tables } from "@/lib/supabase/database.types";

/** Upper bound on the recorded error a manual Retry prompt carries forward. */
export const MAX_PREVIOUS_FAILURE_CHARS = 4000;

/**
 * The recorded error of the job that ran this stage immediately before `job`,
 * when that job failed. A manual Retry passes it to the agent so the new
 * attempt can avoid repeating the same failure. Best effort: a missing stage,
 * a successful predecessor, or a read error yields null and never blocks the
 * attempt.
 */
export async function loadPreviousStageFailure(
  admin: SupabaseClient<Database>,
  job: Pick<Tables<"agent_jobs">, "id" | "workspace_id" | "session_id" | "stage_id" | "created_at">,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!job.stage_id) return null;
  const query = admin
    .from("agent_jobs")
    .select("status, last_error")
    .eq("workspace_id", job.workspace_id)
    .eq("session_id", job.session_id)
    .eq("stage_id", job.stage_id)
    .neq("id", job.id)
    .lt("created_at", job.created_at)
    .order("created_at", { ascending: false })
    .limit(1);
  const { data, error } = await (signal ? query.abortSignal(signal) : query);
  signal?.throwIfAborted();
  if (error) {
    console.warn("Could not read the previous attempt's failure for a manual Retry.", {
      jobId: job.id,
      code: error.code,
    });
    return null;
  }
  const previous = data?.[0];
  const message = previous?.status === "error" ? previous.last_error?.trim() : undefined;
  if (!message) return null;
  return message.length > MAX_PREVIOUS_FAILURE_CHARS
    ? `${message.slice(0, MAX_PREVIOUS_FAILURE_CHARS)}…`
    : message;
}

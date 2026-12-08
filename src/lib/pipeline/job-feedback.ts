import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Tables } from "@/lib/supabase/database.types";

/** Mirrors `internal.session_review_repair_limit()`. */
export const CI_REPAIR_LIMIT_PER_STAGE = 3;

/** A job started by automatic CI repair: system evidence, never human feedback. */
export type CiRepairFeedback = {
  headSha: string;
  /** The run that produced the version CI failed on; its frozen plan seeds the repair. */
  sourceRunId: string;
  repairNumber: number;
  repairLimit: number;
};

export type JobFeedback = { key: string; body: string; ciRepair?: CiRepairFeedback };

/** A submitted revision consumes its immutable batch, never live comment text. */
export async function loadJobFeedback(
  admin: SupabaseClient<Database>,
  job: Pick<Tables<"agent_jobs">, "id" | "session_id" | "workspace_id">,
  stageId: string,
  options?: { exactOnly: true },
): Promise<JobFeedback | null> {
  const { data: input, error: inputError } = await admin
    .from("artifact_feedback_batch_jobs")
    .select("batch_id")
    .eq("job_id", job.id)
    .eq("session_id", job.session_id)
    .eq("workspace_id", job.workspace_id)
    .maybeSingle();
  if (inputError) throw inputError;
  if (input) {
    const { data: batch, error } = await admin
      .from("artifact_feedback_batches")
      .select("rendered_feedback_text")
      .eq("id", input.batch_id)
      .eq("session_id", job.session_id)
      .eq("workspace_id", job.workspace_id)
      .eq("stage_id", stageId)
      .maybeSingle();
    if (error) throw error;
    if (!batch) throw new Error("The job's immutable feedback generation is unavailable.");
    return { key: "feedback/batch/" + input.batch_id, body: batch.rendered_feedback_text };
  }

  if (options?.exactOnly) return null;

  // An automatic CI repair job reads the immutable evidence recorded when it
  // was started, before (and never confused with) the latest human note.
  const { data: repair, error: repairError } = await admin
    .from("session_review_repairs")
    .select("id, stage_id, head_sha, source_run_id, repair_number, rendered_feedback_text")
    .eq("job_id", job.id)
    .eq("session_id", job.session_id)
    .eq("workspace_id", job.workspace_id)
    .maybeSingle();
  if (repairError) throw repairError;
  if (repair) {
    if (repair.stage_id !== stageId || !repair.rendered_feedback_text)
      throw new Error("The job's automatic repair evidence is unavailable.");
    return {
      key: "feedback/ci-repair/" + repair.id,
      body: repair.rendered_feedback_text,
      ciRepair: {
        headSha: repair.head_sha,
        sourceRunId: repair.source_run_id,
        repairNumber: repair.repair_number,
        repairLimit: CI_REPAIR_LIMIT_PER_STAGE,
      },
    };
  }

  // Existing whole-stage callers keep their established feedback record.
  const { data, error } = await admin
    .from("session_artifact_feedback")
    .select("id, target_version, feedback_text")
    .eq("session_id", job.session_id)
    .eq("stage_id", stageId)
    .order("target_version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data
    ? {
        key: ["feedback", "artifact", data.id, data.target_version].join("/"),
        body: data.feedback_text,
      }
    : null;
}

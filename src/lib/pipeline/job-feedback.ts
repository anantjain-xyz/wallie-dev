import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, Tables } from "@/lib/supabase/database.types";

/** Mirrors `internal.session_review_repair_limit()`. */
export const CI_REPAIR_LIMIT_PER_STAGE = 3;

/**
 * A job started by automatic repair (failed CI, automated-review threads, or
 * both): system evidence, never human feedback.
 */
export type CiRepairFeedback = {
  headSha: string;
  /** The run that produced the version CI failed on; its frozen plan seeds the repair. */
  sourceRunId: string;
  repairNumber: number;
  repairLimit: number;
  /** A person retried the repair after its run ended without publishing. */
  retried?: true;
  /** Present for a repair that received automated-review threads. */
  repairId?: string;
  /** Wallie's keys (t1, t2, ...) for the threads, in evidence order. */
  reviewThreadKeys?: string[];
  /** Whether failed CI is part of the repair alongside the threads. */
  includesCi?: boolean;
};

type RepairRow = {
  id: string;
  stage_id: string;
  head_sha: string;
  source_run_id: string;
  repair_number: number;
  rendered_feedback_text: string | null;
  reason?: string | null;
  review_threads?: Json | null;
};

/** Thread keys from the stored thread list; anything malformed is not a key. */
function threadKeys(value: Json | null | undefined): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) =>
    item &&
    typeof item === "object" &&
    !Array.isArray(item) &&
    typeof item.key === "string" &&
    /^t[1-9][0-9]?$/.test(item.key)
      ? [item.key]
      : [],
  );
}

function repairFeedback(repair: RepairRow, retried: boolean): JobFeedback {
  if (!repair.rendered_feedback_text)
    throw new Error("The job's automatic repair evidence is unavailable.");
  const keys = threadKeys(repair.review_threads);
  return {
    key: "feedback/ci-repair/" + repair.id,
    body: repair.rendered_feedback_text,
    ciRepair: {
      headSha: repair.head_sha,
      sourceRunId: repair.source_run_id,
      repairNumber: repair.repair_number,
      repairLimit: CI_REPAIR_LIMIT_PER_STAGE,
      ...(retried ? { retried: true as const } : {}),
      ...(keys.length
        ? {
            repairId: repair.id,
            reviewThreadKeys: keys,
            includesCi: repair.reason !== "review_comments",
          }
        : {}),
    },
  };
}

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
    .select(
      "id, stage_id, head_sha, source_run_id, repair_number, rendered_feedback_text, reason, review_threads",
    )
    .eq("job_id", job.id)
    .eq("session_id", job.session_id)
    .eq("workspace_id", job.workspace_id)
    .maybeSingle();
  if (repairError) throw repairError;
  if (repair) {
    if (repair.stage_id !== stageId)
      throw new Error("The job's automatic repair evidence is unavailable.");
    return repairFeedback(repair, false);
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

  // An automatic CI repair reruns the stage on a later version without
  // writing human feedback. Once one ran on a version after the latest human
  // note, that note was already addressed: a retry of the repair (or any other
  // rerun of the stage) must not replay it. While the version CI failed on is
  // still current, the rerun is a retry of that repair and gets its evidence.
  const { data: latestRepair, error: latestRepairError } = await admin
    .from("session_review_repairs")
    .select(
      "id, stage_id, artifact_version, head_sha, source_run_id, repair_number, rendered_feedback_text, reason, review_threads",
    )
    .eq("session_id", job.session_id)
    .eq("workspace_id", job.workspace_id)
    .eq("stage_id", stageId)
    .neq("outcome", "skipped")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestRepairError) throw latestRepairError;
  if (latestRepair && (!data || latestRepair.artifact_version > data.target_version)) {
    const { data: session, error: sessionError } = await admin
      .from("sessions")
      .select("current_artifact_version")
      .eq("id", job.session_id)
      .eq("workspace_id", job.workspace_id)
      .maybeSingle();
    if (sessionError) throw sessionError;
    return session?.current_artifact_version === latestRepair.artifact_version
      ? repairFeedback(latestRepair, true)
      : null;
  }

  return data
    ? {
        key: ["feedback", "artifact", data.id, data.target_version].join("/"),
        body: data.feedback_text,
      }
    : null;
}

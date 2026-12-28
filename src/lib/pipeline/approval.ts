import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Tables } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { wakeWorker } from "@/lib/worker/wake";
import { evaluateSessionPrReadiness } from "@/lib/pipeline/pr-readiness";
import { resolveQueuedRunConfig } from "@/lib/wallie/service";

type AdminClient = SupabaseClient<Database>;

export type PipelinePhaseActionResult = {
  error?: string;
  errorCode?: string;
  /** The database's `detail`, a reason code on some refusals. Compare it; never show it. */
  errorDetail?: string;
  feedbackBatchId?: string;
  revisionRunId?: string;
  jobId?: string | null;
  session?: {
    archivedAt: string | null;
    currentArtifactVersion: number | null;
    currentStageId: string;
    phaseStatus: Tables<"sessions">["phase_status"];
    rejectionCount: number;
  };
  success: boolean;
};

function getErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error) return error.message;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return fallback;
}

export async function handleApproval(input: {
  admin?: AdminClient;
  approverMemberId: string | null;
  expectedArtifactId: string;
  expectedReviewRevision: number;
  expectedStageId: string;
  expectedWorkspaceId: string;
  sessionId: string;
  version: number;
  /** Runs after the commit; the default waits for the wake to be delivered. */
  wake?: () => Promise<void>;
}): Promise<PipelinePhaseActionResult> {
  const admin = input.admin ?? createSupabaseAdminClient();
  if (!input.approverMemberId) {
    return { error: "You are not authorized to approve this stage.", success: false };
  }
  let runConfig: Awaited<ReturnType<typeof resolveQueuedRunConfig>>;
  try {
    runConfig = await resolveQueuedRunConfig(
      admin,
      { id: input.sessionId, workspace_id: input.expectedWorkspaceId },
      { stage: { afterStageId: input.expectedStageId } },
    );
  } catch (error) {
    return {
      error: getErrorMessage(error, "Failed to prepare the next stage."),
      errorCode: "approval_preparation_failed",
      success: false,
    };
  }
  try {
    await evaluateSessionPrReadiness(admin, input.sessionId, { record: true });
  } catch {
    // A missing evaluation cannot pass the delivery gate; approval surfaces
    // the deterministic PT428 conflict instead.
  }
  const { data, error } = await admin.rpc("approve_session_stage", {
    approver_member_id: input.approverMemberId,
    expected_artifact_id: input.expectedArtifactId,
    p_expected_review_revision: input.expectedReviewRevision,
    expected_stage_id: input.expectedStageId,
    expected_version: input.version,
    expected_workspace_id: input.expectedWorkspaceId,
    p_agent_model_provider: runConfig.modelProvider,
    p_agent_model_name: runConfig.modelName,
    p_run_type: runConfig.runType,
    target_session_id: input.sessionId,
  });
  if (error)
    return {
      error: error.message,
      // Every refusal has a code. Name the failure of a request that never got
      // one, so callers can tell it from the stale review reported below.
      errorCode: error.code || "approval_request_failed",
      errorDetail: error.details,
      success: false,
    };
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) {
    return {
      error:
        "Approval failed: review is stale, stage already reviewed, or you are not authorized to approve this stage.",
      success: false,
    };
  }
  // A next-stage job, or a final approval that may have queued the PR merge
  // in the same transaction, should not wait for the next maintenance tick.
  if (row.job_id || row.phase_status === "approved") await (input.wake ?? wakeWorker)();
  return {
    jobId: row.job_id,
    session: {
      archivedAt: row.archived_at,
      currentArtifactVersion: row.current_artifact_version,
      currentStageId: row.current_stage_id,
      phaseStatus: row.phase_status,
      rejectionCount: row.rejection_count,
    },
    success: true,
  };
}

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";
import { handleApproval } from "./approval";

type AdminClient = SupabaseClient<Database>;

const sessionColumns =
  "id, workspace_id, creator_member_id, current_stage_id, auto_approve_plan_stage_id, auto_approve_plan_attempted_artifact_id, current_artifact_id, current_artifact_version, artifact_review_revision, phase_status, archived_at, execution_purpose";

export type AutoApprovePlanResult = {
  status: "approved" | "refused" | "retry" | "skipped";
  code?: string;
  jobId?: string | null;
};

/**
 * Approve a session's pinned plan stage once its artifact is durably
 * published. Approval authority is re-checked by approve_session_stage using
 * the creator's identity, so a revoked creator fails closed.
 */
export async function maybeAutoApprovePlanStage(
  admin: AdminClient,
  sessionId: string,
): Promise<AutoApprovePlanResult> {
  const { data: session, error } = await admin
    .from("sessions")
    .select(sessionColumns)
    .eq("id", sessionId)
    .maybeSingle();
  if (error) throw error;
  if (
    !session ||
    session.execution_purpose !== "production" ||
    session.archived_at !== null ||
    session.phase_status !== "awaiting_review" ||
    session.auto_approve_plan_stage_id === null ||
    session.current_stage_id !== session.auto_approve_plan_stage_id ||
    session.current_artifact_id === null ||
    session.creator_member_id === null ||
    session.auto_approve_plan_attempted_artifact_id === session.current_artifact_id
  ) {
    return { status: "skipped" };
  }

  const artifactId = session.current_artifact_id;
  const result = await handleApproval({
    admin,
    approverMemberId: session.creator_member_id,
    expectedArtifactId: artifactId,
    expectedReviewRevision: session.artifact_review_revision,
    expectedStageId: session.current_stage_id,
    expectedWorkspaceId: session.workspace_id,
    sessionId,
    version: session.current_artifact_version,
  });

  if (result.success) {
    return { jobId: result.jobId, status: "approved" };
  }

  // A transient preparation/database failure leaves the row eligible for the
  // maintenance sweep. Every other refusal is permanent for this artifact, so
  // record the attempt and leave the session safely in awaiting_review.
  if (result.errorCode !== "approval_preparation_failed") {
    const { error: markError } = await admin
      .from("sessions")
      .update({ auto_approve_plan_attempted_artifact_id: artifactId })
      .eq("id", sessionId)
      .eq("current_artifact_id", artifactId);
    if (markError) throw markError;
    return { code: result.errorCode, status: "refused" };
  }

  return { code: result.errorCode, status: "retry" };
}

export async function drainAutoApprovedPlanStages(
  admin: AdminClient,
  options: { limit?: number } = {},
) {
  const result = { approved: 0, refused: 0, retry: 0, skipped: 0 };
  const { data, error } = await admin
    .from("sessions")
    .select("id")
    .not("auto_approve_plan_stage_id", "is", null)
    .eq("phase_status", "awaiting_review")
    .is("archived_at", null)
    .order("updated_at", { ascending: true })
    .limit(options.limit ?? 10);
  if (error) throw error;

  for (const row of data ?? []) {
    try {
      const outcome = await maybeAutoApprovePlanStage(admin, row.id);
      result[outcome.status] += 1;
    } catch {
      result.retry += 1;
    }
  }
  return result;
}

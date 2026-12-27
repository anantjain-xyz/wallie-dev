import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";
import { isTransientDatabaseCode } from "@/lib/supabase/transient-error";
import { redactedLogError } from "@/lib/worker/log-error";
import { handleApproval } from "./approval";

type AdminClient = SupabaseClient<Database>;

/** Sessions that keep failing slowly must not hold up the maintenance that follows. */
const SWEEP_TIME_LIMIT_MS = 60_000;

const sessionColumns =
  "id, workspace_id, creator_member_id, current_stage_id, auto_approve_plan_stage_id, auto_approve_plan_attempted_artifact_id, current_artifact_id, current_artifact_version, artifact_review_revision, phase_status, archived_at, execution_purpose";

export type AutoApprovePlanResult = {
  status: "approved" | "refused" | "retry" | "skipped";
  code?: string;
  jobId?: string | null;
};

const retryableApprovalErrorCodes = new Set([
  "approval_preparation_failed",
  "approval_request_failed",
]);

/**
 * Transient preparation, connection, resource, or transaction failures leave
 * the artifact eligible for another attempt. Authorization and review refusals
 * are permanent for the exact artifact.
 */
export function isRetryableApprovalFailure(code: string | undefined) {
  if (!code) return false;
  return retryableApprovalErrorCodes.has(code) || isTransientDatabaseCode(code);
}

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
  if (!isRetryableApprovalFailure(result.errorCode)) {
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
  const limit = options.limit ?? 10;
  const deadline = Date.now() + SWEEP_TIME_LIMIT_MS;
  const pageSize = 50;
  const result = { approved: 0, refused: 0, retry: 0, skipped: 0 };
  const pending: string[] = [];

  // PostgREST cannot compare two columns, so page through the indexed
  // awaiting-review rows and keep only sessions still parked on their pinned
  // plan stage with an unattempted artifact. Without this, a full page of
  // already-approved or refused sessions would starve newer eligible reviews.
  let offset = 0;
  while (true) {
    const { data, error } = await admin
      .from("sessions")
      .select(
        "id, current_stage_id, auto_approve_plan_stage_id, current_artifact_id, auto_approve_plan_attempted_artifact_id",
      )
      .not("auto_approve_plan_stage_id", "is", null)
      .eq("phase_status", "awaiting_review")
      .is("archived_at", null)
      .order("updated_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;

    const rows = data ?? [];
    for (const row of rows) {
      if (
        row.current_stage_id === row.auto_approve_plan_stage_id &&
        row.current_artifact_id !== null &&
        row.auto_approve_plan_attempted_artifact_id !== row.current_artifact_id
      ) {
        pending.push(row.id);
      }
    }
    if (rows.length < pageSize) break;
    offset += rows.length;
  }

  // A session left for a later sweep does not use up the limit: the oldest are
  // tried first, so a few that keep failing would hold back every newer plan.
  let settled = 0;
  for (const id of pending) {
    if (settled >= limit || Date.now() >= deadline) break;
    try {
      const outcome = await maybeAutoApprovePlanStage(admin, id);
      result[outcome.status] += 1;
      if (outcome.status === "retry")
        console.warn("[plan-auto-approval] will retry", { sessionId: id, code: outcome.code });
      else settled += 1;
    } catch (error) {
      result.retry += 1;
      console.warn("[plan-auto-approval] will retry", {
        sessionId: id,
        error: redactedLogError(error),
      });
    }
  }
  return result;
}

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { evaluateSessionPrReadiness } from "@/lib/pipeline/pr-readiness";
import type { Database } from "@/lib/supabase/database.types";

export type ApprovalSummarySession = {
  id: string;
  workspace_id: string;
  artifact_review_revision: number;
};

export type ApprovalSummary = {
  reviewRevision: number;
  blockingCount: number;
  blockingTarget?: {
    threadId: string;
    artifactId: string;
    artifactVersion: number;
    stageSlug: string;
  } | null;
  delivery?: {
    required: boolean;
    state: "unknown" | "checking" | "blocked" | "ready" | "merged" | "closed";
    blockers: Array<{ code: string; requirement?: string }>;
  };
};

/**
 * The bounded summary that gates Approve. `session.artifact_review_revision`
 * must be read before this runs: concurrent changes after it invalidate approval.
 */
export async function loadApprovalSummary(
  supabase: SupabaseClient<Database>,
  session: ApprovalSummarySession,
  { includeBlockingTarget }: { includeBlockingTarget: boolean },
): Promise<ApprovalSummary> {
  const reviewRevision = session.artifact_review_revision;
  if (!Number.isSafeInteger(reviewRevision) || reviewRevision < 0)
    throw new Error("Review revision cannot be represented safely.");
  const blockers = supabase
    .from("artifact_review_threads")
    .select("id, artifact_id, artifact_version, stage_slug", {
      count: "exact",
      head: !includeBlockingTarget,
    })
    .eq("workspace_id", session.workspace_id)
    .eq("session_id", session.id)
    .eq("kind", "blocking")
    .eq("status", "open");
  // Readiness is server-owned and derived only from stored observations; the
  // reviewer sees it, and approval still re-validates it under the lock.
  const [countResult, delivery] = await Promise.all([
    includeBlockingTarget
      ? blockers.order("created_at", { ascending: true }).order("id", { ascending: true }).limit(1)
      : blockers,
    evaluateSessionPrReadiness(supabase, session.id, { record: false }).catch(() => null),
  ]);
  const { count, data, error } = countResult;
  if (error || count === null) throw error ?? new Error("Review count unavailable.");
  const first = data?.[0];
  return {
    reviewRevision,
    blockingCount: count,
    ...(includeBlockingTarget
      ? {
          blockingTarget: first
            ? {
                threadId: first.id,
                artifactId: first.artifact_id,
                artifactVersion: first.artifact_version,
                stageSlug: first.stage_slug,
              }
            : null,
        }
      : {}),
    ...(delivery
      ? {
          delivery: {
            required:
              delivery.finalStage &&
              delivery.policy.requirements.deliveryMode === "code" &&
              delivery.policy.requirements.requireArtifactApprovalForDelivery,
            state: delivery.evaluation.state,
            blockers: delivery.evaluation.blockers,
          },
        }
      : {}),
  };
}

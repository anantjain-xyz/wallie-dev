import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { maybeAutoApprovePlanStage } from "@/lib/pipeline/auto-approve-plan";
import { evaluateSessionReviewReadiness } from "@/lib/pipeline/pr-readiness";
import {
  type ClassifiedReviewReadyBlocker,
  classifyReviewReadyBlockers,
  decideReviewReadyHold,
  prioritizeReviewReadyBlockers,
  type ReviewReadyHoldOutcome,
} from "@/lib/pipeline/review-ready";
import type { Database, Json } from "@/lib/supabase/database.types";

type AdminClient = SupabaseClient<Database>;

export type ReviewReadyHoldReconcileResult = {
  evaluated: number;
  held: number;
  released: number;
  skipped: number;
  failed: number;
};

// `settle_session_review_hold` rejects a blocker list over 16 KiB. JSONB is a
// little larger than its JSON text, so the stored list is cut well below that.
const MAX_STORED_BLOCKER_BYTES = 12_000;

/**
 * The blockers recorded on the hold. The decision is already made from the
 * full list; this only bounds what is stored and shown, dropping the least
 * decision-relevant blockers first so long check names cannot make the
 * settlement fail and leave the hold unevaluated.
 */
export function storedReviewHoldBlockers(
  blockers: readonly ClassifiedReviewReadyBlocker[],
): ClassifiedReviewReadyBlocker[] {
  const encoder = new TextEncoder();
  const kept: ClassifiedReviewReadyBlocker[] = [];
  let bytes = 2;
  for (const blocker of prioritizeReviewReadyBlockers(blockers)) {
    const size = encoder.encode(JSON.stringify(blocker)).byteLength + 1;
    if (bytes + size > MAX_STORED_BLOCKER_BYTES) break;
    kept.push(blocker);
    bytes += size;
  }
  return kept;
}

const failOpen = (code: string): ReviewReadyHoldOutcome => ({
  decision: "fail_open",
  blockers: classifyReviewReadyBlockers([{ code }]),
});

/**
 * The hold's decision for one session. Every failure to reach a trustworthy
 * evaluation (no policy, a non-code policy, a load error) fails open: the
 * hold only ever delays the review gate on a positive "still waiting".
 */
async function decideSession(
  admin: AdminClient,
  sessionId: string,
): Promise<{ outcome: ReviewReadyHoldOutcome; sourceObservationId: string | null }> {
  try {
    const result = await evaluateSessionReviewReadiness(admin, sessionId);
    if (!result) return { outcome: failOpen("delivery_policy_missing"), sourceObservationId: null };
    if (result.requirements.deliveryMode !== "code")
      return { outcome: failOpen("delivery_policy_not_code"), sourceObservationId: null };
    return {
      outcome: decideReviewReadyHold(result.evaluation),
      sourceObservationId: result.sourceObservationId,
    };
  } catch {
    return { outcome: failOpen("review_ready_evaluation_failed"), sourceObservationId: null };
  }
}

/**
 * Worker drain for review-ready holds. Each active hold is evaluated from the
 * latest stored GitHub observation and settled through
 * `settle_session_review_hold`, which re-validates the hold and (for a
 * review-ready release) the exact observation under the session lock, then
 * promotes the pending review gate exactly once. Holds this drain never
 * reaches still release at their deadline through the SQL timeout sweep.
 */
export async function reconcileReviewReadyHolds(
  admin: AdminClient,
  options: { limit?: number } = {},
): Promise<ReviewReadyHoldReconcileResult> {
  const limit = Math.min(Math.max(options.limit ?? 10, 1), 25);
  const result: ReviewReadyHoldReconcileResult = {
    evaluated: 0,
    held: 0,
    released: 0,
    skipped: 0,
    failed: 0,
  };
  const { data: rows, error } = await admin
    .from("session_pr_sync")
    .select("session_id, review_hold_artifact_id")
    .not("review_hold_started_at", "is", null)
    .is("review_hold_released_at", null)
    .order("review_hold_observed_at", { ascending: true, nullsFirst: true })
    .order("review_hold_started_at", { ascending: true })
    .limit(limit);
  if (error) throw new Error("Review-ready holds are unavailable.");

  for (const row of rows ?? []) {
    if (!row.review_hold_artifact_id) continue;
    result.evaluated++;
    const { outcome, sourceObservationId } = await decideSession(admin, row.session_id);
    const { data: settled, error: settleError } = await admin.rpc("settle_session_review_hold", {
      p_session_id: row.session_id,
      p_artifact_id: row.review_hold_artifact_id,
      p_decision: outcome.decision,
      p_blockers: storedReviewHoldBlockers(outcome.blockers) as unknown as Json,
      // Only a review-ready release is bound to an observation; the RPC
      // accepts null for every other decision.
      p_source_observation_id: sourceObservationId as string,
    });
    if (settleError) {
      result.failed++;
      continue;
    }
    if (settled === "held") result.held++;
    else if (settled === "released") {
      result.released++;
      // The released gate may be an auto-approved plan stage; the periodic
      // drain retries if this best-effort attempt fails.
      await maybeAutoApprovePlanStage(admin, row.session_id).catch(() => undefined);
    } else result.skipped++;
  }
  return result;
}

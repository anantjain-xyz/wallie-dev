import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { maybeAutoApprovePlanStage } from "@/lib/pipeline/auto-approve-plan";
import {
  applyAutomatedReviewGate,
  type ObservedReviewThread,
  unaddressedAutomatedThreads,
} from "@/lib/pipeline/automated-review";
import {
  evaluateSessionReviewReadiness,
  type SessionReviewReadiness,
} from "@/lib/pipeline/pr-readiness";
import {
  type ClassifiedReviewReadyBlocker,
  classifyReviewReadyBlockers,
  decideReviewReadyHold,
  prioritizeReviewReadyBlockers,
  reviewReadyRepairCandidates,
  type ReviewReadyEvaluation,
  type ReviewReadyHoldOutcome,
  type ReviewReadyRepairOptions,
} from "@/lib/pipeline/review-ready";
import type { ReviewRepairDriver } from "@/lib/pipeline/review-repair";
import type { Database, Json } from "@/lib/supabase/database.types";
import { redactedLogError } from "@/lib/worker/log-error";

type AdminClient = SupabaseClient<Database>;

export type ReviewReadyHoldReconcileResult = {
  evaluated: number;
  held: number;
  released: number;
  skipped: number;
  failed: number;
  /** Present once a hold started an automatic repair run instead of settling. */
  repairing?: number;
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

type SessionDecision = {
  outcome: ReviewReadyHoldOutcome;
  evaluation: ReviewReadyEvaluation | null;
  sourceObservationId: string | null;
  /** Unresolved automated-review threads Wallie has not addressed on the consumed observation. */
  reviewThreads: ObservedReviewThread[];
  readiness: SessionReviewReadiness | null;
};

/**
 * The hold's decision for one session. Every failure to reach a trustworthy
 * evaluation (no policy, a non-code policy, a load error) fails open: the
 * hold only ever delays the review gate on a positive "still waiting".
 */
async function decideSession(admin: AdminClient, sessionId: string): Promise<SessionDecision> {
  const none = { evaluation: null, sourceObservationId: null, reviewThreads: [], readiness: null };
  try {
    const result = await evaluateSessionReviewReadiness(admin, sessionId);
    if (!result) return { ...none, outcome: failOpen("delivery_policy_missing") };
    if (result.requirements.deliveryMode !== "code")
      return { ...none, outcome: failOpen("delivery_policy_not_code") };
    return {
      outcome: decideReviewReadyHold(result.evaluation),
      evaluation: result.evaluation,
      sourceObservationId: result.sourceObservationId,
      reviewThreads: [],
      readiness: result,
    };
  } catch {
    return { ...none, outcome: failOpen("review_ready_evaluation_failed") };
  }
}

/**
 * With automated-review repair on, the evaluation also gates on unaddressed
 * automated-reviewer threads and on the quiet period after the head was
 * published, independent of branch protection. Only a decision that would
 * release (review-ready or not waiting) can change; failing to read the
 * recorded dispositions fails open like any other evaluation failure.
 */
async function gateAutomatedReview(
  repair: ReviewRepairDriver,
  sessionId: string,
  decision: SessionDecision,
  now: Date,
): Promise<SessionDecision> {
  const readiness = decision.readiness;
  if (!readiness) return decision;
  try {
    const addressed = await repair.addressedReviewThreads(sessionId);
    const evaluation = applyAutomatedReviewGate(readiness.evaluation, {
      observed: readiness.reviewThreads ?? null,
      addressed,
      holdStartedAt: readiness.holdWindow?.startedAt ?? null,
      holdDeadlineAt: readiness.holdWindow?.deadlineAt ?? null,
      now,
    });
    return {
      ...decision,
      outcome: decideReviewReadyHold(evaluation),
      evaluation,
      reviewThreads: readiness.reviewThreads
        ? unaddressedAutomatedThreads(readiness.reviewThreads, addressed)
        : [],
    };
  } catch {
    return {
      ...decision,
      outcome: failOpen("review_ready_evaluation_failed"),
      evaluation: null,
      sourceObservationId: null,
      reviewThreads: [],
    };
  }
}

type RepairAttempt = "started" | "released" | "skipped" | "settle";

/**
 * Offer a not-waiting hold to automatic repair. Only a pipeline that opted in
 * and an outcome whose blockers name a repair reach the driver; anything else,
 * and every driver failure, settles exactly as without repair (release to the
 * human with the blockers recorded).
 */
async function attemptRepair(
  repair: ReviewRepairDriver,
  options: ReviewReadyRepairOptions,
  input: {
    sessionId: string;
    artifactId: string;
    evaluation: ReviewReadyEvaluation | null;
    outcome: ReviewReadyHoldOutcome;
    sourceObservationId: string | null;
    reviewThreads: ObservedReviewThread[];
  },
): Promise<RepairAttempt> {
  if (!input.evaluation || !input.sourceObservationId) return "settle";
  if (!reviewReadyRepairCandidates(input.outcome).length) return "settle";
  try {
    const decision = decideReviewReadyHold(input.evaluation, options);
    if (decision.decision !== "repair") return "settle";
    const started = await repair.start({
      sessionId: input.sessionId,
      artifactId: input.artifactId,
      observationId: input.sourceObservationId,
      decision,
      reviewThreads: decision.reasons.includes("review_comments") ? input.reviewThreads : [],
    });
    switch (started.outcome) {
      case "started":
        return "started";
      case "skipped":
        // The RPC released the hold with the reason recorded.
        return "released";
      case "disabled":
      case "not_applicable":
        return "settle";
      case "not_held":
      case "stale":
      case "busy":
        return "skipped";
    }
  } catch {
    return "settle";
  }
}

/**
 * Worker drain for review-ready holds. Each active hold is evaluated from the
 * latest stored GitHub observation and settled through
 * `settle_session_review_hold`, which re-validates the hold and (for a
 * review-ready release) the exact observation under the session lock, then
 * promotes the pending review gate exactly once. Holds this drain never
 * reaches still release at their deadline through the SQL timeout sweep.
 *
 * With a repair driver, a hold that would release as not waiting because CI
 * failed on the exact held head, or because automated reviewers left
 * threads Wallie has not addressed, starts one automatic repair run instead,
 * when the pipeline opted in (`start_session_review_repair` decides
 * atomically). Without one, behavior is exactly the plain hold.
 */
export async function reconcileReviewReadyHolds(
  admin: AdminClient,
  options: { limit?: number; repair?: ReviewRepairDriver; now?: () => Date } = {},
): Promise<ReviewReadyHoldReconcileResult> {
  const now = options.now ?? (() => new Date());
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
    let decision = await decideSession(admin, row.session_id);
    // The pipeline's opt-ins matter only when the hold would otherwise
    // release; unreadable settings mean no repair and no automated-review
    // gate, exactly the plain hold.
    let repairOptions: ReviewReadyRepairOptions = {};
    if (
      options.repair &&
      (decision.outcome.decision === "review_ready" || decision.outcome.decision === "not_waiting")
    ) {
      repairOptions = await options.repair.options(row.session_id).catch(() => ({}));
      if (repairOptions.review_comments === true)
        decision = await gateAutomatedReview(options.repair, row.session_id, decision, now());
    }
    const { outcome, evaluation, sourceObservationId, reviewThreads } = decision;
    if (options.repair) {
      const attempt = await attemptRepair(options.repair, repairOptions, {
        sessionId: row.session_id,
        artifactId: row.review_hold_artifact_id,
        evaluation,
        outcome,
        sourceObservationId,
        reviewThreads,
      });
      if (attempt === "started") {
        result.repairing = (result.repairing ?? 0) + 1;
        continue;
      }
      if (attempt === "skipped") {
        result.skipped++;
        continue;
      }
      if (attempt === "released") {
        result.released++;
        await maybeAutoApprovePlanStage(admin, row.session_id).catch((error: unknown) =>
          logPlanAutoApprovalFailure(row.session_id, error),
        );
        continue;
      }
    }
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
      await maybeAutoApprovePlanStage(admin, row.session_id).catch((error: unknown) =>
        logPlanAutoApprovalFailure(row.session_id, error),
      );
    } else result.skipped++;
  }
  return result;
}

/** The periodic plan auto-approval drain retries; the failure is only reported. */
function logPlanAutoApprovalFailure(sessionId: string, error: unknown) {
  console.warn("[review-ready-hold] plan auto-approval deferred", {
    sessionId,
    error: redactedLogError(error),
  });
}

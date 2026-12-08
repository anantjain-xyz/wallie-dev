/**
 * Review-ready classification. Pure and dependency-free so the worker's hold
 * reconciler, later repair loops, and tests share one table.
 *
 * - `wait`: resolves on its own (checks still running or not reported yet, a
 *   refresh in flight, an observation that predates the current identity).
 * - `repairable`: an agent run could fix it (failed check, unresolved review
 *   thread, merge conflict, failed or missing evidence).
 * - `human_only`: needs a person (approvals, requested changes, draft, lost
 *   GitHub access, unknown states). Unrecognised codes are human-only.
 *
 * `failOpen` marks human-only codes that describe an unknown or unavailable
 * state. The hold never waits behind them: it releases to the human at once.
 *
 * Every repairable entry also names the automatic repair that handles it, or
 * `null` when no automatic repair exists yet. The type forces the choice, so a
 * new repairable code can neither silently start nor silently skip repair.
 */
export type ReviewReadyBlockerClass = "wait" | "repairable" | "human_only";

/**
 * Automatic repairs Wallie can start while a session is held. Each reason has
 * its own opt-in, fence, and evidence collector; add a reason here (and in the
 * `session_review_repairs.reason` check) to introduce another loop.
 */
export const REVIEW_READY_REPAIR_REASONS = ["ci_failure", "review_comments"] as const;
export type ReviewReadyRepairReason = (typeof REVIEW_READY_REPAIR_REASONS)[number];

export type ReviewReadyBlocker = { code: string; requirement?: string };

export type ClassifiedReviewReadyBlocker = ReviewReadyBlocker & {
  class: ReviewReadyBlockerClass;
};

type Classification =
  | { class: "wait" }
  | { class: "repairable"; repair: ReviewReadyRepairReason | null }
  | { class: "human_only"; failOpen?: true };

const wait: Classification = { class: "wait" };
/** A failed CI signal on the head: automatic CI repair may handle it. */
const ciFailure: Classification = { class: "repairable", repair: "ci_failure" };
/** An unaddressed automated-reviewer thread: automatic comment repair may handle it. */
const reviewComments: Classification = { class: "repairable", repair: "review_comments" };
/** An agent could fix it, but no automatic repair loop handles it yet. */
const repairable: Classification = { class: "repairable", repair: null };
const human: Classification = { class: "human_only" };
const unknown: Classification = { class: "human_only", failOpen: true };

/** Every blocker code the evaluator and collector can emit, classified explicitly. */
export const REVIEW_READY_BLOCKER_CLASSIFICATION: Readonly<Record<string, Classification>> = {
  // Observation and identity currency. Stale identity resolves with the next
  // authoritative refresh, which the periodic poll and webhooks schedule.
  github_observation_missing: wait,
  github_refresh_missing: wait,
  github_refresh_pending: wait,
  github_refresh_in_progress: wait,
  github_observation_expired: wait,
  pr_sync_pending: wait,
  pr_epoch_changed: wait,
  checkpoint_changed: wait,
  policy_revision_changed: wait,
  review_revision_changed: wait,
  github_refresh_failed: unknown,
  github_observation_time_unknown: unknown,
  github_observation_future: unknown,
  canonical_pr_missing: unknown,
  pr_sync_missing: unknown,
  checkpoint_missing: unknown,
  pr_head_checkpoint_mismatch: human,

  // GitHub access.
  github_access_unavailable: unknown,
  github_repository_unavailable: unknown,
  github_repository_archived: unknown,
  github_installation_suspended: unknown,

  // Required checks and repository rules.
  github_checks_empty: wait,
  github_required_check_missing: wait,
  github_required_check_pending: wait,
  github_required_status_pending: wait,
  github_required_check_failed: ciFailure,
  github_required_status_failed: ciFailure,
  github_required_check_stale: unknown,
  github_required_status_stale: unknown,
  github_required_check_source_unknown: unknown,
  github_required_status_source_unknown: unknown,
  github_actions_provenance_unknown: unknown,
  github_actions_event_ineligible: human,
  github_administration_permission_missing: unknown,
  github_branch_protection_unavailable: unknown,
  github_branch_protection_changed: unknown,
  github_rule_unsupported: unknown,

  // Every check run, commit status, and workflow run on the head.
  github_all_checks_unobserved: wait,
  github_head_checks_not_reported: wait,
  github_check_pending: wait,
  github_status_pending: wait,
  github_workflow_pending: wait,
  github_check_failed: ciFailure,
  github_status_failed: ciFailure,
  github_workflow_failed: ciFailure,

  // Human review. Only explicit requested changes are part of review-ready;
  // the rest belong to final delivery and are listed for completeness.
  github_changes_requested: human,
  github_approvals_required: human,
  github_review_decision_unknown: human,
  github_code_owner_policy_unverified: human,
  github_code_owner_review_required: human,
  artifact_blocking_feedback_open: human,

  // Threads. Branch-protection resolution is not repaired automatically;
  // unresolved threads an automated reviewer (a GitHub Bot) opened, which
  // Wallie has not addressed yet, are, when the pipeline opted in. Bot
  // reviewers post minutes after a push, so with that opt-in the hold first
  // waits a short quiet period after the head was published. An observation
  // without per-thread detail waits for the next refresh; more threads than
  // the collector describes go to the human.
  github_review_threads_unresolved: repairable,
  github_automated_review_thread_unaddressed: reviewComments,
  github_automated_review_settling: wait,
  github_review_threads_unobserved: wait,
  github_automated_review_threads_unverified: human,

  // Validation evidence.
  evidence_missing: repairable,
  evidence_stale: repairable,
  evidence_failed: repairable,
  evidence_unavailable: unknown,

  // Mergeability and draft state. GitHub computes mergeability lazily after a
  // push, so an unknown value is a wait, bounded by the settle timeout.
  github_mergeability_unknown: wait,
  github_merge_conflict: repairable,
  github_base_update_required: repairable,
  github_merge_state_unsupported: unknown,
  github_merge_blocked: human,
  github_pr_draft: human,

  // Dimension summaries appear only when no specific code explains them.
  github_checks_not_passed: unknown,
  github_reviews_not_passed: unknown,
  github_threads_not_passed: unknown,
  github_mergeability_not_passed: unknown,

  // Hold-level fail-open reasons recorded by the reconciler.
  github_pr_merged: human,
  github_pr_closed: human,
  delivery_policy_missing: unknown,
  delivery_policy_not_code: unknown,
  review_ready_evaluation_failed: unknown,
  review_ready_state_unknown: unknown,

  // Automatic repair outcomes recorded by `start_session_review_repair` when
  // it releases the hold to the human instead of starting another run.
  automatic_repair_already_attempted: human,
  automatic_repair_limit_reached: human,
  automatic_repair_budget_exhausted: human,
  automatic_repair_unavailable: human,
  automatic_repair_unsupported: human,
};

/**
 * Codes the hold reconciler, the automated-review gate, or the repair RPC
 * record on the hold. `evaluateReviewReadiness` never reports them, so their
 * absence from a later evaluation says nothing about whether they cleared.
 */
const RECORDED_OUTSIDE_EVALUATION = new Set([
  "github_automated_review_thread_unaddressed",
  "github_automated_review_settling",
  "github_review_threads_unobserved",
  "github_automated_review_threads_unverified",
  "github_pr_merged",
  "github_pr_closed",
  "delivery_policy_missing",
  "delivery_policy_not_code",
  "review_ready_evaluation_failed",
  "review_ready_state_unknown",
  "automatic_repair_already_attempted",
  "automatic_repair_limit_reached",
  "automatic_repair_budget_exhausted",
  "automatic_repair_unavailable",
  "automatic_repair_unsupported",
]);

/**
 * True when every evaluation that still has this blocker reports it, so a
 * later evaluation of the same head without it proves it cleared.
 * Unrecognised codes are never assumed cleared.
 */
export function reviewReadyBlockerIsEvaluated(code: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(REVIEW_READY_BLOCKER_CLASSIFICATION, code) &&
    !RECORDED_OUTSIDE_EVALUATION.has(code)
  );
}

function classification(code: string): Classification {
  return Object.prototype.hasOwnProperty.call(REVIEW_READY_BLOCKER_CLASSIFICATION, code)
    ? REVIEW_READY_BLOCKER_CLASSIFICATION[code]
    : unknown;
}

/** Three-way class for one blocker code. Unrecognised codes are human-only. */
export function classifyReviewReadyBlocker(code: string): ReviewReadyBlockerClass {
  return classification(code).class;
}

/** True when the code is an unknown/unavailable state that must release the hold now. */
export function reviewReadyBlockerFailsOpen(code: string): boolean {
  const entry = classification(code);
  return entry.class === "human_only" && entry.failOpen === true;
}

/** The automatic repair that handles this code, or null when none does. */
export function reviewReadyBlockerRepair(code: string): ReviewReadyRepairReason | null {
  const entry = classification(code);
  return entry.class === "repairable" ? entry.repair : null;
}

export function classifyReviewReadyBlockers(
  blockers: readonly ReviewReadyBlocker[],
): ClassifiedReviewReadyBlocker[] {
  return blockers.map((blocker) => ({
    code: blocker.code,
    ...(blocker.requirement ? { requirement: blocker.requirement } : {}),
    class: classifyReviewReadyBlocker(blocker.code),
  }));
}

/**
 * Orders blockers so the ones the hold decision depends on survive any later
 * truncation: unknown/unavailable states first (they release the hold), then
 * wait blockers (they keep it), then human-only, then repairable. The order
 * within each group is preserved. A head with more failed checks than the
 * blocker limit must still show that another check is running.
 */
export function prioritizeReviewReadyBlockers<T extends ReviewReadyBlocker>(
  blockers: readonly T[],
): T[] {
  const rank = (blocker: T) => {
    const entry = classification(blocker.code);
    if (entry.class === "human_only" && entry.failOpen) return 0;
    if (entry.class === "wait") return 1;
    return entry.class === "human_only" ? 2 : 3;
  };
  return blockers
    .map((blocker, index) => ({ blocker, index, rank: rank(blocker) }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map((entry) => entry.blocker);
}

export type ReviewReadyState =
  | "review_ready"
  | "checking"
  | "blocked"
  | "unknown"
  | "merged"
  | "closed";

export type ReviewReadyEvaluation = {
  state: ReviewReadyState;
  blockers: ReviewReadyBlocker[];
};

export type ReviewReadyHoldDecision = "review_ready" | "hold" | "not_waiting" | "fail_open";

export type ReviewReadyHoldOutcome =
  | { decision: ReviewReadyHoldDecision; blockers: ClassifiedReviewReadyBlocker[] }
  | {
      /** Start an automatic repair run instead of releasing to the human. */
      decision: "repair";
      /** The primary reason: the first of `reasons` in table order. */
      reason: ReviewReadyRepairReason;
      /**
       * Every opted-in reason with blockers on this head. One repair run
       * carries all of them, so failed CI and reviewer comments on the same
       * head never start two competing runs.
       */
      reasons: ReviewReadyRepairReason[];
      blockers: ClassifiedReviewReadyBlocker[];
      /** The subset of `blockers` the repair addresses. */
      repairBlockers: ClassifiedReviewReadyBlocker[];
    };

/** Which automatic repairs the session's pipeline has opted into. */
export type ReviewReadyRepairOptions = { readonly [reason in ReviewReadyRepairReason]?: boolean };

/**
 * The hold's decision for one evaluation. Review-ready releases; a terminal
 * PR or any unknown/unavailable state fails open; wait blockers keep the hold
 * (a running check always wins over a repair: CI must finish first);
 * otherwise only repairable or human-only blockers remain. When the pipeline
 * opted into a repair reason and at least one remaining blocker names it, the
 * decision is `repair`; else the session is released with the blockers
 * recorded. Human-only blockers that do not fail open (requested changes,
 * missing approvals) do not prevent a repair: the human sees them anyway
 * once the repaired head is held and released. Several opted-in reasons on
 * one head make one decision that names them all.
 */
export function decideReviewReadyHold(
  evaluation: ReviewReadyEvaluation,
  repair: ReviewReadyRepairOptions = {},
): ReviewReadyHoldOutcome {
  if (evaluation.state === "merged" || evaluation.state === "closed") {
    return {
      decision: "fail_open",
      blockers: classifyReviewReadyBlockers([
        { code: evaluation.state === "merged" ? "github_pr_merged" : "github_pr_closed" },
      ]),
    };
  }
  if (evaluation.state === "review_ready") {
    return evaluation.blockers.length
      ? {
          decision: "fail_open",
          blockers: classifyReviewReadyBlockers([
            ...evaluation.blockers,
            { code: "review_ready_state_unknown" },
          ]),
        }
      : { decision: "review_ready", blockers: [] };
  }
  const blockers = classifyReviewReadyBlockers(
    evaluation.blockers.length ? evaluation.blockers : [{ code: "review_ready_state_unknown" }],
  );
  if (blockers.some((blocker) => reviewReadyBlockerFailsOpen(blocker.code)))
    return { decision: "fail_open", blockers };
  if (blockers.some((blocker) => blocker.class === "wait")) return { decision: "hold", blockers };
  const reasons = REVIEW_READY_REPAIR_REASONS.filter(
    (reason) =>
      repair[reason] === true &&
      blockers.some((blocker) => reviewReadyBlockerRepair(blocker.code) === reason),
  );
  if (reasons.length) {
    const repairBlockers = blockers.filter((blocker) => {
      const reason = reviewReadyBlockerRepair(blocker.code);
      return reason !== null && reasons.includes(reason);
    });
    return { decision: "repair", reason: reasons[0], reasons, blockers, repairBlockers };
  }
  return { decision: "not_waiting", blockers };
}

/** Repair reasons the outcome's blockers could trigger if the pipeline opted in. */
export function reviewReadyRepairCandidates(
  outcome: ReviewReadyHoldOutcome,
): ReviewReadyRepairReason[] {
  if (outcome.decision !== "not_waiting") return [];
  return REVIEW_READY_REPAIR_REASONS.filter((reason) =>
    outcome.blockers.some((blocker) => reviewReadyBlockerRepair(blocker.code) === reason),
  );
}

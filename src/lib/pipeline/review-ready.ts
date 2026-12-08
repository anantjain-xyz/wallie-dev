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
 */
export type ReviewReadyBlockerClass = "wait" | "repairable" | "human_only";

export type ReviewReadyBlocker = { code: string; requirement?: string };

export type ClassifiedReviewReadyBlocker = ReviewReadyBlocker & {
  class: ReviewReadyBlockerClass;
};

type Classification = { class: ReviewReadyBlockerClass; failOpen?: true };

const wait: Classification = { class: "wait" };
const repairable: Classification = { class: "repairable" };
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
  github_required_check_failed: repairable,
  github_required_status_failed: repairable,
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
  github_check_failed: repairable,
  github_status_failed: repairable,
  github_workflow_failed: repairable,

  // Human review. Only explicit requested changes are part of review-ready;
  // the rest belong to final delivery and are listed for completeness.
  github_changes_requested: human,
  github_approvals_required: human,
  github_review_decision_unknown: human,
  github_code_owner_policy_unverified: human,
  github_code_owner_review_required: human,
  artifact_blocking_feedback_open: human,

  // Threads.
  github_review_threads_unresolved: repairable,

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
};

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
  return classification(code).failOpen === true;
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
    if (entry.failOpen) return 0;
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

export type ReviewReadyHoldOutcome = {
  decision: ReviewReadyHoldDecision;
  blockers: ClassifiedReviewReadyBlocker[];
};

/**
 * The hold's decision for one evaluation. Review-ready releases; a terminal
 * PR or any unknown/unavailable state fails open; wait blockers keep the hold;
 * otherwise only repairable or human-only blockers remain and nothing in this
 * step repairs them, so the session is released with those blockers recorded.
 */
export function decideReviewReadyHold(evaluation: ReviewReadyEvaluation): ReviewReadyHoldOutcome {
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
  return { decision: "not_waiting", blockers };
}

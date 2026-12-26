import "server-only";

import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  deliveryRequirementsSchema,
  type DeliveryRequirements,
} from "@/lib/delivery-policy/contracts";
import { loadPinnedFactoryExecution } from "@/lib/factory-definitions/runtime-definition";
import type { BrowserVerificationEvidence } from "@/lib/validation-evidence/browser-contract";
import type { ValidationEvidenceRecord } from "@/lib/validation-evidence/contracts";
import {
  evaluateValidationEvidence,
  NO_RETAINED_VISUAL_PROOFS,
  type RetainedVisualProofs,
} from "@/lib/validation-evidence/evaluate";
import {
  readRetainedRunValidationEvidence,
  storedEvidenceRecordsSchema,
  type StoredEvidenceRecord,
} from "@/lib/validation-evidence/read-run-evidence";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Database, Json, Tables } from "@/lib/supabase/database.types";
import type { PrReadinessStatus } from "@/lib/pipeline/types";
import {
  readObservedReviewThreads,
  type ObservedReviewThreads,
} from "@/lib/pipeline/automated-review";
import {
  type ClassifiedReviewReadyBlocker,
  prioritizeReviewReadyBlockers,
  reviewReadyBlockerIsEvaluated,
  type ReviewReadyBlockerClass,
  type ReviewReadyEvaluation,
} from "@/lib/pipeline/review-ready";

type AdminClient = SupabaseClient<Database>;

/** Readiness states a server evaluation can produce. `not_applicable` is derived from an analysis policy, never recorded for code. */
export type PrReadinessEvaluationState = Exclude<PrReadinessStatus, "not_applicable">;

/** A named delivery requirement failure. Fixed codes only; provider text never enters here. */
export type PrReadinessBlocker = { code: string; requirement?: string };

/** Minimal trusted receipt persisted with every Ready decision (checked again by the storage guard). */
export type PrReadinessSummary = {
  githubAccess: "available";
  checks: "passed";
  reviews: "passed";
  evidence: "passed";
  threads: "passed";
};

/** One evaluated verification dimension. Unknown fails closed; it is never success. */
export type PrReadinessDimensionOutcome = "passed" | "checking" | "blocked" | "unknown";

export type PrReadinessEvaluation = {
  state: PrReadinessEvaluationState;
  blockers: PrReadinessBlocker[];
  summary: PrReadinessSummary | null;
  dimensions: {
    githubAccess: PrReadinessDimensionOutcome;
    identity: PrReadinessDimensionOutcome;
    checks: PrReadinessDimensionOutcome;
    reviews: PrReadinessDimensionOutcome;
    threads: PrReadinessDimensionOutcome;
    evidence: PrReadinessDimensionOutcome;
    mergeability: PrReadinessDimensionOutcome;
  };
};

const dimensionOutcomeSchema = z.enum(["passed", "checking", "blocked", "unknown"]);

/** The OP-506 collector's authoritative payload. Strips extra evidence detail the evaluator does not re-derive. */
export const githubObservationPayloadSchema = z.object({
  version: z.literal(1),
  githubAccess: z.literal("available"),
  checks: dimensionOutcomeSchema,
  reviews: dimensionOutcomeSchema,
  threads: dimensionOutcomeSchema,
  mergeability: dimensionOutcomeSchema,
  protection: z.enum(["verified", "unknown"]),
  blockers: z.array(
    z
      .object({
        code: z.string().min(1).max(200),
        requirement: z.string().min(1).max(200).optional(),
      })
      .strict(),
  ),
  pr: z
    .object({
      number: z.number().int().positive().safe(),
      state: z.enum(["open", "closed", "merged"]),
      draft: z.boolean(),
      headSha: z.string().regex(/^[a-f0-9]{40}$/),
      baseSha: z.string().regex(/^[a-f0-9]{40}$/),
      updatedAt: z.string().datetime({ offset: true }),
    })
    .strict(),
});

export type GitHubObservationPayload = z.infer<typeof githubObservationPayloadSchema>;

const allChecksItemSchema = z
  .object({
    kind: z.enum(["check_run", "status", "workflow_run"]),
    name: z.string().min(1).max(200),
  })
  .strip();

/**
 * The collector's summary of every check run, commit status, and workflow run
 * on the PR head. Parsed separately from the base payload: observations stored
 * before it existed (or with a malformed summary) still evaluate `ready`, but
 * are never read as "all green" for review-ready.
 */
export const allChecksObservationSchema = z.object({
  version: z.literal(1),
  sha: z.string().regex(/^[a-f0-9]{40}$/),
  outcome: z.enum(["passed", "checking", "blocked"]),
  total: z.number().int().nonnegative().safe(),
  pending: z.array(allChecksItemSchema).max(100),
  failed: z.array(allChecksItemSchema).max(100),
  truncated: z.boolean(),
});

export type AllChecksObservation = z.infer<typeof allChecksObservationSchema>;

const requiredCheckDetailSchema = z.object({
  context: z.string().min(1).max(200),
  appId: z.number().int().safe().nullable(),
  source: z.enum(["policy", "ruleset", "branch_protection"]),
});

const branchRulesDetailSchema = z
  .object({
    minimumApprovals: z.number().int().nonnegative(),
    codeOwnersRequired: z.boolean(),
    requireResolvedThreads: z.boolean(),
    strictChecks: z.boolean(),
    unsupportedRules: z.array(z.string().max(200)).max(500),
  })
  .passthrough();

const reviewEvidenceDetailSchema = z
  .object({
    decision: z.enum(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"]).nullable(),
    currentHeadApprovals: z.number().int().nonnegative(),
    unresolvedThreads: z
      .array(
        z
          .object({
            id: z.string().min(1).max(200),
            isResolved: z.boolean(),
            isOutdated: z.boolean(),
          })
          .passthrough(),
      )
      .max(500),
    mergeStateStatus: z.string().max(100),
  })
  .passthrough();

/** The collector also stores bounded, normalized detail used only for review display. */
export const githubObservationDetailPayloadSchema = githubObservationPayloadSchema.extend({
  requiredChecks: z.array(requiredCheckDetailSchema).max(500).optional(),
  branchRules: branchRulesDetailSchema.optional(),
  reviewEvidence: reviewEvidenceDetailSchema.optional(),
});

export type GitHubObservationDetailPayload = z.infer<typeof githubObservationDetailPayloadSchema>;

/** Everything the deterministic evaluator needs; nothing here is client-supplied. */
export type PrReadinessEvaluatorInput = {
  requirements: DeliveryRequirements;
  github: {
    observation: {
      id: string;
      policyRevisionId: string;
      repositoryId: string;
      repositoryFullName: string;
      prEpochId: string;
      prNumber: number;
      headSha: string;
      baseSha: string;
      checkpointRunId: string;
      artifactReviewRevision: number;
      observedAt: string;
    };
    payload: GitHubObservationPayload;
    /** Every check on the head; absent for observations collected before it existed. */
    allChecks?: AllChecksObservation | null;
  } | null;
  /** Refresh-queue status for the consumed observation's session. */
  refreshQueueStatus: "current" | "pending" | "claimed" | "error" | null;
  /** Known repository/installation availability for the consumed observation. */
  repository: { archived: boolean; installationSuspended: boolean } | null;
  checkpoint: { runId: string; outputSha: string } | null;
  epoch: { id: string; prNumber: number } | null;
  syncStatus: string | null;
  policyRevisionId: string;
  reviewRevision: number;
  evidence: {
    commitSha: string;
    validationTreeSha: string;
    records: StoredEvidenceRecord[];
    accessibleAssetKeys: ReadonlySet<string>;
    visualProofs: RetainedVisualProofs;
  } | null;
  browserEvidence?: BrowserVerificationEvidence | null;
  blockingFeedbackCount: number;
};

const EVIDENCE_BLOCKER_CODE: Record<string, string> = {
  missing: "evidence_missing",
  stale: "evidence_stale",
  failed: "evidence_failed",
  unavailable: "evidence_unavailable",
};

const MAX_BLOCKERS = 64;

/** unknown > blocked > checking > passed: unknown fails closed hardest. */
function collapseOutcomes(outcomes: PrReadinessDimensionOutcome[]): PrReadinessDimensionOutcome {
  if (outcomes.includes("unknown")) return "unknown";
  if (outcomes.includes("blocked")) return "blocked";
  if (outcomes.includes("checking")) return "checking";
  return "passed";
}

function combineState(
  dimensions: PrReadinessEvaluation["dimensions"],
  prState: "open" | "closed" | "merged",
): PrReadinessEvaluationState {
  if (prState === "merged") return "merged";
  if (prState === "closed") return "closed";
  const collapsed = collapseOutcomes(Object.values(dimensions));
  if (collapsed === "passed") return "ready";
  if (collapsed === "blocked") return "blocked";
  if (collapsed === "checking") return "checking";
  return "unknown";
}

type EvaluationCore = {
  github: GitHubObservationPayload;
  allChecks: AllChecksObservation | null;
  dimensions: PrReadinessEvaluation["dimensions"];
  /** Every evaluator and collector blocker, deduplicated and not yet bounded. */
  blockers: PrReadinessBlocker[];
};

function dedupeBlockers(blockers: PrReadinessBlocker[]): PrReadinessBlocker[] {
  return [
    ...new Map(
      blockers.map((blocker) => [`${blocker.code}:${blocker.requirement ?? ""}`, blocker]),
    ).values(),
  ];
}

/**
 * Deterministic readiness decision. Every unknown input fails closed with a
 * named blocker; nothing absent is treated as satisfied, and no client can
 * supply an outcome. `merged`/`closed` come only from the authoritative GitHub
 * observation. Ready never depends on artifact approval, which would cycle.
 */
export function evaluatePrReadiness(input: PrReadinessEvaluatorInput): PrReadinessEvaluation {
  const core = evaluateCore(input);
  if (!core) {
    return {
      state: "unknown",
      blockers: [{ code: "github_observation_missing" }],
      summary: null,
      dimensions: {
        githubAccess: "unknown",
        identity: "unknown",
        checks: "unknown",
        reviews: "unknown",
        threads: "unknown",
        evidence: "unknown",
        mergeability: "unknown",
      },
    };
  }
  const state = combineState(core.dimensions, core.github.pr.state);
  if (state === "ready") {
    return {
      state,
      blockers: [],
      summary: {
        githubAccess: "available",
        checks: "passed",
        reviews: "passed",
        evidence: "passed",
        threads: "passed",
      },
      dimensions: core.dimensions,
    };
  }
  return {
    state,
    blockers: core.blockers.slice(0, MAX_BLOCKERS),
    summary: null,
    dimensions: core.dimensions,
  };
}

/** Human-review requirements that review-ready deliberately leaves to the reviewer. */
const HUMAN_REVIEW_BLOCKER_CODES = new Set([
  "github_approvals_required",
  "github_review_decision_unknown",
  "github_code_owner_policy_unverified",
  "github_code_owner_review_required",
  // GitHub reports BLOCKED while required reviews are missing; failing checks
  // and threads are evaluated separately, so the merge state adds nothing here.
  "github_merge_blocked",
]);

const DIMENSION_SUMMARY_CODES = new Set([
  "github_checks_not_passed",
  "github_reviews_not_passed",
  "github_threads_not_passed",
  "github_mergeability_not_passed",
]);

const REQUIRED_CHECK_BLOCKER_PREFIXES = [
  "github_checks_",
  "github_required_",
  "github_actions_",
  "github_branch_protection",
  "github_rule_",
  "github_administration_",
];

/**
 * Identity codes that mean the consumed observation describes another PR head:
 * a superseded checkpoint, a predecessor epoch, or a PR head other than the
 * accepted checkpoint (typically collected before the canonical push landed;
 * a real divergence is caught by PR synchronization, which fails open). Its
 * payload says nothing about the current head, so none of its blockers may
 * hold or release it.
 */
const OBSERVATION_FOR_ANOTHER_HEAD_CODES = new Set([
  "checkpoint_changed",
  "pr_epoch_changed",
  "pr_head_checkpoint_mismatch",
]);

/** Blockers derived from current Wallie state rather than the observation payload. */
const OBSERVATION_INDEPENDENT_CODES = new Set([
  "canonical_pr_missing",
  "pr_epoch_changed",
  "pr_sync_missing",
  "pr_sync_pending",
  "checkpoint_missing",
  "checkpoint_changed",
  "pr_head_checkpoint_mismatch",
  "policy_revision_changed",
  "review_revision_changed",
  "github_refresh_missing",
  "github_refresh_pending",
  "github_refresh_in_progress",
  "github_refresh_failed",
  "github_observation_time_unknown",
  "github_observation_future",
  "github_observation_expired",
  "github_repository_unavailable",
  "github_repository_archived",
  "github_installation_suspended",
  "artifact_blocking_feedback_open",
]);

const ALL_CHECKS_BLOCKER: Record<AllChecksObservation["pending"][number]["kind"], string> = {
  check_run: "github_check",
  status: "github_status",
  workflow_run: "github_workflow",
};

/**
 * Review-ready: everything `ready` requires except the human-review
 * requirements (approval count, code-owner review, a pending review-required
 * decision), plus every check run, status, and workflow run on the head being
 * finished and non-failing. Explicit requested changes still block. It is
 * derived by the same evaluator from the same stored observation; old
 * observations without an all-checks summary are never all green.
 */
export function evaluateReviewReadiness(input: PrReadinessEvaluatorInput): ReviewReadyEvaluation {
  const core = evaluateCore(input);
  if (!core) return { state: "unknown", blockers: [{ code: "github_observation_missing" }] };
  const { github, allChecks, dimensions } = core;
  if (core.blockers.some((blocker) => OBSERVATION_FOR_ANOTHER_HEAD_CODES.has(blocker.code))) {
    // Wait for an observation of the current head: a superseded observation's
    // checks, rules, or unknown states must neither keep nor release the hold.
    const waiting = collapseOutcomes([dimensions.githubAccess, dimensions.identity]);
    return {
      state: waiting === "passed" ? "checking" : waiting,
      blockers: limitReviewReadyBlockers([
        ...core.blockers.filter(
          (blocker) =>
            OBSERVATION_INDEPENDENT_CODES.has(blocker.code) || blocker.code.startsWith("evidence_"),
        ),
        { code: "github_all_checks_unobserved" },
      ]),
    };
  }
  const blockers = core.blockers.filter(
    (blocker) =>
      !HUMAN_REVIEW_BLOCKER_CODES.has(blocker.code) && !DIMENSION_SUMMARY_CODES.has(blocker.code),
  );
  const has = (predicate: (code: string) => boolean) =>
    blockers.some((blocker) => predicate(blocker.code));

  const reviews: PrReadinessDimensionOutcome = github.blockers.some(
    (blocker) => blocker.code === "github_changes_requested",
  )
    ? "blocked"
    : "passed";
  const mergeBlockedOnly = github.blockers.some(
    (blocker) => blocker.code === "github_merge_blocked",
  );
  const mergeability = collapseOutcomes([
    mergeBlockedOnly && github.mergeability === "blocked" ? "passed" : github.mergeability,
    github.pr.draft ? "blocked" : "passed",
  ]);

  // Every check on the head, required or not.
  let everyCheck: PrReadinessDimensionOutcome = "passed";
  const checkBlockers: PrReadinessBlocker[] = [];
  if (!allChecks || allChecks.sha !== github.pr.headSha) {
    everyCheck = "checking";
    checkBlockers.push({ code: "github_all_checks_unobserved" });
  } else {
    if (allChecks.total === 0) checkBlockers.push({ code: "github_head_checks_not_reported" });
    for (const item of allChecks.failed)
      checkBlockers.push({
        code: `${ALL_CHECKS_BLOCKER[item.kind]}_failed`,
        requirement: item.name,
      });
    for (const item of allChecks.pending)
      checkBlockers.push({
        code: `${ALL_CHECKS_BLOCKER[item.kind]}_pending`,
        requirement: item.name,
      });
    everyCheck =
      allChecks.outcome === "blocked"
        ? "blocked"
        : allChecks.outcome === "checking"
          ? "checking"
          : "passed";
  }

  // A dimension that is not passing but has no specific explanation keeps its
  // summary code, which classifies as an unknown state.
  if (
    dimensions.checks !== "passed" &&
    !has((code) => REQUIRED_CHECK_BLOCKER_PREFIXES.some((prefix) => code.startsWith(prefix)))
  )
    blockers.push({ code: "github_checks_not_passed" });
  if (github.threads !== "passed" && !has((code) => code === "github_review_threads_unresolved"))
    blockers.push({ code: "github_threads_not_passed" });
  if (
    mergeability !== "passed" &&
    !has(
      (code) =>
        code === "github_pr_draft" ||
        code.startsWith("github_merge") ||
        code === "github_base_update_required",
    )
  )
    blockers.push({ code: "github_mergeability_not_passed" });

  const outcome = collapseOutcomes([
    dimensions.githubAccess,
    dimensions.identity,
    dimensions.checks,
    everyCheck,
    reviews,
    dimensions.threads,
    dimensions.evidence,
    mergeability,
  ]);
  // A terminal state is only authoritative for the current PR identity: a
  // predecessor epoch's merged/closed PR says nothing about its successor.
  const terminal = dimensions.identity === "passed" ? github.pr.state : "open";
  const state: ReviewReadyEvaluation["state"] =
    terminal === "merged"
      ? "merged"
      : terminal === "closed"
        ? "closed"
        : outcome === "passed"
          ? "review_ready"
          : outcome;
  if (state === "review_ready") return { state, blockers: [] };
  return {
    state,
    blockers: limitReviewReadyBlockers([...blockers, ...checkBlockers]),
  };
}

/**
 * Caps the review-ready blocker list without changing what it decides: the
 * hold reads this list, so a wait or unknown-state blocker must not be cut
 * off behind a long run of failed checks.
 */
function limitReviewReadyBlockers(blockers: PrReadinessBlocker[]): PrReadinessBlocker[] {
  const unique = dedupeBlockers(blockers);
  return unique.length <= MAX_BLOCKERS
    ? unique
    : prioritizeReviewReadyBlockers(unique).slice(0, MAX_BLOCKERS);
}

function evaluateCore(input: PrReadinessEvaluatorInput): EvaluationCore | null {
  const blockers: PrReadinessBlocker[] = [];
  const add = (code: string, requirement?: string) =>
    blockers.push({ code, ...(requirement ? { requirement } : {}) });
  const github = input.github?.payload ?? null;
  const githubIdentity = input.github?.observation ?? null;

  if (!github || !githubIdentity) return null;

  // GitHub access is attested only by a completed authoritative collection,
  // and only while its repository and installation remain available.
  let githubAccess: PrReadinessDimensionOutcome =
    github.githubAccess === "available" ? "passed" : "unknown";
  if (githubAccess !== "passed") add("github_access_unavailable");
  if (!input.repository) {
    githubAccess = "unknown";
    add("github_repository_unavailable");
  } else {
    if (input.repository.archived) {
      githubAccess = "unknown";
      add("github_repository_archived");
    }
    if (input.repository.installationSuspended) {
      githubAccess = "unknown";
      add("github_installation_suspended");
    }
  }

  // Current checkpoint/PR synchronization: the decision binds to the exact
  // canonical PR and accepted checkpoint the session holds right now. A
  // missing/pending identity is unknown (never success); a PR head that
  // differs from the accepted checkpoint is definitively blocked.
  const identityBlockers: PrReadinessBlocker[] = [];
  let identity: PrReadinessDimensionOutcome = "passed";
  const identityLower = (outcome: PrReadinessDimensionOutcome, code: string) => {
    identity = collapseOutcomes([identity, outcome]);
    identityBlockers.push({ code });
  };
  if (!input.epoch) identityLower("unknown", "canonical_pr_missing");
  else if (
    githubIdentity.prEpochId !== input.epoch.id ||
    githubIdentity.prNumber !== input.epoch.prNumber
  )
    identityLower("unknown", "pr_epoch_changed");
  if (!input.syncStatus) identityLower("unknown", "pr_sync_missing");
  else if (input.syncStatus !== "synced") identityLower("checking", "pr_sync_pending");
  if (!input.checkpoint) identityLower("unknown", "checkpoint_missing");
  else if (githubIdentity.checkpointRunId !== input.checkpoint.runId)
    identityLower("unknown", "checkpoint_changed");
  else if (github.pr.headSha !== input.checkpoint.outputSha)
    identityLower("blocked", "pr_head_checkpoint_mismatch");
  if (githubIdentity.policyRevisionId !== input.policyRevisionId)
    identityLower("unknown", "policy_revision_changed");
  if (githubIdentity.artifactReviewRevision !== input.reviewRevision)
    identityLower("unknown", "review_revision_changed");

  // Observation currency mirrors the delivery gate's currentness view: a
  // decision may only be Ready while the refresh queue is clean and the
  // consumed collection is within configured freshness. The review-time
  // display then never shows Ready when the approval gate would reject.
  if (!input.refreshQueueStatus) identityLower("unknown", "github_refresh_missing");
  else if (input.refreshQueueStatus === "pending")
    identityLower("checking", "github_refresh_pending");
  else if (input.refreshQueueStatus === "claimed")
    identityLower("checking", "github_refresh_in_progress");
  else if (input.refreshQueueStatus === "error") identityLower("unknown", "github_refresh_failed");
  const observedAt = Date.parse(githubIdentity.observedAt);
  if (!Number.isFinite(observedAt)) {
    identityLower("unknown", "github_observation_time_unknown");
  } else if (observedAt > Date.now() + 5_000) {
    identityLower("unknown", "github_observation_future");
  } else if (observedAt < Date.now() - input.requirements.freshnessSeconds * 1000) {
    identityLower("unknown", "github_observation_expired");
  }
  blockers.push(...identityBlockers);

  // Required checks: absent or pending is not success.
  const checks = github.checks;
  if (checks !== "passed") add("github_checks_not_passed");

  // GitHub review requirements.
  const reviews = github.reviews;
  if (reviews !== "passed") add("github_reviews_not_passed");

  // Blocking artifact feedback is independent of GitHub threads: open
  // Wallie-side blocking requests hold delivery regardless of revision.
  const githubThreads = github.threads;
  const wallieThreadBlockers: PrReadinessBlocker[] = [];
  if (input.blockingFeedbackCount > 0)
    wallieThreadBlockers.push({ code: "artifact_blocking_feedback_open" });
  const threads = collapseOutcomes(
    wallieThreadBlockers.length ? ["blocked", githubThreads] : [githubThreads],
  );
  if (githubThreads !== "passed") add("github_threads_not_passed");
  blockers.push(...wallieThreadBlockers);

  // Named validation evidence must be an observed harness receipt for the
  // exact accepted commit; markdown assertions never satisfy a requirement.
  let evidence: PrReadinessDimensionOutcome = "passed";
  if (input.requirements.requiredEvidence.length) {
    const evidenceBlockers: PrReadinessBlocker[] = [];
    const records: ValidationEvidenceRecord[] = input.evidence
      ? storedEvidenceRecordsSchema.parse(input.evidence.records)
      : [];
    const results = evaluateValidationEvidence({
      requiredKeys: input.requirements.requiredEvidence,
      commitSha: input.checkpoint?.outputSha ?? "",
      treeSha: input.evidence?.validationTreeSha ?? "",
      records,
      accessibleAssetKeys: input.evidence?.accessibleAssetKeys ?? new Set<string>(),
      visualProofs: input.evidence?.visualProofs ?? NO_RETAINED_VISUAL_PROOFS,
      browserEvidence: input.browserEvidence,
    });
    for (const result of results) {
      if (result.status !== "passed")
        evidenceBlockers.push({
          code: EVIDENCE_BLOCKER_CODE[result.status] ?? "evidence_unavailable",
          requirement: result.key,
        });
    }
    evidence = evidenceBlockers.length ? "blocked" : "passed";
    blockers.push(...evidenceBlockers);
  }

  // Mergeability plus draft state: a draft or unmergeable PR is never Ready.
  const mergeabilityBlockers: PrReadinessBlocker[] = [];
  if (github.pr.draft) mergeabilityBlockers.push({ code: "github_pr_draft" });
  if (github.mergeability !== "passed")
    mergeabilityBlockers.push({ code: "github_mergeability_not_passed" });
  const mergeability = collapseOutcomes([
    github.mergeability,
    mergeabilityBlockers.length ? "blocked" : "passed",
  ]);
  blockers.push(...mergeabilityBlockers);

  const dimensions: PrReadinessEvaluation["dimensions"] = {
    githubAccess,
    identity,
    checks,
    reviews,
    threads,
    evidence,
    mergeability,
  };

  return {
    github,
    allChecks: input.github?.allChecks ?? null,
    dimensions,
    blockers: dedupeBlockers([...blockers, ...github.blockers]),
  };
}

// --- Loading + recording (service) ---

type SessionPolicyRow = {
  pipeline_id: string;
  workspace_id: string;
  policy_revision_id: string;
  requirements: DeliveryRequirements;
};

export type PrReadinessArtifactBlockingTarget = {
  threadId: string;
  artifactId: string;
  artifactVersion: number;
  stageSlug: string;
};

type LoadedPrReadinessInput = {
  policy: SessionPolicyRow;
  /** The active hold's window, for the automated-review quiet period. */
  holdWindow: { startedAt: string | null; deadlineAt: string | null };
  input: PrReadinessEvaluatorInput;
  session: { archived_at: string | null };
  observationRow: {
    id: string;
    source: string;
    payload: Json;
    observed_at: string;
  } | null;
  observationDetail: GitHubObservationDetailPayload | null;
  refreshQueue: {
    status: string | null;
    last_error_code: string | null;
    updated_at: string | null;
  } | null;
  epoch: {
    id: string;
    pr_number: number | null;
    pr_url: string | null;
  } | null;
  repository: {
    id: string;
    full_name: string;
    html_url: string;
    repo_id: number;
    is_archived: boolean;
    github_installation_id: string;
  } | null;
  installation: { id: string; suspended: boolean } | null;
  evidenceRow: {
    run_id: string;
    commit_sha: string;
    validation_tree_sha: string;
    records: Json;
    created_at: string;
  } | null;
  evidenceAssets: Array<{
    id: string;
    evidence_key: string;
    kind: string;
    required: boolean;
    size_bytes: number;
  }>;
  accessibleAssetKeys: ReadonlySet<string>;
  visualProofs: RetainedVisualProofs;
  artifactBlockingTarget: PrReadinessArtifactBlockingTarget | null;
  reviewHold: PrReviewHoldDetail | null;
  /** Whether the current stage is the final one. False unless the caller asked for it. */
  finalStage: boolean;
};

const READINESS_SESSION_FIELDS =
  "id, workspace_id, pipeline_id, artifact_review_revision, current_stage_id, current_artifact_id, archived_at, execute_pinned_definition, pinned_delivery_policy_revision_id, factory_definition_revision_id";

type ReadinessSession = Pick<
  Tables<"sessions">,
  | "id"
  | "workspace_id"
  | "pipeline_id"
  | "artifact_review_revision"
  | "current_stage_id"
  | "current_artifact_id"
  | "archived_at"
  | "execute_pinned_definition"
  | "pinned_delivery_policy_revision_id"
  | "factory_definition_revision_id"
>;

/** The delivery policy revision that governs the session, or null when it has none. */
async function loadPolicyRevisionId(
  admin: AdminClient,
  session: ReadinessSession,
): Promise<string | null> {
  if (session.execute_pinned_definition) return session.pinned_delivery_policy_revision_id;
  const { data: policy, error } = await admin
    .from("delivery_policies")
    .select("current_revision_id")
    .eq("workspace_id", session.workspace_id)
    .eq("pipeline_id", session.pipeline_id)
    .maybeSingle();
  if (error) throw new Error("Delivery policy is unavailable.");
  return policy?.current_revision_id ?? null;
}

/** The all-checks summary, or null when absent or malformed (never read as green). */
function readAllChecksObservation(payload: Json): AllChecksObservation | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const parsed = allChecksObservationSchema.safeParse(payload.allChecks);
  return parsed.success ? parsed.data : null;
}

/**
 * The repository and its GitHub installation. Failures are returned, not thrown,
 * so the caller reports an evidence failure ahead of them whichever ends first.
 */
async function readRepositoryAvailability(admin: AdminClient, repositoryId: string | null) {
  const none = { data: null, error: null };
  const repositoryResult = repositoryId
    ? await admin
        .from("github_repositories")
        .select(
          "id, full_name, html_url, repo_id, is_archived, github_installation_id, workspace_id",
        )
        .eq("id", repositoryId)
        .maybeSingle()
    : none;
  const installationId = repositoryResult.data?.github_installation_id;
  const installationResult = installationId
    ? await admin
        .from("github_installations")
        .select("id, suspended")
        .eq("id", installationId)
        .maybeSingle()
    : none;
  return { repositoryResult, installationResult };
}

/**
 * Load everything one evaluation reads. The session is read once and first, so
 * its review revision is never newer than the threads it is evaluated with.
 * Later reads run together; errors are still checked in a fixed order.
 */
async function loadEvaluatorInput(
  admin: AdminClient,
  sessionId: string,
  options: { finalStage: boolean },
): Promise<LoadedPrReadinessInput | null> {
  const { data: session, error: sessionError } = await admin
    .from("sessions")
    .select(READINESS_SESSION_FIELDS)
    .eq("id", sessionId)
    .maybeSingle();
  if (sessionError) throw new Error("Delivery session is unavailable.");
  if (!session) return null;
  const revisionId = await loadPolicyRevisionId(admin, session);
  if (!revisionId) return null;

  const [revisionResult, syncResult, headResult, queueResult, blockingResult] = await Promise.all([
    admin
      .from("delivery_policy_revisions")
      .select("id, workspace_id, pipeline_id, requirements")
      .eq("id", revisionId)
      .eq("workspace_id", session.workspace_id)
      .eq("pipeline_id", session.pipeline_id)
      .maybeSingle(),
    admin
      .from("session_pr_sync")
      .select(
        "status, current_epoch_id, review_hold_artifact_id, review_hold_started_at, review_hold_deadline_at, review_hold_observed_at, review_hold_released_at, review_hold_outcome, review_hold_blockers",
      )
      .eq("session_id", sessionId)
      .maybeSingle(),
    admin
      .from("session_git_heads")
      .select("checkpoint_run_id")
      .eq("session_id", sessionId)
      .maybeSingle(),
    admin
      .from("session_pr_refresh_queue")
      .select("status, last_observation_id, last_error_code, updated_at")
      .eq("session_id", sessionId)
      .maybeSingle(),
    admin
      .from("artifact_review_threads")
      .select("id, artifact_id, artifact_version, stage_slug", { count: "exact" })
      .eq("workspace_id", session.workspace_id)
      .eq("session_id", sessionId)
      .eq("kind", "blocking")
      .eq("status", "open")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(1),
  ]);
  if (revisionResult.error || !revisionResult.data)
    throw new Error("Delivery policy is unsupported.");
  const requirements = deliveryRequirementsSchema.safeParse(revisionResult.data.requirements);
  if (!requirements.success) throw new Error("Delivery policy is unsupported.");
  const policy: SessionPolicyRow = {
    pipeline_id: session.pipeline_id,
    workspace_id: session.workspace_id,
    policy_revision_id: revisionResult.data.id,
    requirements: requirements.data,
  };
  if (syncResult.error || headResult.error || queueResult.error || blockingResult.error)
    throw new Error("PR delivery state is unavailable.");

  // Only code delivery has a final stage to gate. The lookup runs beside the
  // rest, but a failure surfaces only after every other read has succeeded.
  const finalStage =
    options.finalStage && policy.requirements.deliveryMode === "code"
      ? currentStageIsFinal(admin, session)
      : Promise.resolve(false);
  finalStage.catch(() => {});

  const [epochResult, checkpointResult, githubResult] = await Promise.all([
    syncResult.data?.current_epoch_id
      ? admin
          .from("session_pr_epochs")
          .select("id, pr_number, pr_url, repository_id")
          .eq("id", syncResult.data.current_epoch_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null as null }),
    headResult.data?.checkpoint_run_id
      ? admin
          .from("session_git_checkpoints")
          .select(
            "workspace_id, session_id, run_id, job_id, attempt_count, repository_id, output_sha",
          )
          .eq("workspace_id", policy.workspace_id)
          .eq("session_id", sessionId)
          .eq("run_id", headResult.data.checkpoint_run_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null as null }),
    queueResult.data?.last_observation_id
      ? admin
          .from("session_pr_verification_observations")
          .select(
            "id, workspace_id, session_id, policy_revision_id, repository_id, repository_full_name, pr_epoch_id, pr_number, head_sha, base_sha, checkpoint_run_id, artifact_review_revision, source, payload, observed_at, created_at",
          )
          .eq("id", queueResult.data.last_observation_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null as null }),
  ]);
  if (epochResult.error || checkpointResult.error || githubResult.error)
    throw new Error("PR delivery identity is unavailable.");

  const checkpoint = checkpointResult.data;
  const githubObservation =
    githubResult.data && githubResult.data.source === "github" ? githubResult.data : null;
  const githubPayload = githubObservation
    ? githubObservationPayloadSchema.safeParse(githubObservation.payload)
    : null;
  const githubDetailPayload = githubObservation
    ? githubObservationDetailPayloadSchema.safeParse(githubObservation.payload)
    : null;
  const allChecksPayload = githubObservation
    ? readAllChecksObservation(githubObservation.payload)
    : null;

  // Repository/installation availability for the consumed observation, mirroring
  // the currentness view. A missing repository row is unavailable, not neutral.
  const repositoryId = githubObservation?.repository_id ?? epochResult.data?.repository_id ?? null;
  const [
    { evidenceRow, evidence, accessibleAssetKeys, visualProofs, evidenceAssets, browserEvidence },
    { repositoryResult, installationResult },
  ] = await Promise.all([
    readRetainedRunValidationEvidence({
      admin,
      checkpoint,
      requiredKeys: policy.requirements.requiredEvidence,
    }),
    readRepositoryAvailability(admin, repositoryId),
  ]);
  if (repositoryResult.error) throw new Error("PR delivery repository is unavailable.");
  if (installationResult.error) throw new Error("PR delivery installation is unavailable.");
  const repositoryRow = repositoryResult.data;
  const installationRow = installationResult.data;
  const repository =
    repositoryRow && repositoryRow.workspace_id === policy.workspace_id
      ? {
          archived: repositoryRow.is_archived ?? false,
          installationSuspended: installationRow ? installationRow.suspended : true,
        }
      : null;

  return {
    policy,
    holdWindow: {
      startedAt: syncResult.data?.review_hold_started_at ?? null,
      deadlineAt: syncResult.data?.review_hold_deadline_at ?? null,
    },
    input: {
      requirements: policy.requirements,
      github:
        githubObservation && githubPayload?.success
          ? {
              observation: {
                id: githubObservation.id,
                policyRevisionId: githubObservation.policy_revision_id,
                repositoryId: githubObservation.repository_id ?? "",
                repositoryFullName: githubObservation.repository_full_name ?? "",
                prEpochId: githubObservation.pr_epoch_id ?? "",
                prNumber: githubObservation.pr_number ?? 0,
                headSha: githubObservation.head_sha ?? "",
                baseSha: githubObservation.base_sha ?? "",
                checkpointRunId: githubObservation.checkpoint_run_id ?? "",
                artifactReviewRevision: githubObservation.artifact_review_revision,
                observedAt: githubObservation.observed_at,
              },
              payload: githubPayload.data,
              allChecks: allChecksPayload,
            }
          : null,
      refreshQueueStatus: (queueResult.data?.status ??
        null) as PrReadinessEvaluatorInput["refreshQueueStatus"],
      repository,
      checkpoint: checkpoint
        ? { runId: checkpoint.run_id, outputSha: checkpoint.output_sha }
        : null,
      epoch: epochResult.data
        ? {
            id: epochResult.data.id,
            prNumber: epochResult.data.pr_number ?? 0,
          }
        : null,
      syncStatus: syncResult.data?.status ?? null,
      policyRevisionId: policy.policy_revision_id,
      reviewRevision: session.artifact_review_revision,
      evidence,
      browserEvidence,
      blockingFeedbackCount: blockingResult.count ?? 0,
    },
    session: { archived_at: session.archived_at ?? null },
    observationRow: githubObservation
      ? {
          id: githubObservation.id,
          source: githubObservation.source,
          payload: githubObservation.payload,
          observed_at: githubObservation.observed_at,
        }
      : null,
    observationDetail: githubDetailPayload?.success ? githubDetailPayload.data : null,
    refreshQueue: queueResult.data
      ? {
          status: queueResult.data.status ?? null,
          last_error_code: queueResult.data.last_error_code ?? null,
          updated_at: queueResult.data.updated_at ?? null,
        }
      : null,
    epoch: epochResult.data
      ? {
          id: epochResult.data.id,
          pr_number: epochResult.data.pr_number ?? null,
          pr_url: epochResult.data.pr_url ?? null,
        }
      : null,
    repository: repositoryRow
      ? {
          id: repositoryRow.id,
          full_name: repositoryRow.full_name,
          html_url: repositoryRow.html_url,
          repo_id: repositoryRow.repo_id,
          is_archived: repositoryRow.is_archived ?? false,
          github_installation_id: repositoryRow.github_installation_id,
        }
      : null,
    installation: installationRow,
    evidenceRow: evidenceRow
      ? {
          run_id: evidenceRow.run_id,
          commit_sha: evidenceRow.commit_sha,
          validation_tree_sha: evidenceRow.validation_tree_sha,
          records: evidenceRow.records,
          created_at: evidenceRow.created_at,
        }
      : null,
    evidenceAssets,
    accessibleAssetKeys,
    visualProofs,
    reviewHold: presentReviewHold(syncResult.data ?? null, session.current_artifact_id ?? null),
    artifactBlockingTarget: blockingResult.data?.[0]
      ? {
          threadId: blockingResult.data[0].id,
          artifactId: blockingResult.data[0].artifact_id,
          artifactVersion: blockingResult.data[0].artifact_version,
          stageSlug: blockingResult.data[0].stage_slug,
        }
      : null,
    finalStage: await finalStage,
  };
}

function readinessPayload(input: PrReadinessEvaluatorInput, evaluation: PrReadinessEvaluation) {
  const github = input.github?.observation;
  return {
    version: 1,
    githubAccess: evaluation.dimensions.githubAccess === "passed" ? "available" : "unavailable",
    checks: evaluation.dimensions.checks,
    reviews: evaluation.dimensions.reviews,
    evidence: evaluation.dimensions.evidence,
    threads: evaluation.dimensions.threads,
    mergeability: evaluation.dimensions.mergeability,
    identity: github
      ? {
          repositoryId: github.repositoryId,
          repositoryFullName: github.repositoryFullName,
          prEpochId: github.prEpochId,
          prNumber: github.prNumber,
          headSha: github.headSha,
          baseSha: github.baseSha,
          checkpointRunId: github.checkpointRunId,
          policyRevisionId: github.policyRevisionId,
          artifactReviewRevision: github.artifactReviewRevision,
        }
      : null,
    sourceObservationId: github?.id ?? null,
    summary: evaluation.summary,
  };
}

/** Persist an immutable decision bound to the observed canonical identity. */
export async function recordPrReadinessDecision(
  admin: AdminClient,
  sessionId: string,
  workspaceId: string,
  input: PrReadinessEvaluatorInput,
  evaluation: PrReadinessEvaluation,
): Promise<PrReadinessEvaluation> {
  const github = input.github?.observation;
  if (!github) return evaluation; // Code observations require complete identity.
  const payload = readinessPayload(input, evaluation) as unknown as Json;
  const { data: observation, error: observationError } = await admin.rpc(
    "record_pr_verification_observation",
    {
      p_workspace_id: workspaceId,
      p_session_id: sessionId,
      p_policy_revision_id: github.policyRevisionId,
      p_repository_id: github.repositoryId,
      p_repository_full_name: github.repositoryFullName,
      p_pr_epoch_id: github.prEpochId,
      p_pr_number: github.prNumber,
      p_head_sha: github.headSha,
      p_base_sha: github.baseSha,
      p_checkpoint_run_id: github.checkpointRunId,
      p_artifact_review_revision: github.artifactReviewRevision,
      p_source: "readiness",
      p_payload: payload,
      p_observed_at: new Date().toISOString(),
    },
  );
  if (observationError) throw new Error("PR readiness observation could not be recorded.");
  const { error: resultError } = await admin.rpc("record_pr_verification_result", {
    p_observation_id: (observation as { id: string }).id,
    p_state: evaluation.state,
    p_blockers: evaluation.blockers as unknown as Json,
  });
  if (resultError) throw new Error("PR readiness decision could not be recorded.");
  return evaluation;
}

/** True when the session's current stage is its final selected stage: only final approval delivers. */
async function currentStageIsFinal(
  admin: AdminClient,
  session: ReadinessSession,
): Promise<boolean> {
  if (session.execute_pinned_definition) {
    const definition = await loadPinnedFactoryExecution(admin, session);
    return definition?.stages.at(-1)?.id === session.current_stage_id;
  }
  const { data: selection, error: selectionError } = await admin
    .from("session_selected_stages")
    .select("stage_id")
    .eq("session_id", session.id)
    .limit(200);
  if (selectionError)
    throw new Error("The session's selected stages are unavailable.", { cause: selectionError });
  if (!selection?.length) return false;
  const { data: stages, error: stagesError } = await admin
    .from("pipeline_stages")
    .select("id, position")
    .eq("pipeline_id", session.pipeline_id)
    .in(
      "id",
      selection.map((row) => row.stage_id),
    );
  if (stagesError)
    throw new Error("The session's pipeline stages are unavailable.", { cause: stagesError });
  const current = stages.find((stage) => stage.id === session.current_stage_id);
  if (!current) return false;
  return stages.every((stage) => stage.position <= current.position);
}

export type PrReadinessCheckStatus =
  | "passed"
  | "pending"
  | "failed"
  | "missing"
  | "stale"
  | "unknown";

export type PrReadinessCheckDetail = {
  context: string;
  appId: number | null;
  sources: Array<"policy" | "ruleset" | "branch_protection">;
  status: PrReadinessCheckStatus;
};

export type PrReadinessEvidenceAssetDetail = {
  id: string;
  key: string;
  kind: "report" | "screenshot" | "preview" | "log";
  required: boolean;
  sizeBytes: number;
  downloadUrl: string;
};

export type PrReadinessDetails = {
  requirements: DeliveryRequirements;
  policyRevisionId: string;
  finalStage: boolean;
  approvalGated: boolean;
  evaluation: PrReadinessEvaluation;
  observationStale: boolean;
  pr: {
    repositoryFullName: string | null;
    repositoryUrl: string | null;
    number: number | null;
    url: string | null;
    state: "open" | "closed" | "merged" | null;
    draft: boolean | null;
    headSha: string | null;
    baseSha: string | null;
    observedAt: string | null;
  } | null;
  checks: PrReadinessCheckDetail[];
  review: {
    decision: string | null;
    currentHeadApprovals: number;
    minimumApprovals: number;
    codeOwnersRequired: boolean;
    requireResolvedThreads: boolean;
    unresolvedThreads: number;
    mergeStateStatus: string | null;
    protection: "verified" | "unknown";
  } | null;
  evidence: {
    runId: string | null;
    commitSha: string | null;
    validationTreeSha: string | null;
    createdAt: string | null;
    required: Array<{
      key: string;
      status: "passed" | "missing" | "stale" | "failed" | "unavailable";
    }>;
    records: StoredEvidenceRecord[];
    assets: PrReadinessEvidenceAssetDetail[];
  } | null;
  artifactBlockingCount: number;
  artifactBlockingTarget: PrReadinessArtifactBlockingTarget | null;
  refresh: {
    status: "current" | "pending" | "claimed" | "error" | null;
    lastErrorCode: string | null;
    updatedAt: string | null;
    canRefresh: boolean;
  };
  sourceObservationId: string | null;
  /** The review-ready hold on the current pending review gate, if one ran. */
  reviewHold: PrReviewHoldDetail | null;
};

export type PrReviewHoldOutcome =
  | "review_ready"
  | "not_waiting"
  | "timed_out"
  | "fail_open"
  | "canceled"
  | "repair_started"
  | "repair_skipped"
  | "released_by_member";

export type PrReviewHoldBlocker = ClassifiedReviewReadyBlocker & {
  /** Recorded when review opened and no longer reported on the current head. */
  resolved: boolean;
};

export type PrReviewHoldDetail = {
  status: "held" | "released";
  startedAt: string;
  deadlineAt: string;
  observedAt: string | null;
  releasedAt: string | null;
  outcome: PrReviewHoldOutcome | null;
  blockers: PrReviewHoldBlocker[];
};

const REVIEW_HOLD_OUTCOMES: ReadonlySet<string> = new Set<PrReviewHoldOutcome>([
  "review_ready",
  "not_waiting",
  "timed_out",
  "fail_open",
  "canceled",
  "repair_started",
  "repair_skipped",
  "released_by_member",
]);

const storedHoldBlockersSchema = z
  .array(
    z
      .object({
        code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
        class: z.enum(["wait", "repairable", "human_only"]),
        requirement: z.string().min(1).max(200).optional(),
      })
      .strip(),
  )
  .max(64);

type ReviewHoldRow = {
  review_hold_artifact_id: string | null;
  review_hold_started_at: string | null;
  review_hold_deadline_at: string | null;
  review_hold_observed_at: string | null;
  review_hold_released_at: string | null;
  review_hold_outcome: string | null;
  review_hold_blockers: Json;
};

/**
 * Present a stored hold record for the session's current artifact. A released
 * record outlives its gate, so a later artifact that was never held (or whose
 * gate did not replace the record) never shows another artifact's hold.
 * Malformed blockers are dropped, never trusted.
 */
export function presentReviewHold(
  row: ReviewHoldRow | null,
  currentArtifactId: string | null,
): PrReviewHoldDetail | null {
  if (!row?.review_hold_started_at || !row.review_hold_deadline_at) return null;
  if (!currentArtifactId || row.review_hold_artifact_id !== currentArtifactId) return null;
  const blockers = storedHoldBlockersSchema.safeParse(row.review_hold_blockers);
  const outcome =
    row.review_hold_outcome && REVIEW_HOLD_OUTCOMES.has(row.review_hold_outcome)
      ? (row.review_hold_outcome as PrReviewHoldOutcome)
      : null;
  return {
    status: row.review_hold_released_at ? "released" : "held",
    startedAt: row.review_hold_started_at,
    deadlineAt: row.review_hold_deadline_at,
    observedAt: row.review_hold_observed_at,
    releasedAt: row.review_hold_released_at,
    outcome,
    blockers: blockers.success
      ? blockers.data.map((blocker) => ({
          code: blocker.code,
          ...(blocker.requirement ? { requirement: blocker.requirement } : {}),
          class: blocker.class as ReviewReadyBlockerClass,
          resolved: false,
        }))
      : [],
  };
}

/** Evaluations that say nothing about the current head's checks. */
const HEAD_UNOBSERVED_CODES = new Set([
  "github_observation_missing",
  "github_all_checks_unobserved",
]);

/**
 * A released hold keeps the blockers recorded when review opened. Mark the
 * ones the current evaluation no longer reports, so the review surface never
 * presents a check that has since finished as still running. Nothing is marked
 * while the evaluation cannot speak for the current head or its list is cut
 * off, and blockers no evaluation reports are never marked.
 */
export function markResolvedReviewHoldBlockers(
  hold: PrReviewHoldDetail | null,
  current: ReviewReadyEvaluation,
): PrReviewHoldDetail | null {
  if (!hold || hold.status !== "released") return hold;
  if (
    current.blockers.length >= MAX_BLOCKERS ||
    current.blockers.some((blocker) => HEAD_UNOBSERVED_CODES.has(blocker.code))
  )
    return hold;
  const key = (blocker: PrReadinessBlocker) => `${blocker.code}:${blocker.requirement ?? ""}`;
  const open = new Set(current.blockers.map(key));
  return {
    ...hold,
    blockers: hold.blockers.map((blocker) => ({
      ...blocker,
      resolved: reviewReadyBlockerIsEvaluated(blocker.code) && !open.has(key(blocker)),
    })),
  };
}

function safeHttpsUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

const CHECK_BLOCKER_STATUS: Array<{
  code: string;
  status: PrReadinessCheckStatus;
}> = [
  { code: "github_required_check_failed", status: "failed" },
  { code: "github_required_status_failed", status: "failed" },
  { code: "github_actions_event_ineligible", status: "failed" },
  { code: "github_required_check_missing", status: "missing" },
  { code: "github_required_check_stale", status: "stale" },
  { code: "github_required_status_stale", status: "stale" },
  { code: "github_required_check_pending", status: "pending" },
  { code: "github_required_status_pending", status: "pending" },
  { code: "github_required_check_source_unknown", status: "unknown" },
  { code: "github_required_status_source_unknown", status: "unknown" },
  { code: "github_actions_provenance_unknown", status: "unknown" },
];

const CHECK_STATUS_RANK: Record<PrReadinessCheckStatus, number> = {
  passed: 0,
  pending: 1,
  unknown: 2,
  stale: 3,
  missing: 4,
  failed: 5,
};

function checkStatusFromBlockers(
  blockers: PrReadinessBlocker[],
  context: string,
  checksDimension: PrReadinessDimensionOutcome,
): PrReadinessCheckStatus {
  const matching = blockers.filter((blocker) => blocker.requirement === context);
  let status: PrReadinessCheckStatus =
    matching.length || checksDimension === "passed" ? "passed" : "unknown";
  for (const blocker of matching) {
    const mapped = CHECK_BLOCKER_STATUS.find((entry) => entry.code === blocker.code)?.status;
    if (mapped && CHECK_STATUS_RANK[mapped] > CHECK_STATUS_RANK[status]) status = mapped;
  }
  return status;
}

function summarizeChecks(
  detail: GitHubObservationDetailPayload | null,
  requirements: DeliveryRequirements,
  evaluation: PrReadinessEvaluation,
  observationStale: boolean,
): PrReadinessCheckDetail[] {
  const raw =
    detail?.requiredChecks ??
    requirements.requiredChecks.map((context) => ({
      context,
      appId: null,
      source: "policy" as const,
    }));
  const byContext = new Map<string, PrReadinessCheckDetail>();
  for (const check of raw) {
    const existing = byContext.get(check.context);
    if (existing) {
      if (!existing.sources.includes(check.source)) existing.sources.push(check.source);
      if (existing.appId !== check.appId) existing.appId = null;
      continue;
    }
    byContext.set(check.context, {
      context: check.context,
      appId: check.appId,
      sources: [check.source],
      status: observationStale
        ? "unknown"
        : checkStatusFromBlockers(evaluation.blockers, check.context, evaluation.dimensions.checks),
    });
  }
  return [...byContext.values()].slice(0, 100);
}

/**
 * Live display detail for the review surface. It reuses the exact evaluator
 * input, so the panel never derives a different readiness state than the gate.
 */
export async function loadSessionPrReadinessDetails(
  admin: AdminClient,
  sessionId: string,
): Promise<PrReadinessDetails | null> {
  const loaded = await loadEvaluatorInput(admin, sessionId, { finalStage: true });
  if (!loaded) return null;
  const evaluated = evaluatePrReadiness(loaded.input);
  const { finalStage } = loaded;
  const requirements = loaded.policy.requirements;
  const observation = loaded.input.github?.observation ?? null;
  // The refresh queue retains the previous observation until a successor PR
  // collection succeeds. Never present that predecessor's identity, state, or
  // detail as the current canonical PR.
  const observationMatchesEpoch = Boolean(
    observation && loaded.epoch && observation.prEpochId === loaded.epoch.id,
  );
  const observationStale = Boolean(observation) && !observationMatchesEpoch;
  // A predecessor's merged/closed state is not terminal for the successor PR.
  const evaluation: PrReadinessEvaluation = observationStale
    ? { ...evaluated, state: "unknown" }
    : evaluated;
  const currentObservation = observationMatchesEpoch ? observation : null;
  const detail = observationMatchesEpoch ? loaded.observationDetail : null;
  const prNumber = loaded.epoch?.pr_number ?? currentObservation?.prNumber ?? null;
  const repositoryFullName =
    loaded.repository?.full_name ?? currentObservation?.repositoryFullName ?? null;
  const pr =
    repositoryFullName || loaded.repository || loaded.epoch?.pr_url || prNumber
      ? {
          repositoryFullName,
          repositoryUrl: safeHttpsUrl(loaded.repository?.html_url),
          number: prNumber,
          url: safeHttpsUrl(loaded.epoch?.pr_url),
          state: detail?.pr.state ?? null,
          draft: detail?.pr.draft ?? null,
          headSha: currentObservation?.headSha ?? null,
          baseSha: currentObservation?.baseSha ?? null,
          observedAt: currentObservation?.observedAt ?? null,
        }
      : null;
  const review = detail?.reviewEvidence
    ? {
        decision: detail.reviewEvidence.decision,
        currentHeadApprovals: detail.reviewEvidence.currentHeadApprovals,
        minimumApprovals: detail.branchRules?.minimumApprovals ?? requirements.minimumApprovals,
        codeOwnersRequired:
          detail.branchRules?.codeOwnersRequired ?? requirements.requireCodeOwnerReview,
        requireResolvedThreads:
          detail.branchRules?.requireResolvedThreads ?? requirements.requireResolvedThreads,
        unresolvedThreads: detail.reviewEvidence.unresolvedThreads.filter(
          (thread) => !thread.isResolved,
        ).length,
        mergeStateStatus: detail.reviewEvidence.mergeStateStatus,
        protection: detail.protection,
      }
    : null;
  const parsedRecords = loaded.evidenceRow
    ? storedEvidenceRecordsSchema.safeParse(loaded.evidenceRow.records)
    : null;
  const records = parsedRecords?.success ? parsedRecords.data : [];
  const requiredEvidence = evaluateValidationEvidence({
    requiredKeys: requirements.requiredEvidence,
    commitSha: loaded.input.checkpoint?.outputSha ?? "",
    treeSha: loaded.evidenceRow?.validation_tree_sha ?? "",
    records: loaded.input.evidence?.records ?? [],
    accessibleAssetKeys: loaded.accessibleAssetKeys,
    visualProofs: loaded.visualProofs,
    browserEvidence: loaded.input.browserEvidence,
  });
  const evidence = {
    runId: loaded.evidenceRow?.run_id ?? null,
    commitSha: loaded.evidenceRow?.commit_sha ?? null,
    validationTreeSha: loaded.evidenceRow?.validation_tree_sha ?? null,
    createdAt: loaded.evidenceRow?.created_at ?? null,
    required: requiredEvidence,
    records,
    assets: loaded.evidenceAssets.map((asset) => ({
      id: asset.id,
      key: asset.evidence_key,
      kind: asset.kind as PrReadinessEvidenceAssetDetail["kind"],
      required: asset.required,
      sizeBytes: asset.size_bytes,
      downloadUrl: `/api/sessions/${sessionId}/validation-evidence/assets/${asset.id}`,
    })),
  };
  return {
    requirements,
    policyRevisionId: loaded.policy.policy_revision_id,
    finalStage,
    approvalGated:
      finalStage &&
      requirements.deliveryMode === "code" &&
      requirements.requireArtifactApprovalForDelivery,
    evaluation,
    observationStale,
    pr,
    checks: summarizeChecks(detail, requirements, evaluation, observationStale),
    review,
    evidence,
    artifactBlockingCount: loaded.input.blockingFeedbackCount,
    artifactBlockingTarget: loaded.artifactBlockingTarget,
    refresh: {
      status: (loaded.refreshQueue?.status ?? null) as PrReadinessDetails["refresh"]["status"],
      lastErrorCode: loaded.refreshQueue?.last_error_code ?? null,
      updatedAt: loaded.refreshQueue?.updated_at ?? null,
      canRefresh:
        requirements.deliveryMode === "code" &&
        Boolean(loaded.epoch?.pr_number) &&
        Boolean(loaded.repository) &&
        !loaded.session.archived_at &&
        !loaded.repository?.is_archived &&
        Boolean(loaded.installation && !loaded.installation.suspended),
    },
    sourceObservationId: observationMatchesEpoch ? (loaded.observationRow?.id ?? null) : null,
    reviewHold: markResolvedReviewHoldBlockers(
      loaded.reviewHold,
      evaluateReviewReadiness(loaded.input),
    ),
  };
}

export type SessionReviewReadiness = {
  requirements: DeliveryRequirements;
  evaluation: ReviewReadyEvaluation;
  /** The GitHub observation the evaluation consumed; a review-ready release is bound to it. */
  sourceObservationId: string | null;
  /** The consumed observation's unresolved review threads, when it describes them. */
  reviewThreads?: ObservedReviewThreads | null;
  holdWindow?: { startedAt: string | null; deadlineAt: string | null };
};

/**
 * Review-ready for one session, from the same loader and stored observation as
 * readiness. Null when the session has no delivery policy. Never records.
 */
export async function evaluateSessionReviewReadiness(
  admin: AdminClient,
  sessionId: string,
): Promise<SessionReviewReadiness | null> {
  const loaded = await loadEvaluatorInput(admin, sessionId, { finalStage: false });
  if (!loaded) return null;
  return {
    requirements: loaded.policy.requirements,
    evaluation: evaluateReviewReadiness(loaded.input),
    sourceObservationId: loaded.input.github?.observation.id ?? null,
    // Only an observation the evaluator consumed (current source, parsed) counts.
    reviewThreads:
      loaded.input.github && loaded.observationRow
        ? readObservedReviewThreads(loaded.observationRow.payload)
        : null,
    holdWindow: loaded.holdWindow,
  };
}

export type SessionPrReadinessOutcome = {
  policy: SessionPolicyRow;
  evaluation: PrReadinessEvaluation;
  finalStage: boolean;
  recorded: boolean;
};

/**
 * Evaluate one session now and persist the decision. The approval path calls
 * this just before `approve_session_stage`, so the gate validates a decision
 * bound to the exact current identity rather than a possibly stale one.
 */
export async function evaluateSessionPrReadiness(
  admin: AdminClient,
  sessionId: string,
  options: { record?: boolean } = {},
): Promise<SessionPrReadinessOutcome | null> {
  const loaded = await loadEvaluatorInput(admin, sessionId, { finalStage: true });
  if (!loaded) return null;
  const { policy, input, finalStage } = loaded;
  const evaluation = evaluatePrReadiness(input);
  const record = options.record ?? true;
  // Analysis delivery is explicitly not applicable and never synthesizes a
  // PR. Mid-pipeline approval does not deliver, so only final-stage code
  // sessions persist decisions; the gate itself re-validates currentness.
  if (!finalStage || !record || !input.github) {
    return { policy, evaluation, finalStage, recorded: false };
  }
  await recordPrReadinessDecision(admin, sessionId, policy.workspace_id, input, evaluation);
  return { policy, evaluation, finalStage, recorded: true };
}

/** Keep already-current decisions fresh for display; re-record only when the GitHub observation advanced. */
async function shouldRecordFreshDecision(admin: AdminClient, sessionId: string): Promise<boolean> {
  const { data: latest, error } = await admin
    .from("session_pr_verification_observations")
    .select("id, created_at, source")
    .eq("session_id", sessionId)
    .eq("source", "readiness")
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw new Error("PR readiness history is unavailable.");
  if (!latest?.length) return true;
  const { data: queue, error: queueError } = await admin
    .from("session_pr_refresh_queue")
    .select("last_observation_id, status")
    .eq("session_id", sessionId)
    .maybeSingle();
  if (queueError) throw new Error("PR refresh queue is unavailable.");
  if (queue?.status !== "current" || !queue.last_observation_id) return false;
  const { data: github, error: githubError } = await admin
    .from("session_pr_verification_observations")
    .select("id, created_at")
    .eq("id", queue.last_observation_id)
    .maybeSingle();
  if (githubError) throw new Error("PR readiness history is unavailable.");
  return Boolean(github && latest[0].created_at <= github.created_at);
}

/**
 * Worker-side readiness drain. Bounded batch of active sessions with a
 * completed GitHub observation. Archived sessions are excluded before the
 * batch limit — their queue rows stay `current` forever with old
 * `updated_at`, so they would permanently occupy the batch and starve active
 * sessions. Already-consumed work (the latest GitHub observation has a newer
 * readiness decision) is skipped without occupying an evaluation slot, so
 * completed history cannot starve active sessions either.
 */
export async function reconcilePrReadiness(
  admin: AdminClient | undefined,
  options: {
    workspaceId?: string;
    limit?: number;
    input?: Record<string, string | undefined>;
  } = {},
): Promise<{ evaluated: number; recorded: number; failed: number }> {
  const client = admin ?? createSupabaseAdminClient(options.input);
  const limit = Math.min(Math.max(options.limit ?? 10, 1), 20);
  const result = { evaluated: 0, recorded: 0, failed: 0 };
  // Scan a multiple of the evaluation budget so consumed rows can be skipped
  // without shrinking the actual batch of fresh decisions below the limit.
  const { data: queueRows, error } = await client
    .from("session_pr_refresh_queue")
    .select(
      "session_id, workspace_id, status, last_observation_id, session:sessions!inner(archived_at)",
    )
    .eq("status", "current")
    .not("last_observation_id", "is", null)
    .is("session.archived_at", null)
    .order("updated_at", { ascending: true })
    .limit(limit * 3);
  if (error) throw new Error("PR refresh queue is unavailable.");
  for (const row of queueRows ?? []) {
    if (result.evaluated >= limit) break;
    if (options.workspaceId && row.workspace_id !== options.workspaceId) continue;
    if (!row.last_observation_id) continue;
    try {
      // Only fresh, unconsumed work is evaluated; a skipped row never
      // occupies the batch.
      if (!(await shouldRecordFreshDecision(client, row.session_id))) continue;
      const outcome = await evaluateSessionPrReadiness(client, row.session_id, {
        record: true,
      });
      result.evaluated++;
      if (outcome?.recorded) result.recorded++;
    } catch {
      // A failed evaluation leaves the previous decision; currentness and the
      // delivery gate still fail closed without this decision.
      result.failed++;
    }
  }
  return result;
}

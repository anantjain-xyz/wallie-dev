import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { deliveryRequirementsSchema } from "@/lib/delivery-policy/contracts";
import { resetPinnedFactoryExecutionCacheForTests } from "@/lib/factory-definitions/runtime-definition";
import type { Tables } from "@/lib/supabase/database.types";
import { BROWSER_CAPTURE_POLICY } from "@/lib/validation-evidence/browser-contract";
import { NO_RETAINED_VISUAL_PROOFS } from "@/lib/validation-evidence/evaluate";
import {
  evaluateExactRunValidationEvidence,
  storedEvidenceRecordsSchema,
} from "@/lib/validation-evidence/read-run-evidence";

import {
  evaluatePrReadiness,
  evaluateReviewReadiness,
  evaluateSessionPrReadiness,
  markResolvedReviewHoldBlockers,
  presentReviewHold,
  loadSessionPrReadinessDetails,
  reconcilePrReadiness,
  type AllChecksObservation,
  type GitHubObservationPayload,
  type PrReadinessEvaluatorInput,
} from "./pr-readiness";
import { decideReviewReadyHold } from "./review-ready";

const shaA = "a".repeat(40);
const shaB = "b".repeat(40);
const shaC = "c".repeat(40);
const baseSha = "0".repeat(40);
const workspaceId = "10000000-0000-4000-8000-000000000001";
const runId = "10000000-0000-4000-8000-000000000002";
const assetId = "10000000-0000-4000-8000-000000000003";

const requirements = deliveryRequirementsSchema.parse({
  version: 1,
  deliveryMode: "code",
  requiredChecks: ["CI"],
  minimumApprovals: 1,
  requireCodeOwnerReview: false,
  requireResolvedThreads: true,
  requiredEvidence: ["tests"],
  freshnessSeconds: 3600,
  requireArtifactApprovalForDelivery: true,
});

function githubPayload(
  overrides: Partial<GitHubObservationPayload> = {},
): GitHubObservationPayload {
  return {
    version: 1,
    githubAccess: "available",
    checks: "passed",
    reviews: "passed",
    threads: "passed",
    mergeability: "passed",
    protection: "verified",
    blockers: [],
    pr: {
      number: 505,
      state: "open",
      draft: false,
      headSha: shaB,
      baseSha,
      updatedAt: "2026-11-06T00:00:00Z",
    },
    ...overrides,
  };
}

type ObservationOverrides = Partial<
  NonNullable<PrReadinessEvaluatorInput["github"]>["observation"]
>;

function githubInput(
  observation: ObservationOverrides = {},
  payload: Partial<GitHubObservationPayload> = {},
): NonNullable<PrReadinessEvaluatorInput["github"]> {
  return {
    observation: {
      id: "obs-github",
      policyRevisionId: "policy-1",
      repositoryId: "repo-1",
      repositoryFullName: "acme/app",
      prEpochId: "epoch-1",
      prNumber: 505,
      headSha: shaB,
      baseSha,
      checkpointRunId: runId,
      artifactReviewRevision: 3,
      observedAt: new Date().toISOString(),
      ...observation,
    },
    payload: githubPayload(payload),
  };
}

function evaluatorInput(
  overrides: Partial<PrReadinessEvaluatorInput> = {},
): PrReadinessEvaluatorInput {
  return {
    requirements,
    github: githubInput(),
    refreshQueueStatus: "current",
    repository: { archived: false, installationSuspended: false },
    checkpoint: { runId: runId, outputSha: shaB },
    epoch: { id: "epoch-1", prNumber: 505 },
    syncStatus: "synced",
    policyRevisionId: "policy-1",
    reviewRevision: 3,
    evidence: {
      validationTreeSha: shaC,
      records: storedEvidenceRecordsSchema.parse([
        {
          key: "tests",
          command: "pnpm test",
          provenance: "harness",
          status: "passed",
          exitCode: 0,
          startedAt: "2026-11-06T00:00:00Z",
          completedAt: "2026-11-06T00:01:00Z",
          commitSha: shaB,
          treeSha: shaC,
          finalCommitSha: shaB,
          finalTreeSha: shaC,
          reportKeys: ["tests/report"],
          missingRequiredReports: [],
        },
      ]),
      accessibleAssetKeys: new Set(["tests/report"]),
      visualProofs: NO_RETAINED_VISUAL_PROOFS,
    },
    blockingFeedbackCount: 0,
    ...overrides,
  };
}

beforeEach(resetPinnedFactoryExecutionCacheForTests);

describe("PR readiness truth table", () => {
  it("treats a missing authoritative GitHub observation as unknown, never success", () => {
    const evaluation = evaluatePrReadiness(evaluatorInput({ github: null }));
    expect(evaluation.state).toBe("unknown");
    expect(evaluation.summary).toBeNull();
    expect(evaluation.blockers).toEqual([{ code: "github_observation_missing" }]);
    expect(Object.values(evaluation.dimensions).every((value) => value !== "passed")).toBe(true);
  });

  it("marks every known dimension passed for the exact current identity as ready", () => {
    const evaluation = evaluatePrReadiness(evaluatorInput());
    expect(evaluation.state).toBe("ready");
    expect(evaluation.blockers).toEqual([]);
    expect(evaluation.summary).toEqual({
      githubAccess: "available",
      checks: "passed",
      reviews: "passed",
      evidence: "passed",
      threads: "passed",
    });
  });

  it("blocks a PR head that differs from the accepted checkpoint output", () => {
    const evaluation = evaluatePrReadiness(
      evaluatorInput({
        github: githubInput({ headSha: shaA }, { pr: { ...githubPayload().pr, headSha: shaA } }),
      }),
    );
    expect(evaluation.state).not.toBe("ready");
    expect(evaluation.blockers).toContainEqual({ code: "pr_head_checkpoint_mismatch" });
  });

  it("invalidates a changed policy revision and accepted checkpoint binding", () => {
    const policyChanged = evaluatePrReadiness(evaluatorInput({ policyRevisionId: "policy-2" }));
    expect(policyChanged.state).toBe("unknown");
    expect(policyChanged.blockers).toContainEqual({ code: "policy_revision_changed" });

    const checkpointChanged = evaluatePrReadiness(
      evaluatorInput({ github: githubInput({ checkpointRunId: "run-2" }) }),
    );
    expect(checkpointChanged.state).toBe("unknown");
    expect(checkpointChanged.blockers).toContainEqual({ code: "checkpoint_changed" });
  });

  it("invalidates a review revision change", () => {
    const evaluation = evaluatePrReadiness(evaluatorInput({ reviewRevision: 4 }));
    expect(evaluation.state).toBe("unknown");
    expect(evaluation.blockers).toContainEqual({ code: "review_revision_changed" });
  });

  it("treats a missing or unsynced canonical PR as unknown/checking", () => {
    expect(evaluatePrReadiness(evaluatorInput({ epoch: null })).state).toBe("unknown");
    expect(evaluatePrReadiness(evaluatorInput({ syncStatus: null })).state).toBe("unknown");
    expect(evaluatePrReadiness(evaluatorInput({ syncStatus: "pending" })).state).toBe("checking");
    expect(evaluatePrReadiness(evaluatorInput({ syncStatus: "conflict" })).state).toBe("checking");
    expect(evaluatePrReadiness(evaluatorInput({ checkpoint: null })).state).toBe("unknown");
  });

  it("invalidates a changed PR epoch identity", () => {
    const evaluation = evaluatePrReadiness(
      evaluatorInput({ epoch: { id: "epoch-2", prNumber: 506 } }),
    );
    expect(evaluation.state).toBe("unknown");
    expect(evaluation.blockers).toContainEqual({ code: "pr_epoch_changed" });
  });

  it.each(["blocked", "checking", "unknown"] as const)(
    "propagates required-check failures as %s with named blockers",
    (checks) => {
      const evaluation = evaluatePrReadiness(
        evaluatorInput({ github: githubInput({}, { checks }) }),
      );
      expect(evaluation.state).toBe(checks);
      expect(evaluation.summary).toBeNull();
      expect(evaluation.blockers).toContainEqual({ code: "github_checks_not_passed" });
    },
  );

  it("blocks unmet GitHub review requirements", () => {
    const evaluation = evaluatePrReadiness(
      evaluatorInput({
        github: githubInput(
          {},
          {
            reviews: "blocked",
            blockers: [{ code: "github_approvals_required" }],
          },
        ),
      }),
    );
    expect(evaluation.state).toBe("blocked");
    expect(evaluation.summary).toBeNull();
    expect(evaluation.blockers).toContainEqual({ code: "github_approvals_required" });
  });

  it("withholds a Ready receipt when GitHub thread resolution is unknown", () => {
    const evaluation = evaluatePrReadiness(
      evaluatorInput({ github: githubInput({}, { threads: "unknown" }) }),
    );
    expect(evaluation.state).toBe("unknown");
    expect(evaluation.summary).toBeNull();
    expect(evaluation.blockers).toContainEqual({ code: "github_threads_not_passed" });
  });

  it("blocks open Wallie blocking feedback independently of GitHub threads", () => {
    const evaluation = evaluatePrReadiness(evaluatorInput({ blockingFeedbackCount: 2 }));
    expect(evaluation.state).toBe("blocked");
    expect(evaluation.blockers).toContainEqual({ code: "artifact_blocking_feedback_open" });
    expect(evaluation.dimensions.threads).toBe("blocked");
  });

  it("blocks missing, stale, failed, and inaccessible required evidence by name", () => {
    const missing = evaluatePrReadiness(evaluatorInput({ evidence: null }));
    expect(missing.state).toBe("blocked");
    expect(missing.summary).toBeNull();
    expect(missing.blockers).toContainEqual({ code: "evidence_missing", requirement: "tests" });

    const stale = evaluatePrReadiness(
      evaluatorInput({
        evidence: {
          validationTreeSha: shaC,
          records: storedEvidenceRecordsSchema.parse([
            {
              key: "tests",
              command: "pnpm test",
              provenance: "harness",
              status: "stale",
              exitCode: 0,
              startedAt: "2026-11-06T00:00:00Z",
              completedAt: "2026-11-06T00:01:00Z",
              commitSha: shaA,
              treeSha: shaC,
              finalCommitSha: shaA,
              finalTreeSha: shaC,
              reportKeys: [],
              missingRequiredReports: [],
            },
          ]),
          accessibleAssetKeys: new Set(),
          visualProofs: NO_RETAINED_VISUAL_PROOFS,
        },
      }),
    );
    expect(stale.state).toBe("blocked");
    expect(stale.blockers).toContainEqual({ code: "evidence_stale", requirement: "tests" });

    const failed = evaluatePrReadiness(
      evaluatorInput({
        evidence: {
          validationTreeSha: shaC,
          records: storedEvidenceRecordsSchema.parse([
            {
              key: "tests",
              command: "pnpm test",
              provenance: "harness",
              status: "passed",
              exitCode: 1,
              startedAt: "2026-11-06T00:00:00Z",
              completedAt: "2026-11-06T00:01:00Z",
              commitSha: shaB,
              treeSha: shaC,
              finalCommitSha: shaB,
              finalTreeSha: shaC,
              reportKeys: [],
              missingRequiredReports: [],
            },
          ]),
          accessibleAssetKeys: new Set(),
          visualProofs: NO_RETAINED_VISUAL_PROOFS,
        },
      }),
    );
    expect(failed.blockers).toContainEqual({ code: "evidence_failed", requirement: "tests" });

    const unavailable = evaluatePrReadiness(
      evaluatorInput({
        evidence: { ...evaluatorInput().evidence!, accessibleAssetKeys: new Set() },
      }),
    );
    expect(unavailable.blockers).toContainEqual({
      code: "evidence_unavailable",
      requirement: "tests",
    });
  });

  it("never marks a draft PR ready", () => {
    const evaluation = evaluatePrReadiness(
      evaluatorInput({ github: githubInput({}, { pr: { ...githubPayload().pr, draft: true } }) }),
    );
    expect(evaluation.state).toBe("blocked");
    expect(evaluation.blockers).toContainEqual({ code: "github_pr_draft" });
  });

  it("propagates unknown mergeability as unknown", () => {
    const evaluation = evaluatePrReadiness(
      evaluatorInput({ github: githubInput({}, { mergeability: "unknown" }) }),
    );
    expect(evaluation.state).toBe("unknown");
    expect(evaluation.blockers).toContainEqual({ code: "github_mergeability_not_passed" });
  });

  it("reports merged and closed only from the authoritative PR state", () => {
    const merged = evaluatePrReadiness(
      evaluatorInput({
        github: githubInput({}, { pr: { ...githubPayload().pr, state: "merged" } }),
      }),
    );
    expect(merged.state).toBe("merged");
    expect(merged.summary).toBeNull();

    const closed = evaluatePrReadiness(
      evaluatorInput({
        github: githubInput({}, { pr: { ...githubPayload().pr, state: "closed" } }),
      }),
    );
    expect(closed.state).toBe("closed");
  });

  it("fails closed on unavailable GitHub access", () => {
    const evaluation = evaluatePrReadiness(
      evaluatorInput({
        // The collector only records available access; a fabricated payload
        // with another value still fails closed.
        github: githubInput({}, { githubAccess: "unavailable" as never }),
      }),
    );
    expect(evaluation.state).toBe("unknown");
    expect(evaluation.summary).toBeNull();
    expect(evaluation.blockers).toContainEqual({ code: "github_access_unavailable" });
  });

  it("fails closed on archived repositories and suspended installations", () => {
    const archived = evaluatePrReadiness(
      evaluatorInput({ repository: { archived: true, installationSuspended: false } }),
    );
    expect(archived.state).toBe("unknown");
    expect(archived.blockers).toContainEqual({ code: "github_repository_archived" });

    const suspended = evaluatePrReadiness(
      evaluatorInput({ repository: { archived: false, installationSuspended: true } }),
    );
    expect(suspended.state).toBe("unknown");
    expect(suspended.blockers).toContainEqual({ code: "github_installation_suspended" });

    const unavailable = evaluatePrReadiness(evaluatorInput({ repository: null }));
    expect(unavailable.state).toBe("unknown");
    expect(unavailable.blockers).toContainEqual({ code: "github_repository_unavailable" });
  });

  it("keeps a pending or failed refresh queue from Ready, mirroring the gate", () => {
    const pending = evaluatePrReadiness(evaluatorInput({ refreshQueueStatus: "pending" }));
    expect(pending.state).toBe("checking");
    expect(pending.blockers).toContainEqual({ code: "github_refresh_pending" });

    const claimed = evaluatePrReadiness(evaluatorInput({ refreshQueueStatus: "claimed" }));
    expect(claimed.state).toBe("checking");
    expect(claimed.blockers).toContainEqual({ code: "github_refresh_in_progress" });

    const failed = evaluatePrReadiness(evaluatorInput({ refreshQueueStatus: "error" }));
    expect(failed.state).toBe("unknown");
    expect(failed.blockers).toContainEqual({ code: "github_refresh_failed" });

    const missing = evaluatePrReadiness(evaluatorInput({ refreshQueueStatus: null }));
    expect(missing.state).toBe("unknown");
    expect(missing.blockers).toContainEqual({ code: "github_refresh_missing" });
  });

  it("expires an observation older than the configured freshness window", () => {
    const expired = evaluatePrReadiness(
      evaluatorInput({
        github: githubInput({ observedAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString() }),
      }),
    );
    expect(expired.state).toBe("unknown");
    expect(expired.blockers).toContainEqual({ code: "github_observation_expired" });
    expect(expired.dimensions.identity).toBe("unknown");

    const future = evaluatePrReadiness(
      evaluatorInput({
        github: githubInput({ observedAt: new Date(Date.now() + 60_000).toISOString() }),
      }),
    );
    expect(future.state).toBe("unknown");
    expect(future.blockers).toContainEqual({ code: "github_observation_future" });
  });

  it("reports a blocker once when the PR state and the observation both name it", () => {
    const evaluation = evaluatePrReadiness(
      evaluatorInput({
        github: githubInput(
          {},
          {
            blockers: [{ code: "github_pr_draft" }],
            pr: { ...githubPayload().pr, draft: true },
          },
        ),
      }),
    );
    expect(evaluation.blockers).toEqual([{ code: "github_pr_draft" }]);
    expect(evaluation.state).toBe("blocked");
  });
});

describe("review-ready truth table", () => {
  function allChecks(overrides: Partial<AllChecksObservation> = {}): AllChecksObservation {
    return {
      version: 1,
      sha: shaB,
      outcome: "passed",
      total: 3,
      pending: [],
      failed: [],
      truncated: false,
      ...overrides,
    };
  }

  function reviewInput(
    payload: Partial<GitHubObservationPayload> = {},
    checks: AllChecksObservation | null = allChecks(),
    overrides: Partial<PrReadinessEvaluatorInput> = {},
  ): PrReadinessEvaluatorInput {
    return evaluatorInput({
      github: { ...githubInput({}, payload), allChecks: checks },
      ...overrides,
    });
  }

  it("is review-ready when everything ready needs, and every check, passes", () => {
    expect(evaluateReviewReadiness(reviewInput())).toEqual({
      state: "review_ready",
      blockers: [],
    });
  });

  it("ignores the human review requirements ready still enforces", () => {
    const input = reviewInput({
      reviews: "blocked",
      mergeability: "blocked",
      blockers: [
        { code: "github_approvals_required" },
        { code: "github_code_owner_review_required" },
        { code: "github_merge_blocked" },
      ],
    });
    expect(evaluatePrReadiness(input).state).toBe("blocked");
    expect(evaluateReviewReadiness(input)).toEqual({ state: "review_ready", blockers: [] });

    const unknownDecision = reviewInput({
      reviews: "unknown",
      blockers: [{ code: "github_review_decision_unknown" }],
    });
    expect(evaluatePrReadiness(unknownDecision).state).toBe("unknown");
    expect(evaluateReviewReadiness(unknownDecision).state).toBe("review_ready");
  });

  it("keeps explicit requested changes blocking", () => {
    const evaluation = evaluateReviewReadiness(
      reviewInput({ reviews: "blocked", blockers: [{ code: "github_changes_requested" }] }),
    );
    expect(evaluation.state).toBe("blocked");
    expect(evaluation.blockers).toEqual([{ code: "github_changes_requested" }]);
  });

  it("never reads an observation without an all-checks summary as all green", () => {
    const input = reviewInput({}, null);
    expect(evaluatePrReadiness(input).state).toBe("ready");
    expect(evaluateReviewReadiness(input)).toEqual({
      state: "checking",
      blockers: [{ code: "github_all_checks_unobserved" }],
    });
    expect(evaluateReviewReadiness(reviewInput({}, allChecks({ sha: shaA }))).blockers).toEqual([
      { code: "github_all_checks_unobserved" },
    ]);
  });

  it("waits for checks that have not been reported yet", () => {
    expect(
      evaluateReviewReadiness(reviewInput({}, allChecks({ outcome: "checking", total: 0 }))),
    ).toEqual({ state: "checking", blockers: [{ code: "github_head_checks_not_reported" }] });
  });

  it("keeps the wait blocker when failed checks alone exceed the blocker limit", () => {
    const evaluation = evaluateReviewReadiness(
      reviewInput(
        {},
        allChecks({
          outcome: "blocked",
          total: 101,
          failed: Array.from({ length: 100 }, (_, index) => ({
            kind: "check_run" as const,
            name: `matrix (${index})`,
          })),
          pending: [{ kind: "check_run", name: "slow e2e" }],
          truncated: false,
        }),
      ),
    );
    expect(evaluation.blockers).toHaveLength(64);
    expect(evaluation.blockers[0]).toEqual({
      code: "github_check_pending",
      requirement: "slow e2e",
    });
    expect(decideReviewReadyHold(evaluation).decision).toBe("hold");
  });

  it("names every pending and failed non-required check", () => {
    const evaluation = evaluateReviewReadiness(
      reviewInput(
        {},
        allChecks({
          outcome: "blocked",
          pending: [
            { kind: "check_run", name: "e2e" },
            { kind: "workflow_run", name: "Deploy preview" },
          ],
          failed: [
            { kind: "status", name: "ci/coverage" },
            { kind: "check_run", name: "lint" },
          ],
        }),
      ),
    );
    expect(evaluation.state).toBe("blocked");
    expect(evaluation.blockers).toEqual([
      { code: "github_status_failed", requirement: "ci/coverage" },
      { code: "github_check_failed", requirement: "lint" },
      { code: "github_check_pending", requirement: "e2e" },
      { code: "github_workflow_pending", requirement: "Deploy preview" },
    ]);
  });

  it("keeps every ready requirement other than human review", () => {
    const required = evaluateReviewReadiness(
      reviewInput({
        checks: "checking",
        blockers: [{ code: "github_required_check_pending", requirement: "CI" }],
      }),
    );
    expect(required.state).toBe("checking");
    expect(required.blockers).toEqual([
      { code: "github_required_check_pending", requirement: "CI" },
    ]);

    const threads = evaluateReviewReadiness(
      reviewInput({ threads: "blocked", blockers: [{ code: "github_review_threads_unresolved" }] }),
    );
    expect(threads.state).toBe("blocked");
    expect(threads.blockers).toEqual([{ code: "github_review_threads_unresolved" }]);

    const draft = evaluateReviewReadiness(
      reviewInput({ pr: { ...githubPayload().pr, draft: true } }),
    );
    expect(draft.state).toBe("blocked");
    expect(draft.blockers).toEqual([{ code: "github_pr_draft" }]);

    const conflict = evaluateReviewReadiness(
      reviewInput({ mergeability: "blocked", blockers: [{ code: "github_merge_conflict" }] }),
    );
    expect(conflict.state).toBe("blocked");
    expect(conflict.blockers).toEqual([{ code: "github_merge_conflict" }]);

    const feedback = evaluateReviewReadiness(
      reviewInput({}, allChecks(), { blockingFeedbackCount: 1 }),
    );
    expect(feedback.blockers).toEqual([{ code: "artifact_blocking_feedback_open" }]);

    const pending = evaluateReviewReadiness(
      reviewInput({}, allChecks(), { refreshQueueStatus: "pending" }),
    );
    expect(pending.state).toBe("checking");
    expect(pending.blockers).toEqual([{ code: "github_refresh_pending" }]);

    // An observation of another PR head (here: collected before the canonical
    // push landed) waits for the current head instead of releasing on the old
    // head's green checks.
    const mismatch = evaluateReviewReadiness(
      reviewInput({ pr: { ...githubPayload().pr, headSha: shaA } }, allChecks({ sha: shaA })),
    );
    expect(mismatch.state).toBe("blocked");
    expect(mismatch.blockers).toEqual([
      { code: "pr_head_checkpoint_mismatch" },
      { code: "github_all_checks_unobserved" },
    ]);
    expect(decideReviewReadyHold(mismatch).decision).toBe("hold");
  });

  it("keeps an unexplained dimension summary so the hold fails open", () => {
    const evaluation = evaluateReviewReadiness(reviewInput({ threads: "unknown" }));
    expect(evaluation.state).toBe("unknown");
    expect(evaluation.blockers).toEqual([{ code: "github_threads_not_passed" }]);
    const checks = evaluateReviewReadiness(reviewInput({ checks: "unknown" }));
    expect(checks.blockers).toEqual([{ code: "github_checks_not_passed" }]);
  });

  it("never lets a superseded head's observation hold or release the current head", () => {
    // The queue's latest observation still describes the previous checkpoint:
    // its fail-open, failed-check, and human-only findings are about another
    // head and must only make the hold wait for a fresh observation.
    const superseded = reviewInput(
      {
        checks: "unknown",
        mergeability: "unknown",
        pr: { ...githubPayload().pr, headSha: shaA, draft: true },
        blockers: [
          { code: "github_required_check_stale", requirement: "CI" },
          { code: "github_merge_state_unsupported" },
          { code: "github_review_threads_unresolved" },
        ],
      },
      allChecks({ sha: shaA, outcome: "blocked", failed: [{ kind: "check_run", name: "lint" }] }),
      { checkpoint: { runId: "10000000-0000-4000-8000-0000000000ff", outputSha: shaB } },
    );
    const evaluation = evaluateReviewReadiness(superseded);
    expect(evaluation.blockers).toEqual([
      { code: "checkpoint_changed" },
      { code: "github_all_checks_unobserved" },
    ]);
    expect(decideReviewReadyHold(evaluation).decision).toBe("hold");

    const predecessor = evaluateReviewReadiness(
      reviewInput(
        { protection: "unknown", blockers: [{ code: "github_administration_permission_missing" }] },
        allChecks(),
        { epoch: { id: "epoch-2", prNumber: 506 } },
      ),
    );
    expect(predecessor.blockers).toEqual([
      { code: "pr_epoch_changed" },
      { code: "github_all_checks_unobserved" },
    ]);
    expect(decideReviewReadyHold(predecessor).decision).toBe("hold");

    // Current-state problems still count while the observation catches up.
    const archived = evaluateReviewReadiness({
      ...superseded,
      repository: { archived: true, installationSuspended: false },
    });
    expect(decideReviewReadyHold(archived).decision).toBe("fail_open");
  });

  it("reports merged and closed only for the current PR identity", () => {
    const merged = { pr: { ...githubPayload().pr, state: "merged" as const } };
    expect(evaluateReviewReadiness(reviewInput(merged)).state).toBe("merged");
    expect(
      evaluateReviewReadiness(reviewInput({ pr: { ...githubPayload().pr, state: "closed" } }))
        .state,
    ).toBe("closed");
    const predecessor = evaluateReviewReadiness(
      reviewInput(merged, allChecks(), { epoch: { id: "epoch-2", prNumber: 506 } }),
    );
    expect(predecessor.state).toBe("unknown");
    expect(predecessor.blockers).toContainEqual({ code: "pr_epoch_changed" });
  });

  it("is unknown without an authoritative observation", () => {
    expect(evaluateReviewReadiness(evaluatorInput({ github: null }))).toEqual({
      state: "unknown",
      blockers: [{ code: "github_observation_missing" }],
    });
  });

  it("leaves ready decisions unchanged by the all-checks summary", () => {
    const failing = reviewInput(
      {},
      allChecks({ outcome: "blocked", failed: [{ kind: "check_run", name: "lint" }] }),
    );
    expect(evaluatePrReadiness(failing)).toEqual(evaluatePrReadiness(evaluatorInput()));
  });
});

describe("review hold presentation", () => {
  const artifactId = "10000000-0000-4000-8000-0000000000a1";
  const row = {
    review_hold_artifact_id: artifactId,
    review_hold_started_at: "2026-12-01T00:00:00Z",
    review_hold_deadline_at: "2026-12-01T00:30:00Z",
    review_hold_observed_at: null,
    review_hold_released_at: null,
    review_hold_outcome: null,
    review_hold_blockers: [],
  };

  it("is absent without a hold", () => {
    expect(presentReviewHold(null, artifactId)).toBeNull();
    expect(presentReviewHold({ ...row, review_hold_started_at: null }, artifactId)).toBeNull();
  });

  it("presents an active hold and a released one with its blockers", () => {
    expect(presentReviewHold(row, artifactId)).toMatchObject({
      status: "held",
      outcome: null,
      blockers: [],
    });
    expect(
      presentReviewHold(
        {
          ...row,
          review_hold_released_at: "2026-12-01T00:10:00Z",
          review_hold_outcome: "not_waiting",
          review_hold_blockers: [
            { code: "github_check_failed", class: "repairable", requirement: "lint" },
          ],
        },
        artifactId,
      ),
    ).toMatchObject({
      status: "released",
      outcome: "not_waiting",
      blockers: [{ code: "github_check_failed", class: "repairable", requirement: "lint" }],
    });
  });

  it("never presents another artifact's hold record", () => {
    const released = {
      ...row,
      review_hold_released_at: "2026-12-01T00:10:00Z",
      review_hold_outcome: "timed_out",
    };
    expect(presentReviewHold(released, artifactId)).toMatchObject({ outcome: "timed_out" });
    expect(presentReviewHold(released, "10000000-0000-4000-8000-0000000000a2")).toBeNull();
    expect(presentReviewHold(released, null)).toBeNull();
  });

  it("drops malformed stored blockers and outcomes", () => {
    const presented = presentReviewHold(
      {
        ...row,
        review_hold_released_at: "2026-12-01T00:10:00Z",
        review_hold_outcome: "mystery",
        review_hold_blockers: [{ code: "<b>bad</b>", class: "wait" }],
      },
      artifactId,
    );
    expect(presented).toMatchObject({ outcome: null, blockers: [] });
  });

  describe("blockers that have since cleared", () => {
    const released = presentReviewHold(
      {
        ...row,
        review_hold_released_at: "2026-12-01T00:10:00Z",
        review_hold_outcome: "fail_open",
        review_hold_blockers: [
          { code: "github_administration_permission_missing", class: "human_only" },
          { code: "github_check_pending", class: "wait", requirement: "test" },
          { code: "github_check_pending", class: "wait", requirement: "lint" },
          { code: "automatic_repair_limit_reached", class: "human_only" },
          { code: "some_future_blocker", class: "human_only" },
        ],
      },
      artifactId,
    )!;
    const resolved = (hold: typeof released | null) =>
      hold?.blockers.filter((blocker) => blocker.resolved).map((blocker) => blocker.requirement);

    it("marks only blockers the current evaluation no longer reports", () => {
      const marked = markResolvedReviewHoldBlockers(released, {
        state: "checking",
        blockers: [{ code: "github_check_pending", requirement: "lint" }],
      });
      // The repair reason and the unrecognised code are never reported by an
      // evaluation, so their absence proves nothing.
      expect(resolved(marked)).toEqual([undefined, "test"]);
      expect(marked?.blockers[0]).toMatchObject({
        code: "github_administration_permission_missing",
        resolved: true,
      });
      expect(
        resolved(markResolvedReviewHoldBlockers(released, { state: "review_ready", blockers: [] })),
      ).toEqual([undefined, "test", "lint"]);
    });

    it("marks nothing while the current head is unobserved or the list is cut off", () => {
      for (const code of ["github_all_checks_unobserved", "github_observation_missing"])
        expect(
          resolved(
            markResolvedReviewHoldBlockers(released, { state: "checking", blockers: [{ code }] }),
          ),
        ).toEqual([]);
      const many = Array.from({ length: 64 }, (_, index) => ({
        code: "github_check_failed",
        requirement: `check-${index}`,
      }));
      expect(
        resolved(markResolvedReviewHoldBlockers(released, { state: "blocked", blockers: many })),
      ).toEqual([]);
    });

    it("leaves an active hold as recorded", () => {
      const held = presentReviewHold(
        {
          ...row,
          review_hold_blockers: [{ code: "github_check_pending", class: "wait", requirement: "t" }],
        },
        artifactId,
      );
      expect(
        resolved(markResolvedReviewHoldBlockers(held, { state: "review_ready", blockers: [] })),
      ).toEqual([]);
      expect(
        markResolvedReviewHoldBlockers(null, { state: "review_ready", blockers: [] }),
      ).toBeNull();
    });
  });
});

type AdminClient = {
  from: (table: string) => unknown;
  rpc: ReturnType<typeof vi.fn>;
  storage: ReturnType<typeof privateStorage>["storage"];
};

const reportBytes = new TextEncoder().encode("tests passed");

function privateStorage(stored: Uint8Array | Record<string, Uint8Array> = reportBytes) {
  const download = vi.fn((path: string) => ({
    asStream: async () => ({
      data: new ReadableStream({
        start(controller) {
          controller.enqueue(
            stored instanceof Uint8Array ? stored : (stored[path] ?? new Uint8Array()),
          );
          controller.close();
        },
      }),
      error: null,
    }),
  }));
  return { storage: { from: vi.fn(() => ({ download })) }, download };
}

function buildServiceAdminClient(
  tables: Record<string, unknown>,
  rpc: ReturnType<typeof vi.fn>,
  storage = privateStorage().storage,
): AdminClient {
  return { from: (name) => tables[name] ?? {}, rpc, storage };
}

function queryableTable(row: unknown, error: { message: string } | null = null) {
  const data = row ?? null;
  return {
    select: () => {
      const builder: {
        eq: () => typeof builder;
        in: () => typeof builder;
        is: () => typeof builder;
        neq: () => typeof builder;
        not: () => typeof builder;
        order: () => typeof builder;
        limit: () => Promise<{ data: unknown; error: typeof error }>;
        abortSignal: () => typeof builder;
        maybeSingle: () => Promise<{ data: unknown; error: typeof error }>;
        then: (resolve: (value: { data: unknown; error: typeof error }) => unknown) => unknown;
      } = {
        eq: () => builder,
        in: () => builder,
        is: () => builder,
        neq: () => builder,
        not: () => builder,
        order: () => builder,
        abortSignal: () => builder,
        limit: async () => ({ data, error }),
        maybeSingle: async () => ({ data, error }),
        then: (resolve) => resolve({ data, error }),
      };
      return builder;
    },
  };
}

const failingTable = () => queryableTable(null, { message: "read unavailable" });

function countableTable(count: number, rows: unknown[] = []) {
  const builder = {
    eq: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(async () => ({ data: rows, count, error: null })),
  };
  builder.eq.mockReturnValue(builder);
  builder.order.mockReturnValue(builder);
  return { select: vi.fn(() => builder) };
}

const policyRevisionRow = {
  id: "policy-1",
  workspace_id: workspaceId,
  pipeline_id: "pipe-1",
  revision: 1,
  requirements,
  created_by: "user-1",
  created_at: "2026-11-06T00:00:00Z",
};

const githubObservationRow: Tables<"session_pr_verification_observations"> = {
  id: "obs-github",
  workspace_id: workspaceId,
  session_id: "sess-1",
  policy_revision_id: "policy-1",
  repository_id: "repo-1",
  repository_full_name: "acme/app",
  pr_epoch_id: "epoch-1",
  pr_number: 505,
  head_sha: shaB,
  base_sha: baseSha,
  checkpoint_run_id: runId,
  artifact_review_revision: 3,
  source: "github",
  payload: githubPayload() as unknown as Record<string, never>,
  observed_at: new Date().toISOString(),
  created_at: "2026-11-06T00:00:00Z",
};

const richGithubPayload = {
  ...githubPayload(),
  requiredChecks: [{ context: "CI", appId: null, source: "policy" }],
  branchRules: {
    minimumApprovals: 1,
    codeOwnersRequired: false,
    requireResolvedThreads: true,
    strictChecks: false,
    unsupportedRules: [],
  },
  reviewEvidence: {
    decision: "APPROVED",
    currentHeadApprovals: 1,
    unresolvedThreads: [],
    mergeStateStatus: "CLEAN",
  },
};

const repositoryRow = {
  id: "repo-1",
  full_name: "acme/app",
  html_url: "https://github.com/acme/app",
  repo_id: 123,
  is_archived: false,
  github_installation_id: "inst-1",
  workspace_id: workspaceId,
};

const exactAttempt = {
  run_id: runId,
  workspace_id: workspaceId,
  session_id: "sess-1",
  job_id: "job-1",
  attempt_count: 2,
  repository_id: "repo-1",
};

const reportAsset = {
  id: assetId,
  workspace_id: workspaceId,
  session_id: exactAttempt.session_id,
  run_id: runId,
  evidence_key: "tests/report",
  kind: "report",
  required: true,
  storage_path: `${workspaceId}/${runId}/${assetId}`,
  sha256: createHash("sha256").update(reportBytes).digest("hex"),
  content_type: "text/plain",
  size_bytes: reportBytes.byteLength,
};

const testsCommand = {
  key: "tests",
  command: "pnpm test",
  timeoutSeconds: 300,
  reports: [{ key: "report", path: "report.txt", kind: "report", required: true }],
};

const validationPlan = {
  ...exactAttempt,
  commit_sha: shaB,
  validation_tree_sha: shaC,
  plan: { version: 1, commands: [testsCommand] },
};

const validationReceipt = {
  ...validationPlan,
  records: evaluatorInput().evidence?.records,
  assets: [
    {
      id: reportAsset.id,
      key: reportAsset.evidence_key,
      kind: reportAsset.kind,
      required: reportAsset.required,
      storagePath: reportAsset.storage_path,
      sha256: reportAsset.sha256,
      contentType: reportAsset.content_type,
      sizeBytes: reportAsset.size_bytes,
    },
  ],
};

function serviceTables(overrides: Record<string, unknown> = {}) {
  return {
    sessions: queryableTable({
      id: "sess-1",
      workspace_id: workspaceId,
      pipeline_id: "pipe-1",
      artifact_review_revision: 3,
      current_stage_id: "stage-2",
    }),
    delivery_policies: queryableTable({ current_revision_id: "policy-1" }),
    delivery_policy_revisions: queryableTable(policyRevisionRow),
    session_pr_sync: queryableTable({ status: "synced", current_epoch_id: "epoch-1" }),
    session_git_heads: queryableTable({ checkpoint_run_id: runId }),
    session_pr_refresh_queue: queryableTable({
      status: "current",
      last_observation_id: "obs-github",
    }),
    artifact_review_threads: countableTable(0),
    session_pr_epochs: queryableTable({
      id: "epoch-1",
      pr_number: 505,
      pr_url: "https://github.com/acme/app/pull/505",
      repository_id: "repo-1",
    }),
    session_git_checkpoints: queryableTable({ ...exactAttempt, output_sha: shaB }),
    session_pr_verification_observations: queryableTable(githubObservationRow),
    github_repositories: queryableTable(repositoryRow),
    github_installations: queryableTable({ id: "inst-1", suspended: false }),
    session_validation_evidence: queryableTable(validationReceipt),
    session_validation_plans: queryableTable(validationPlan),
    session_validation_assets: queryableTable([reportAsset]),
    session_validation_asset_withholdings: queryableTable(null),
    session_browser_asset_withholdings: queryableTable(null),
    session_selected_stages: queryableTable([{ stage_id: "stage-1" }, { stage_id: "stage-2" }]),
    pipeline_stages: queryableTable([
      { id: "stage-1", position: 1 },
      { id: "stage-2", position: 2 },
    ]),
    ...overrides,
  };
}

const pinnedPolicyId = "10000000-0000-4000-8000-000000000013";

/** A session on the last stage of its immutable factory definition. */
function pinnedTables(overrides: Record<string, unknown> = {}) {
  const pipelineId = "10000000-0000-4000-8000-000000000010";
  const firstStage = "10000000-0000-4000-8000-000000000011";
  const lastStage = "10000000-0000-4000-8000-000000000012";
  const factoryRevision = "10000000-0000-4000-8000-000000000014";
  const definitionJson = JSON.stringify({
    schemaVersion: 1,
    kind: "serial",
    pipelineId,
    repositoryId: "10000000-0000-4000-8000-000000000015",
    sandboxProvider: "e2b",
    agent: {
      provider: "codex",
      model: "gpt-5.5",
      effort: "high",
      concurrencyLimit: 1,
      stallTimeoutMs: 300000,
      maxRetries: 2,
      maxTurns: 5,
    },
    executionPolicyRevisionId: null,
    deliveryPolicyRevisionId: pinnedPolicyId,
    skillIds: [],
    toolIds: [],
    operatingRuleStageIds: [],
    stages: [
      { id: firstStage, slug: "plan", name: "Plan", previousStageIds: [] },
      { id: lastStage, slug: "build", name: "Build", previousStageIds: [] },
    ],
  });
  return serviceTables({
    sessions: queryableTable({
      id: "sess-1",
      workspace_id: workspaceId,
      pipeline_id: pipelineId,
      current_stage_id: lastStage,
      artifact_review_revision: 3,
      execute_pinned_definition: true,
      pinned_delivery_policy_revision_id: pinnedPolicyId,
      factory_definition_revision_id: factoryRevision,
    }),
    delivery_policy_revisions: queryableTable({
      ...policyRevisionRow,
      id: pinnedPolicyId,
      pipeline_id: pipelineId,
    }),
    factory_definition_revisions: queryableTable({
      definition_json: definitionJson,
      canonical_digest: createHash("sha256").update(definitionJson).digest("hex"),
    }),
    session_pr_verification_observations: queryableTable({
      ...githubObservationRow,
      policy_revision_id: pinnedPolicyId,
    }),
    ...overrides,
  });
}

/** Answers every read one macrotask later and lists the tables read in each round trip. */
function roundTripClient(tables: Record<string, unknown>) {
  const rounds: string[][] = [];
  let open: string[] | null = null;
  const read = async (table: string) => {
    if (!open) {
      const round: string[] = [];
      rounds.push((open = round));
      setImmediate(() => (open = null));
    }
    open.push(table);
    await new Promise((resolve) => setImmediate(resolve));
    const source = (tables[table] ?? queryableTable(null)) as ReturnType<typeof queryableTable>;
    return source.select().limit();
  };
  const from = (table: string) => {
    const builder: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
        read(table).then(resolve, reject),
    };
    for (const method of ["select", "eq", "in", "order", "limit", "abortSignal", "maybeSingle"])
      builder[method] = () => builder;
    return builder;
  };
  const admin = { from, rpc: vi.fn(), storage: privateStorage().storage };
  return { admin: admin as never, rounds };
}

describe("exact run validation evidence", () => {
  const source = {
    ...exactAttempt,
    output_sha: shaB,
    validation_tree_sha: shaC,
  };

  function validationOnlyTables() {
    return {
      session_validation_evidence: queryableTable(validationReceipt),
      session_validation_plans: queryableTable(validationPlan),
      session_validation_assets: queryableTable([reportAsset]),
      session_validation_asset_withholdings: queryableTable(null),
    };
  }

  it("passes exact harness evidence without GitHub or a canonical PR", async () => {
    const { storage, download } = privateStorage();
    const rpc = vi.fn();
    const admin = buildServiceAdminClient(validationOnlyTables(), rpc, storage);
    await expect(
      evaluateExactRunValidationEvidence({
        admin: admin as never,
        source,
        requiredKeys: ["tests"],
      }),
    ).resolves.toEqual([{ key: "tests", status: "passed" }]);
    expect(download).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
  });

  describe("required screenshot proofs", () => {
    const proofId = "10000000-0000-4000-8000-000000000009";
    const proofBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const proofPath = `${workspaceId}/${runId}/visual-proofs/${proofId}.png`;
    // Visual proof reads verify UUID identities, so this attempt uses a UUID session.
    const sessionId = "10000000-0000-4000-8000-000000000010";
    const proofSource = { ...source, session_id: sessionId };
    const proofRow = {
      id: proofId,
      workspace_id: workspaceId,
      session_id: sessionId,
      run_id: runId,
      evidence_key: "tests/desktop",
      label: "desktop",
      required: true,
      storage_path: proofPath,
      sha256: createHash("sha256").update(proofBytes).digest("hex"),
      content_type: "image/png",
      size_bytes: proofBytes.byteLength,
      width_px: 1280,
      height_px: 900,
      created_at: "2026-11-06T00:01:00Z",
    };
    const screenshotPlan = {
      ...validationPlan,
      session_id: sessionId,
      plan: {
        version: 1,
        commands: [
          {
            ...testsCommand,
            reports: [
              ...testsCommand.reports,
              { key: "desktop", path: "desktop.png", kind: "screenshot", required: true },
            ],
          },
        ],
      },
    };
    async function evaluateProof({
      proofs = [proofRow] as unknown[],
      withholding = null as unknown,
      stored = { [reportAsset.storage_path]: reportBytes, [proofPath]: proofBytes } as Record<
        string,
        Uint8Array
      >,
    } = {}) {
      const { storage, download } = privateStorage(stored);
      const admin = buildServiceAdminClient(
        {
          session_validation_evidence: queryableTable({
            ...validationReceipt,
            session_id: sessionId,
          }),
          session_validation_assets: queryableTable([{ ...reportAsset, session_id: sessionId }]),
          session_validation_asset_withholdings: queryableTable(null),
          session_validation_plans: queryableTable(screenshotPlan),
          session_visual_proof_assets: queryableTable(proofs),
          session_visual_proof_withholdings: queryableTable(withholding),
        },
        vi.fn(),
        storage as never,
      );
      const result = await evaluateExactRunValidationEvidence({
        admin: admin as never,
        source: proofSource,
        requiredKeys: ["tests"],
      });
      return { result, download };
    }

    it("passes only after the planned proof's retained bytes verify", async () => {
      const { result, download } = await evaluateProof();
      expect(result).toEqual([{ key: "tests", status: "passed" }]);
      expect(download).toHaveBeenCalledWith(proofPath, {}, expect.anything());
    });

    it.each([
      ["the proof row is missing", { proofs: [] }],
      ["the proof is recorded as optional", { proofs: [{ ...proofRow, required: false }] }],
      ["the proof has expired", { withholding: { state: "expired" } }],
      ["the proof has been erased", { withholding: { state: "erased" } }],
      [
        "the stored bytes no longer match the digest",
        { stored: { [reportAsset.storage_path]: reportBytes, [proofPath]: new Uint8Array(7) } },
      ],
      ["the stored object is gone", { stored: { [reportAsset.storage_path]: reportBytes } }],
    ])("is unavailable when %s", async (_name, fixture) => {
      const { result } = await evaluateProof(fixture);
      expect(result).toEqual([{ key: "tests", status: "unavailable" }]);
    });

    it("treats an unreadable frozen plan as stale rather than proof-free", async () => {
      const { storage, download } = privateStorage();
      const admin = buildServiceAdminClient(
        {
          ...validationOnlyTables(),
          session_validation_plans: queryableTable({ ...validationPlan, plan: { commands: "x" } }),
        },
        vi.fn(),
        storage as never,
      );
      await expect(
        evaluateExactRunValidationEvidence({
          admin: admin as never,
          source,
          requiredKeys: ["tests"],
        }),
      ).resolves.toEqual([{ key: "tests", status: "stale" }]);
      expect(download).not.toHaveBeenCalled();
    });
  });

  it.each([
    { output_sha: shaA, status: "stale" },
    { validation_tree_sha: shaA, status: "stale" },
    { attempt_count: exactAttempt.attempt_count + 1, status: "missing" },
    { repository_id: "different-repository", status: "missing" },
  ])("rejects mismatched source %j without downloading private bytes", async (fixture) => {
    const { status, ...mismatch } = fixture;
    const { storage, download } = privateStorage();
    const admin = buildServiceAdminClient(validationOnlyTables(), vi.fn(), storage);
    await expect(
      evaluateExactRunValidationEvidence({
        admin: admin as never,
        source: { ...source, ...mismatch },
        requiredKeys: ["tests"],
      }),
    ).resolves.toEqual([{ key: "tests", status }]);
    expect(download).not.toHaveBeenCalled();
  });
});

describe("session readiness service", () => {
  it("returns null without a configured policy so review-only pipelines never gate", async () => {
    const tables = serviceTables({ delivery_policies: queryableTable(null) });
    const rpc = vi.fn();
    const admin = buildServiceAdminClient(tables, rpc);
    expect(await evaluateSessionPrReadiness(admin as never, "sess-1")).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("uses the admitted delivery revision and final stage despite different live settings", async () => {
    const forbiddenLiveRead = {
      select: vi.fn(() => {
        throw new Error("Unexpected live read");
      }),
    };
    const tables = pinnedTables({
      delivery_policies: forbiddenLiveRead,
      pipeline_stages: forbiddenLiveRead,
    });
    const admin = buildServiceAdminClient(tables, vi.fn());
    const result = await evaluateSessionPrReadiness(admin as never, "sess-1", { record: false });
    expect(result).toMatchObject({
      finalStage: true,
      policy: { policy_revision_id: pinnedPolicyId },
    });
    expect(forbiddenLiveRead.select).not.toHaveBeenCalled();
  });

  it("records a ready decision for a final-stage code session through the service RPCs", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: githubObservationRow, error: null })
      .mockResolvedValueOnce({ data: { id: "result-1" }, error: null });
    const admin = buildServiceAdminClient(serviceTables(), rpc);
    const outcome = await evaluateSessionPrReadiness(admin as never, "sess-1", { record: true });
    expect(outcome?.finalStage).toBe(true);
    expect(outcome?.evaluation.state).toBe("ready");
    expect(outcome?.recorded).toBe(true);
    expect(rpc).toHaveBeenCalledWith("record_pr_verification_observation", {
      p_workspace_id: workspaceId,
      p_session_id: "sess-1",
      p_policy_revision_id: "policy-1",
      p_repository_id: "repo-1",
      p_repository_full_name: "acme/app",
      p_pr_epoch_id: "epoch-1",
      p_pr_number: 505,
      p_head_sha: shaB,
      p_base_sha: baseSha,
      p_checkpoint_run_id: runId,
      p_artifact_review_revision: 3,
      p_source: "readiness",
      p_payload: expect.objectContaining({ githubAccess: "available" }),
      p_observed_at: expect.any(String),
    });
    expect(rpc).toHaveBeenCalledWith("record_pr_verification_result", {
      p_observation_id: "obs-github",
      p_state: "ready",
      p_blockers: [],
    });
  });

  it("blocks readiness if the private report bytes differ from the immutable digest", async () => {
    const { storage, download } = privateStorage(new TextEncoder().encode("tests failed"));
    const rpc = vi.fn().mockResolvedValue({ data: { id: "result-1" }, error: null });
    const admin = buildServiceAdminClient(serviceTables(), rpc, storage);
    const outcome = await evaluateSessionPrReadiness(admin as never, "sess-1");
    expect(download).toHaveBeenCalledExactlyOnceWith(
      reportAsset.storage_path,
      {},
      expect.objectContaining({ cache: "no-store" }),
    );
    expect(outcome?.evaluation.state).toBe("blocked");
    expect(outcome?.evaluation.blockers).toContainEqual({
      code: "evidence_unavailable",
      requirement: "tests",
    });
    expect(rpc).toHaveBeenCalledWith("record_pr_verification_result", {
      p_observation_id: expect.any(String),
      p_state: "blocked",
      p_blockers: expect.arrayContaining([{ code: "evidence_unavailable", requirement: "tests" }]),
    });
  });

  it.each([
    { run_id: "10000000-0000-4000-8000-000000000004" },
    { attempt_count: exactAttempt.attempt_count + 1 },
    { job_id: "job-2" },
    { repository_id: "repo-2" },
  ])(
    "rejects evidence from a different execution even with the same commit and tree (%j)",
    async (identity) => {
      const { storage, download } = privateStorage();
      const admin = buildServiceAdminClient(
        serviceTables({
          session_validation_evidence: queryableTable({ ...validationReceipt, ...identity }),
        }),
        vi.fn(),
        storage as never,
      );
      const outcome = await evaluateSessionPrReadiness(admin as never, "sess-1", { record: false });
      expect(outcome?.evaluation.blockers).toContainEqual({
        code: "evidence_missing",
        requirement: "tests",
      });
      expect(download).not.toHaveBeenCalled();
    },
  );

  it("reports a stale receipt and skips downloads when the frozen validation tree differs", async () => {
    const { storage, download } = privateStorage();
    const admin = buildServiceAdminClient(
      serviceTables({
        session_validation_plans: queryableTable({ ...validationPlan, validation_tree_sha: shaA }),
      }),
      vi.fn(),
      storage,
    );
    const details = await loadSessionPrReadinessDetails(admin as never, "sess-1");
    expect(details?.evaluation.blockers).toContainEqual({
      code: "evidence_stale",
      requirement: "tests",
    });
    expect(details?.evidence?.required).toEqual([{ key: "tests", status: "stale" }]);
    expect(details?.evidence?.validationTreeSha).toBe(shaC);
    expect(download).not.toHaveBeenCalled();
  });

  it("skips bytes when the asset row does not match the receipt manifest", async () => {
    const { storage, download } = privateStorage();
    const admin = buildServiceAdminClient(
      serviceTables({
        session_validation_assets: queryableTable([{ ...reportAsset, sha256: "a".repeat(64) }]),
      }),
      vi.fn(),
      storage,
    );
    const outcome = await evaluateSessionPrReadiness(admin as never, "sess-1", { record: false });
    expect(outcome?.evaluation.blockers).toContainEqual({
      code: "evidence_unavailable",
      requirement: "tests",
    });
    expect(download).not.toHaveBeenCalled();
  });

  it("keeps mid-pipeline approvals ungated and unrecorded", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null });
    const tables = serviceTables({
      sessions: queryableTable({
        id: "sess-1",
        workspace_id: workspaceId,
        pipeline_id: "pipe-1",
        artifact_review_revision: 3,
        current_stage_id: "stage-1",
      }),
    });
    const admin = buildServiceAdminClient(tables, rpc);
    const outcome = await evaluateSessionPrReadiness(admin as never, "sess-1", { record: true });
    expect(outcome?.finalStage).toBe(false);
    expect(outcome?.recorded).toBe(false);
    expect(rpc).not.toHaveBeenCalledWith("record_pr_verification_observation", expect.anything());
  });

  it("fails closed on an expired consumed observation instead of recording Ready", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { id: "result-1" }, error: null });
    const tables = serviceTables({
      session_pr_verification_observations: queryableTable({
        ...githubObservationRow,
        observed_at: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
      }),
    });
    const admin = buildServiceAdminClient(tables, rpc);
    const outcome = await evaluateSessionPrReadiness(admin as never, "sess-1", { record: true });
    expect(outcome?.evaluation.state).toBe("unknown");
    expect(outcome?.evaluation.blockers).toContainEqual({ code: "github_observation_expired" });
    expect(rpc).toHaveBeenCalledWith("record_pr_verification_result", {
      p_observation_id: expect.any(String),
      p_state: "unknown",
      p_blockers: expect.arrayContaining([{ code: "github_observation_expired" }]),
    });
  });

  it("fails closed on an archived repository even with a passing payload", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: { id: "result-1" }, error: null });
    const tables = serviceTables({
      github_repositories: queryableTable({ ...repositoryRow, is_archived: true }),
    });
    const admin = buildServiceAdminClient(tables, rpc);
    const outcome = await evaluateSessionPrReadiness(admin as never, "sess-1", { record: true });
    expect(outcome?.evaluation.state).toBe("unknown");
    expect(outcome?.evaluation.blockers).toContainEqual({ code: "github_repository_archived" });
  });
});

describe("readiness round trips", () => {
  const evaluate = (tables: Record<string, unknown>) => {
    const client = roundTripClient(tables);
    return {
      rounds: client.rounds,
      outcome: evaluateSessionPrReadiness(client.admin, "sess-1", { record: false }),
    };
  };

  it("reads the session once, first, and loads the rest together", async () => {
    const { outcome, rounds } = evaluate(pinnedTables());
    expect(await outcome).toMatchObject({ evaluation: { state: "ready" }, finalStage: true });
    expect(rounds.map((round) => round.toSorted())).toEqual([
      ["sessions"],
      [
        "artifact_review_threads",
        "delivery_policy_revisions",
        "session_git_heads",
        "session_pr_refresh_queue",
        "session_pr_sync",
      ],
      [
        "factory_definition_revisions",
        "session_git_checkpoints",
        "session_pr_epochs",
        "session_pr_verification_observations",
      ],
      [
        "github_repositories",
        "session_validation_assets",
        "session_validation_evidence",
        "session_validation_plans",
      ],
      ["github_installations", "session_validation_asset_withholdings"],
      // The withholding check repeats once the required report's bytes are read.
      ["session_validation_asset_withholdings"],
    ]);
  });

  it("reads nothing past the policy lookup when the session or its policy is missing", async () => {
    const missing = evaluate(serviceTables({ sessions: queryableTable(null) }));
    expect(await missing.outcome).toBeNull();
    expect(missing.rounds).toEqual([["sessions"]]);
    const ungated = evaluate(serviceTables({ delivery_policies: queryableTable(null) }));
    expect(await ungated.outcome).toBeNull();
    expect(ungated.rounds).toEqual([["sessions"], ["delivery_policies"]]);
  });

  it("never looks up the final stage for analysis delivery", async () => {
    const { outcome, rounds } = evaluate(
      serviceTables({
        delivery_policy_revisions: queryableTable({
          ...policyRevisionRow,
          requirements: { ...requirements, deliveryMode: "analysis" },
        }),
        pipeline_stages: failingTable(),
        session_selected_stages: failingTable(),
      }),
    );
    expect((await outcome)?.finalStage).toBe(false);
    expect(rounds.flat()).not.toContain("session_selected_stages");
  });

  it("names the first failed step even when every later read fails too", async () => {
    const steps: Array<[table: string, message: string]> = [
      ["sessions", "Delivery session is unavailable."],
      ["delivery_policies", "Delivery policy is unavailable."],
      ["delivery_policy_revisions", "Delivery policy is unsupported."],
      ["session_pr_sync", "PR delivery state is unavailable."],
      ["session_git_heads", "PR delivery state is unavailable."],
      ["session_pr_refresh_queue", "PR delivery state is unavailable."],
      ["artifact_review_threads", "PR delivery state is unavailable."],
      ["session_pr_epochs", "PR delivery identity is unavailable."],
      ["session_git_checkpoints", "PR delivery identity is unavailable."],
      ["session_pr_verification_observations", "PR delivery identity is unavailable."],
      ["session_validation_evidence", "Validation evidence is unavailable."],
      ["session_validation_plans", "Validation evidence is unavailable."],
      ["session_validation_assets", "Validation evidence assets are unavailable."],
      ["github_repositories", "PR delivery repository is unavailable."],
      ["github_installations", "PR delivery installation is unavailable."],
      ["session_selected_stages", "The session's selected stages are unavailable."],
      ["pipeline_stages", "The session's pipeline stages are unavailable."],
    ];
    for (const [index, [table, message]] of steps.entries()) {
      const later = steps.slice(index).map(([name]) => [name, failingTable()]);
      for (const failing of [{ [table]: failingTable() }, Object.fromEntries(later)])
        await expect(evaluate(serviceTables(failing)).outcome, table).rejects.toThrow(message);
    }
  });

  it("ignores a failed asset read when the run has no usable receipt", async () => {
    for (const receipt of [null, { ...validationReceipt, job_id: "job-2" }]) {
      const { outcome } = evaluate(
        serviceTables({
          session_validation_assets: failingTable(),
          session_validation_evidence: queryableTable(receipt),
        }),
      );
      expect((await outcome)?.evaluation.blockers).toContainEqual({
        code: "evidence_missing",
        requirement: "tests",
      });
    }
  });
});

describe("review readiness details", () => {
  it("exposes the exact source observation, checks, reviews, evidence, and refresh state", async () => {
    const admin = buildServiceAdminClient(
      serviceTables({
        session_pr_verification_observations: queryableTable({
          ...githubObservationRow,
          payload: richGithubPayload as never,
        }),
      }),
      vi.fn(),
    );
    const details = await loadSessionPrReadinessDetails(admin as never, "sess-1");
    expect(details?.evaluation.state).toBe("ready");
    expect(details?.finalStage).toBe(true);
    expect(details?.approvalGated).toBe(true);
    expect(details?.sourceObservationId).toBe("obs-github");
    expect(details?.pr).toMatchObject({
      repositoryFullName: "acme/app",
      number: 505,
      url: "https://github.com/acme/app/pull/505",
      headSha: shaB,
      baseSha,
      state: "open",
    });
    expect(details?.checks).toEqual([
      { context: "CI", appId: null, sources: ["policy"], status: "passed" },
    ]);
    expect(details?.review).toMatchObject({
      decision: "APPROVED",
      currentHeadApprovals: 1,
      minimumApprovals: 1,
      unresolvedThreads: 0,
    });
    expect(details?.evidence?.required).toEqual([{ key: "tests", status: "passed" }]);
    expect(details?.evidence?.assets[0]).toMatchObject({
      key: "tests/report",
      kind: "report",
      downloadUrl: `/api/sessions/sess-1/validation-evidence/assets/${assetId}`,
    });
    expect(details?.refresh).toMatchObject({ status: "current", canRefresh: true });
    expect(details?.artifactBlockingCount).toBe(0);
    expect(details?.artifactBlockingTarget).toBeNull();
  });

  it("shows exact browser unavailability while leaving text requirements passing", async () => {
    const browserKey = "browser:screenshot:inbox";
    const check = {
      key: "inbox",
      path: "/fixtures/inbox",
      timeoutSeconds: 20,
      interactions: [],
      regionTestId: "inbox-demo",
      excludedTestIds: [],
      evidence: [
        { kind: "screenshot", required: true },
        { kind: "video", required: false },
      ],
    };
    const records = check.evidence.map(({ kind }) => ({
      key: check.key,
      kind,
      path: check.path,
      policy: BROWSER_CAPTURE_POLICY,
      status: "unavailable",
      reason: "runtime_unavailable",
    }));
    function admin(requiredEvidence: string[]) {
      return buildServiceAdminClient(
        serviceTables({
          delivery_policy_revisions: queryableTable({
            ...policyRevisionRow,
            requirements: { ...requirements, requiredEvidence },
          }),
          session_validation_plans: queryableTable({
            ...validationPlan,
            plan: { version: 2, commands: [], browser: [check] },
          }),
          session_browser_verification_receipts: queryableTable({ records }),
        }),
        vi.fn(),
      );
    }

    const required = await loadSessionPrReadinessDetails(
      admin(["tests", browserKey]) as never,
      "sess-1",
    );
    expect(required?.evaluation.state).toBe("blocked");
    expect(required?.evaluation.blockers).toEqual([
      { code: "evidence_unavailable", requirement: browserKey },
    ]);
    expect(required?.evidence?.required).toEqual([
      { key: "tests", status: "passed" },
      { key: browserKey, status: "unavailable" },
    ]);

    const textOnly = await loadSessionPrReadinessDetails(admin(["tests"]) as never, "sess-1");
    expect(textOnly?.evaluation.state).toBe("ready");
  });

  it.each(["screenshot", "video"] as const)("verifies %s readiness", async (kind) => {
    const visualKey = `browser:${kind}:inbox`;
    const browserSessionId = "10000000-0000-4000-8000-000000000006";
    const extension = kind === "video" ? "webm" : "png";
    const contentType = kind === "video" ? "video/webm" : "image/png";
    const bytes =
      kind === "video"
        ? Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.alloc(40)])
        : Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC",
            "base64",
          );
    const time = {
      startedAt: "2026-11-06T00:00:00.000Z",
      completedAt: "2026-11-06T00:00:01.000Z",
    };
    const timeline = { durationMs: 500, widthPx: 240, heightPx: 160, frameOffsetsMs: [0] };
    const browserAsset = {
      id: assetId,
      run_id: runId,
      session_id: browserSessionId,
      workspace_id: workspaceId,
      storage_path: `${workspaceId}/${runId}/browser/${assetId}.${extension}`,
      content_type: contentType,
      size_bytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      ...(kind === "video"
        ? {
            duration_ms: timeline.durationMs,
            width_px: timeline.widthPx,
            height_px: timeline.heightPx,
            frame_offsets_ms: timeline.frameOffsetsMs,
            capture_started_at: time.startedAt,
            capture_completed_at: time.completedAt,
          }
        : {}),
    };
    const check = {
      key: "inbox",
      path: "/fixtures/inbox",
      timeoutSeconds: 20,
      interactions: [],
      regionTestId: "inbox",
      excludedTestIds: [],
      evidence: [{ kind, required: true }],
    };

    const tables = serviceTables({
      session_git_checkpoints: queryableTable({
        ...exactAttempt,
        session_id: browserSessionId,
        output_sha: shaB,
      }),
      session_validation_evidence: queryableTable(null),
      delivery_policy_revisions: queryableTable({
        ...policyRevisionRow,
        requirements: { ...requirements, requiredEvidence: [visualKey] },
      }),
      session_validation_plans: queryableTable({
        ...validationPlan,
        session_id: browserSessionId,
        plan: { version: 2, commands: [], browser: [check] },
      }),
      session_browser_verification_receipts: queryableTable({
        records: [
          {
            key: check.key,
            kind,
            ...(kind === "video" ? time : {}),
            path: check.path,
            policy: BROWSER_CAPTURE_POLICY,
            status: "captured",
            browserSessionId: "10000000-0000-4000-8000-000000000123",
            manifest: {
              assetId,
              sha256: browserAsset.sha256,
              sizeBytes: bytes.byteLength,
              contentType,
              ...(kind === "video" ? timeline : {}),
            },
          },
        ],
      }),
      session_browser_verification_assets: queryableTable([browserAsset]),
    });
    const ready = await loadSessionPrReadinessDetails(
      buildServiceAdminClient(tables, vi.fn(), privateStorage(bytes).storage) as never,
      browserSessionId,
    );
    expect(ready?.evaluation.state).toBe("ready");
    expect(ready?.evidence?.required).toEqual([{ key: visualKey, status: "passed" }]);

    const staleTree = privateStorage(bytes);
    await expect(
      evaluateExactRunValidationEvidence({
        admin: buildServiceAdminClient(tables, vi.fn(), staleTree.storage) as never,
        source: {
          ...exactAttempt,
          session_id: browserSessionId,
          output_sha: shaB,
          validation_tree_sha: shaA,
        },
        requiredKeys: [visualKey],
      }),
    ).resolves.toEqual([{ key: visualKey, status: "stale" }]);
    expect(staleTree.download).not.toHaveBeenCalled();

    const pendingRemoval = privateStorage(bytes);
    const withheld = await loadSessionPrReadinessDetails(
      buildServiceAdminClient(
        {
          ...tables,
          session_browser_asset_withholdings: queryableTable({
            asset_id: assetId,
            workspace_id: workspaceId,
            session_id: browserSessionId,
            run_id: runId,
            state: "erased",
            recorded_at: "2026-11-06T00:02:00.000Z",
            purged_at: null,
          }),
        },
        vi.fn(),
        pendingRemoval.storage,
      ) as never,
      browserSessionId,
    );
    expect(withheld?.evaluation.state).toBe("blocked");
    expect(withheld?.evidence?.required).toEqual([{ key: visualKey, status: "unavailable" }]);
    expect(withheld?.evaluation.blockers).toEqual([
      { code: "evidence_unavailable", requirement: visualKey },
    ]);
    expect(pendingRemoval.download).not.toHaveBeenCalled();

    const tampered = Buffer.from(bytes);
    tampered[30] ^= 0xff;
    const blocked = await loadSessionPrReadinessDetails(
      buildServiceAdminClient(tables, vi.fn(), privateStorage(tampered).storage) as never,
      browserSessionId,
    );
    expect(blocked?.evaluation.state).toBe("blocked");
    expect(blocked?.evaluation.blockers).toEqual([
      { code: "evidence_unavailable", requirement: visualKey },
    ]);
    // A failed read is not evidence that the receipts or captures are missing.
    for (const table of [
      "session_browser_verification_receipts",
      "session_browser_verification_assets",
    ] as const) {
      const unreadable = privateStorage(bytes);
      await expect(
        loadSessionPrReadinessDetails(
          buildServiceAdminClient(
            { ...tables, [table]: failingTable() },
            vi.fn(),
            unreadable.storage,
          ) as never,
          browserSessionId,
        ),
      ).rejects.toThrow(
        table === "session_browser_verification_assets"
          ? "Browser verification assets are unavailable."
          : "Browser verification receipts are unavailable.",
      );
      expect(unreadable.download).not.toHaveBeenCalled();
    }
    if (kind === "video") {
      const mismatchedTables = {
        ...tables,
        session_browser_verification_assets: queryableTable([{ ...browserAsset, width_px: 242 }]),
      };
      const mismatched = await loadSessionPrReadinessDetails(
        buildServiceAdminClient(mismatchedTables, vi.fn(), privateStorage(bytes).storage) as never,
        browserSessionId,
      );
      expect(mismatched?.evaluation.blockers).toEqual([
        { code: "evidence_unavailable", requirement: visualKey },
      ]);
    }
  });

  it.each(["plan", "deleted-stage"])(
    "targets session-wide blocking feedback on a historical %s artifact",
    async (stageSlug) => {
      const threads = countableTable(3, [
        {
          id: "thread-old",
          artifact_id: "artifact-old",
          artifact_version: 1,
          stage_slug: stageSlug,
        },
      ]);
      const admin = buildServiceAdminClient(
        serviceTables({ artifact_review_threads: threads }),
        vi.fn(),
      );
      const details = await loadSessionPrReadinessDetails(admin as never, "sess-1");
      expect(details?.artifactBlockingCount).toBe(3);
      expect(details?.artifactBlockingTarget).toEqual({
        threadId: "thread-old",
        artifactId: "artifact-old",
        artifactVersion: 1,
        stageSlug,
      });
      expect(details?.evaluation.blockers).toContainEqual({
        code: "artifact_blocking_feedback_open",
      });
      expect(threads.select).toHaveBeenCalledWith("id, artifact_id, artifact_version, stage_slug", {
        count: "exact",
      });
      const query = threads.select.mock.results[0]!.value;
      expect(query.eq.mock.calls).toEqual([
        ["workspace_id", workspaceId],
        ["session_id", "sess-1"],
        ["kind", "blocking"],
        ["status", "open"],
      ]);
      expect(query.order.mock.calls).toEqual([
        ["created_at", { ascending: true }],
        ["id", { ascending: true }],
      ]);
      expect(query.limit).toHaveBeenCalledWith(1);
    },
  );

  it("withholds predecessor observation detail after the canonical PR epoch changes", async () => {
    const admin = buildServiceAdminClient(
      serviceTables({
        session_pr_sync: queryableTable({
          status: "synced",
          current_epoch_id: "epoch-2",
        }),
        session_pr_epochs: queryableTable({
          id: "epoch-2",
          pr_number: 600,
          pr_url: "https://github.com/acme/app/pull/600",
          repository_id: "repo-1",
        }),
        session_pr_verification_observations: queryableTable({
          ...githubObservationRow,
          payload: {
            ...richGithubPayload,
            pr: { ...richGithubPayload.pr, state: "merged" },
          } as never,
        }),
      }),
      vi.fn(),
    );
    const details = await loadSessionPrReadinessDetails(admin as never, "sess-1");
    expect(details?.observationStale).toBe(true);
    expect(details?.evaluation.state).toBe("unknown");
    expect(details?.evaluation.blockers).toContainEqual({ code: "pr_epoch_changed" });
    expect(details?.pr).toMatchObject({
      number: 600,
      url: "https://github.com/acme/app/pull/600",
      headSha: null,
      baseSha: null,
      observedAt: null,
    });
    expect(details?.checks).toEqual([
      { context: "CI", appId: null, sources: ["policy"], status: "unknown" },
    ]);
    expect(details?.review).toBeNull();
    expect(details?.sourceObservationId).toBeNull();
  });

  it("labels a changed head as blocked and keeps the observed head visible", async () => {
    const admin = buildServiceAdminClient(
      serviceTables({
        session_pr_verification_observations: queryableTable({
          ...githubObservationRow,
          head_sha: shaC,
          payload: {
            ...richGithubPayload,
            pr: { ...richGithubPayload.pr, headSha: shaC },
          } as never,
        }),
      }),
      vi.fn(),
    );
    const details = await loadSessionPrReadinessDetails(admin as never, "sess-1");
    expect(details?.evaluation.state).toBe("blocked");
    expect(details?.evaluation.blockers).toContainEqual({
      code: "pr_head_checkpoint_mismatch",
    });
    expect(details?.pr?.headSha).toBe(shaC);
  });

  it("reports failed required checks and missing evidence without inventing success", async () => {
    const admin = buildServiceAdminClient(
      serviceTables({
        session_pr_verification_observations: queryableTable({
          ...githubObservationRow,
          payload: {
            ...richGithubPayload,
            checks: "blocked",
            blockers: [
              { code: "github_required_check_failed", requirement: "CI" },
              { code: "github_required_check_pending", requirement: "ci-extra" },
            ],
            requiredChecks: [
              { context: "CI", appId: null, source: "policy" },
              { context: "ci-extra", appId: null, source: "ruleset" },
            ],
          } as never,
        }),
        session_validation_evidence: queryableTable(null),
      }),
      vi.fn(),
    );
    const details = await loadSessionPrReadinessDetails(admin as never, "sess-1");
    expect(details?.evaluation.state).toBe("blocked");
    expect(details?.checks).toEqual([
      { context: "CI", appId: null, sources: ["policy"], status: "failed" },
      { context: "ci-extra", appId: null, sources: ["ruleset"], status: "pending" },
    ]);
    expect(details?.evidence?.required).toEqual([{ key: "tests", status: "missing" }]);
    expect(details?.evidence?.records).toEqual([]);
  });

  describe("required check statuses", () => {
    const check = (context: string, source = "ruleset") => ({ context, appId: null, source });
    const statuses = async (payload: Record<string, unknown>) => {
      const admin = buildServiceAdminClient(
        serviceTables({
          session_pr_verification_observations: queryableTable({
            ...githubObservationRow,
            payload: { ...richGithubPayload, ...payload } as never,
          }),
        }),
        vi.fn(),
      );
      const details = await loadSessionPrReadinessDetails(admin as never, "sess-1");
      return Object.fromEntries(details!.checks.map((item) => [item.context, item.status]));
    };

    it.each(["blocked", "checking", "unknown"])(
      "shows a passed check as passed while another makes the checks %s",
      async (checks) => {
        expect(
          await statuses({
            checks,
            requiredChecks: [check("lint"), check("test")],
            blockers: [{ code: "github_required_check_failed", requirement: "test" }],
          }),
        ).toEqual({ lint: "passed", test: "failed" });
      },
    );

    it("never shows a check as passed because its problem is past the blocker limit", async () => {
      const failing = Array.from({ length: 70 }, (_, index) => `check-${index}`);
      expect(
        await statuses({
          checks: "blocked",
          requiredChecks: [...failing, "lint"].map((context) => check(context)),
          blockers: failing.map((requirement) => ({
            code: "github_required_check_failed",
            requirement,
          })),
        }),
      ).toEqual({
        ...Object.fromEntries(failing.map((context) => [context, "failed"])),
        lint: "passed",
      });
    });

    it("keeps a check whose GitHub App could not be verified unknown", async () => {
      expect(
        await statuses({
          checks: "unknown",
          requiredChecks: [check("lint"), check("test")],
          blockers: [{ code: "github_required_check_source_unknown", requirement: "lint" }],
        }),
      ).toEqual({ lint: "unknown", test: "passed" });
    });

    it("does not guess when the observation did not list the checks it read", async () => {
      expect(await statuses({ checks: "blocked", requiredChecks: undefined })).toEqual({
        CI: "unknown",
      });
    });
  });

  describe("what an automatic repair is for", () => {
    const heldArtifact = "77777777-7777-4777-8777-777777777777";
    const thread = { key: "t1", threadId: "PRRT_1", rootCommentId: 1, lastCommentId: 1 };
    const load = async (outcome: string, repairs: unknown) => {
      const from = vi.fn();
      const tables = serviceTables({
        sessions: queryableTable({
          id: "sess-1",
          workspace_id: workspaceId,
          pipeline_id: "pipe-1",
          artifact_review_revision: 3,
          current_stage_id: "stage-2",
          current_artifact_id: heldArtifact,
        }),
        session_pr_sync: queryableTable({
          status: "synced",
          current_epoch_id: "epoch-1",
          review_hold_artifact_id: heldArtifact,
          review_hold_started_at: "2026-11-06T00:00:00Z",
          review_hold_deadline_at: "2026-11-06T00:30:00Z",
          review_hold_observed_at: "2026-11-06T00:10:00Z",
          review_hold_released_at: "2026-11-06T00:10:00Z",
          review_hold_outcome: outcome,
          // The pipeline repairs comments only, so failed CI stays recorded but unrepaired.
          review_hold_blockers: [
            { code: "github_check_failed", class: "repairable", requirement: "e2e" },
            { code: "github_automated_review_thread_unaddressed", class: "repairable" },
          ],
        }),
        session_review_repairs: repairs,
      });
      const admin = buildServiceAdminClient(tables, vi.fn());
      const read = admin.from;
      admin.from = (table) => {
        from(table);
        return read(table);
      };
      const details = await loadSessionPrReadinessDetails(admin as never, "sess-1");
      return { details, reasons: details?.reviewHold?.repairReasons, from };
    };

    it.each([
      [{ reason: "review_comments", review_threads: [thread] }, ["review_comments"]],
      [{ reason: "ci_failure", review_threads: [] }, ["ci_failure"]],
      [{ reason: "ci_failure", review_threads: [thread] }, ["ci_failure", "review_comments"]],
    ])("comes from the repair that started: %j", async (repair, reasons) => {
      expect((await load("repair_started", queryableTable([repair]))).reasons).toEqual(reasons);
    });

    it("is absent when no repair started, without reading any", async () => {
      const { reasons, from } = await load("not_waiting", failingTable());
      expect(reasons).toBeUndefined();
      expect(from).not.toHaveBeenCalledWith("session_review_repairs");
    });

    it("does not hide the other evidence when it cannot be read", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const { details, reasons } = await load("repair_started", failingTable());
      expect(reasons).toBeUndefined();
      expect(details).toMatchObject({ reviewHold: { outcome: "repair_started" } });
      expect(details?.checks).not.toHaveLength(0);
      expect(logged).toHaveBeenCalledOnce();
      logged.mockRestore();
    });

    it("is absent when the repair record is missing", async () => {
      expect((await load("repair_started", queryableTable([]))).reasons).toBeUndefined();
    });
  });

  it("returns null when the pipeline has no delivery policy", async () => {
    const admin = buildServiceAdminClient(
      serviceTables({ delivery_policies: queryableTable(null) }),
      vi.fn(),
    );
    expect(await loadSessionPrReadinessDetails(admin as never, "sess-1")).toBeNull();
  });
});

describe("worker readiness drain", () => {
  it("filters archived sessions before the batch limit so completed history cannot starve active sessions", async () => {
    const filters: Array<{ kind: string; column: string; value: unknown }> = [];
    let selectColumns = "";
    const builder = {
      eq: (column: string, value: unknown) => {
        filters.push({ kind: "eq", column, value });
        return builder;
      },
      not: (column: string, _operator: string, value: unknown) => {
        filters.push({ kind: "not", column, value });
        return builder;
      },
      is: (column: string, value: unknown) => {
        filters.push({ kind: "is", column, value });
        return builder;
      },
      order: () => builder,
      limit: async () => ({ data: [], error: null }),
    };
    const rpc = vi.fn();
    const admin = buildServiceAdminClient(
      {
        session_pr_refresh_queue: {
          select: (columns: string) => {
            selectColumns = columns;
            return builder;
          },
        },
      },
      rpc,
    );
    const result = await reconcilePrReadiness(admin as never);
    expect(result).toEqual({ evaluated: 0, recorded: 0, failed: 0 });
    expect(selectColumns).toContain("sessions!inner(archived_at)");
    expect(filters).toContainEqual({ kind: "eq", column: "status", value: "current" });
    expect(filters).toContainEqual({ kind: "not", column: "last_observation_id", value: null });
    expect(filters).toContainEqual({ kind: "is", column: "session.archived_at", value: null });
  });

  it("skips already-consumed work without occupying the evaluation budget", async () => {
    const rpc = vi.fn();
    // The latest readiness decision is newer than the consumed GitHub
    // observation, so the drain skips this session without evaluating.
    let mode: "readiness" | "byId" | null = null;
    const observationsBuilder = {
      eq: (column: string) => {
        if (column === "source") mode = "readiness";
        if (column === "id") mode = "byId";
        return observationsBuilder;
      },
      order: () => observationsBuilder,
      limit: async () => ({
        data:
          mode === "readiness"
            ? [{ id: "obs-ready", created_at: "2026-11-06T01:00:00Z", source: "readiness" }]
            : null,
        error: null,
      }),
      maybeSingle: async () => ({
        data: mode === "byId" ? { id: "obs-github", created_at: "2026-11-06T00:00:00Z" } : null,
        error: null,
      }),
    };
    const tables = {
      session_pr_refresh_queue: (() => {
        const queueRow = {
          session_id: "sess-active",
          workspace_id: workspaceId,
          status: "current",
          last_observation_id: "obs-github",
          session: { archived_at: null },
        };
        const queueBuilder = {
          eq: () => queueBuilder,
          not: () => queueBuilder,
          is: () => queueBuilder,
          order: () => queueBuilder,
          limit: async () => ({ data: [queueRow], error: null }),
          maybeSingle: async () => ({ data: queueRow, error: null }),
        };
        return { select: () => queueBuilder };
      })(),
      session_pr_verification_observations: { select: () => observationsBuilder },
    };
    const admin = buildServiceAdminClient(tables, rpc);
    const result = await reconcilePrReadiness(admin as never);
    expect(result).toEqual({ evaluated: 0, recorded: 0, failed: 0 });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("records a waiting final-stage decision behind sessions that record none", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: githubObservationRow, error: null });
    const session = {
      workspace_id: workspaceId,
      pipeline_id: "pipe-1",
      artifact_review_revision: 3,
    };
    const ids = [...Array.from({ length: 10 }, (_, index) => `sess-early-${index}`), "sess-1"];
    const queueRow = { status: "current", last_observation_id: "obs-github" };
    const queue = queryableTable(queueRow).select();
    const admin = buildServiceAdminClient(
      serviceTables({
        session_pr_refresh_queue: {
          select: () => ({
            ...queue,
            eq: (column: string) =>
              column === "status"
                ? queryableTable(ids.map((session_id) => ({ ...queueRow, session_id }))).select()
                : queue,
          }),
        },
        sessions: {
          select: () => ({
            eq: (_column: string, id: string) =>
              queryableTable({
                ...session,
                id,
                current_stage_id: id === "sess-1" ? "stage-2" : "stage-1",
              }).select(),
          }),
        },
        session_pr_verification_observations: {
          select: () => ({
            eq: (_column: string, value: string) => ({
              ...queryableTable(githubObservationRow).select(),
              // No session has a readiness decision yet.
              eq: () => queryableTable(value === "obs-github" ? githubObservationRow : []).select(),
            }),
          }),
        },
      }),
      rpc,
    );
    expect(await reconcilePrReadiness(admin as never)).toMatchObject({ recorded: 1, failed: 0 });
  });
});

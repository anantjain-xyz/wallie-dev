import { reviewEvidenceDeliverySchema } from "@/lib/pipeline/review-delivery-contracts";

/** A parsed code-delivery payload with nothing observed yet; override what a test varies. */
export function reviewDelivery(overrides: Record<string, unknown> = {}) {
  const dimensions = ["githubAccess", "identity", "checks", "reviews", "threads", "evidence"];
  return reviewEvidenceDeliverySchema.parse({
    approvalGated: true,
    artifactBlockingCount: 0,
    checks: [],
    evaluation: {
      blockers: [],
      dimensions: Object.fromEntries(
        [...dimensions, "mergeability"].map((name) => [name, "passed"]),
      ),
      state: "ready",
      summary: null,
    },
    evidence: null,
    finalStage: true,
    observationStale: false,
    policyRevisionId: "30000000-0000-4000-8000-000000000000",
    pr: null,
    refresh: { canRefresh: true, lastErrorCode: null, status: "current", updatedAt: null },
    requirements: {
      deliveryMode: "code",
      freshnessSeconds: 3600,
      minimumApprovals: 0,
      requireArtifactApprovalForDelivery: true,
      requireCodeOwnerReview: false,
      requireResolvedThreads: true,
      requiredChecks: [],
      requiredEvidence: [],
      version: 1,
    },
    review: null,
    sourceObservationId: null,
    ...overrides,
  });
}

/**
 * A code delivery with its PR, checks, review and evidence all passed, as the server sends it.
 * Left unparsed so that a test can tell when the schema drops one of these fields.
 */
export function readyReviewDelivery(overrides: Record<string, unknown> = {}) {
  const sha = "a".repeat(40);
  const baseSha = "b".repeat(40);
  return {
    requirements: {
      version: 1,
      deliveryMode: "code",
      requiredChecks: ["CI"],
      minimumApprovals: 1,
      requireCodeOwnerReview: false,
      requireResolvedThreads: true,
      requiredEvidence: ["tests"],
      freshnessSeconds: 3600,
      requireArtifactApprovalForDelivery: true,
    },
    policyRevisionId: "33333333-3333-4333-8333-333333333333",
    finalStage: true,
    approvalGated: true,
    observationStale: false,
    evaluation: {
      state: "ready",
      blockers: [],
      dimensions: {
        githubAccess: "passed",
        identity: "passed",
        checks: "passed",
        reviews: "passed",
        threads: "passed",
        evidence: "passed",
        mergeability: "passed",
      },
      summary: {
        githubAccess: "available",
        checks: "passed",
        reviews: "passed",
        evidence: "passed",
        threads: "passed",
      },
    },
    pr: {
      repositoryFullName: "acme/app",
      repositoryUrl: "https://github.com/acme/app",
      number: 42,
      url: "https://github.com/acme/app/pull/42",
      state: "open",
      draft: false,
      headSha: sha,
      baseSha,
      observedAt: "2026-11-06T00:00:00Z",
    },
    checks: [{ context: "CI", appId: null, sources: ["policy"], status: "passed" }],
    review: {
      decision: "APPROVED",
      currentHeadApprovals: 1,
      minimumApprovals: 1,
      codeOwnersRequired: false,
      requireResolvedThreads: true,
      unresolvedThreads: 0,
      mergeStateStatus: "CLEAN",
      protection: "verified",
    },
    evidence: {
      runId: "55555555-5555-4555-8555-555555555555",
      commitSha: sha,
      validationTreeSha: baseSha,
      createdAt: "2026-11-06T00:00:00Z",
      required: [{ key: "tests", status: "passed" }],
      records: [
        {
          key: "tests",
          command: "pnpm test",
          provenance: "harness",
          status: "passed",
          exitCode: 0,
          startedAt: "2026-11-06T00:00:00Z",
          completedAt: "2026-11-06T00:01:00Z",
          commitSha: sha,
          treeSha: baseSha,
          finalCommitSha: sha,
          finalTreeSha: baseSha,
          reportKeys: ["tests/report"],
          missingRequiredReports: [],
        },
      ],
      assets: [
        {
          id: "66666666-6666-4666-8666-666666666666",
          key: "tests/report",
          kind: "report",
          required: true,
          sizeBytes: 128,
          downloadUrl:
            "/api/sessions/11111111-1111-4111-8111-111111111111/validation-evidence/assets/66666666-6666-4666-8666-666666666666",
        },
      ],
    },
    artifactBlockingCount: 0,
    refresh: {
      status: "current",
      lastErrorCode: null,
      updatedAt: "2026-11-06T00:01:00Z",
      canRefresh: true,
    },
    sourceObservationId: "44444444-4444-4444-8444-444444444444",
    ...overrides,
  };
}

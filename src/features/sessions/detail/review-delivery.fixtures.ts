import { reviewEvidenceDeliverySchema } from "./review-evidence-contracts";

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

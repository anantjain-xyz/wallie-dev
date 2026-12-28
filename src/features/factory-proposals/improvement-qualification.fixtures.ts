import type { FactoryImprovementValidationReceipt } from "@/lib/factory-proposals/validation-contracts";

const id = (slot: number) => `63800000-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const proposalId = id(1);
const proposalRevisionId = id(2);
const targetedRevisionId = id(3);
const holdoutRevisionId = id(4);
export const targetedExperimentId = id(5);
export const holdoutExperimentId = id(6);

/** A validation receipt; `pending` leaves four targeted pairs unfinished. */
export function receipt(
  status: FactoryImprovementValidationReceipt["status"],
  pending = false,
): FactoryImprovementValidationReceipt {
  const base = { activationNumber: 3, revisionId: id(7), digest: "a".repeat(64) };
  const candidate = { revisionId: id(8), digest: "b".repeat(64) };
  const baseline = {
    candidateKey: "c".repeat(64),
    plannedTrials: 6,
    resolvedTrials: 6,
    passes: 6,
    measuredCostTrials: 6,
    measuredLatencyTrials: 6,
    passRateBps: 10_000,
    meanCostUsd: 0.05,
    p95LatencyMs: 1500,
  };
  const comparison = {
    suiteRevisionId: targetedRevisionId,
    experimentId: targetedExperimentId,
    scheduleState: "active",
    status: status === "stale" ? "inconclusive" : status,
    reasons: [],
    independentTasks: 2,
    plannedPairs: 6,
    resolvedPairs: 6,
    coverageBps: 10_000,
    regressions: 0,
    baseline,
    candidate: { ...baseline, candidateKey: "d".repeat(64) },
  } satisfies FactoryImprovementValidationReceipt["targeted"];
  return {
    id: id(9),
    proposalId,
    proposalRevisionId,
    requestId: id(10),
    authorMemberId: id(11),
    createdAt: "2026-11-22T05:00:00Z",
    asOf: "2026-11-22T05:01:00Z",
    base,
    candidate,
    policyRevisionId: id(12),
    scorerRevisionId: id(13),
    axes: [
      { definitionRevisionId: base.revisionId, qualificationId: id(14), workerRuntime: "workerd" },
      {
        definitionRevisionId: candidate.revisionId,
        qualificationId: id(15),
        workerRuntime: "workerd",
      },
    ],
    execution: {
      repetitions: 3,
      seed: 74,
      timeoutMs: 120_000,
      inferenceConnectionRevision: id(16),
      executionReserveUsd: 0.1,
      evaluationReserveUsd: 0.01,
      evaluationBudgetLimitUsd: 1,
      targetedBudgetLimitUsd: 2,
      holdoutBudgetLimitUsd: 3,
      factoryConcurrencyLimit: 2,
      maxAdmittedTrials: 25,
    },
    thresholds: {
      minimumIndependentTasks: 2,
      minimumCoverageBps: 9000,
      minimumCandidatePassRateBps: 7500,
      maxPassRateDropBps: 0,
      maxMeanCostIncreaseBps: 1000,
      maxP95LatencyIncreaseBps: 1500,
    },
    status,
    reasons: status === "stale" ? ["stale_proposal"] : [],
    targeted: {
      ...comparison,
      reasons: pending ? ["pending_work"] : [],
      resolvedPairs: pending ? 2 : 6,
    },
    holdout: {
      ...comparison,
      suiteRevisionId: holdoutRevisionId,
      experimentId: holdoutExperimentId,
    },
  };
}

export const suites = new Map([
  [targetedRevisionId, { suiteId: "targeted-suite", name: "Fixture targeted suite" }],
  [holdoutRevisionId, { suiteId: "held-out-suite", name: "Fixture held-out suite" }],
]);

/** Both comparisons with unfinished trials and the reasons the database records for them. */
export function unfinishedReceipt(
  scheduleState: "active" | "paused",
): FactoryImprovementValidationReceipt {
  const value = receipt("inconclusive");
  const reasons = [
    "insufficient_independent_tasks",
    "insufficient_coverage",
    "pending_work",
    "unknown_quality",
  ];
  const unmeasured = {
    resolvedTrials: 1,
    passRateBps: null,
    meanCostUsd: null,
    p95LatencyMs: null,
  };
  const unfinish = (comparison: FactoryImprovementValidationReceipt["targeted"]) => ({
    ...comparison,
    scheduleState,
    reasons,
    independentTasks: 1,
    resolvedPairs: 1,
    coverageBps: 1667,
    baseline: { ...comparison.baseline, ...unmeasured },
    candidate: { ...comparison.candidate, ...unmeasured },
  });
  return {
    ...value,
    reasons,
    targeted: unfinish(value.targeted),
    holdout: unfinish(value.holdout),
  };
}

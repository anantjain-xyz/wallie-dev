import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { FactoryImprovementValidationReceipt } from "@/lib/factory-proposals/validation-contracts";

import { ImprovementQualification } from "./improvement-qualification";

const id = (slot: number) => `63800000-0000-4000-8000-${String(slot).padStart(12, "0")}`;
const proposalId = id(1);
const proposalRevisionId = id(2);
const targetedRevisionId = id(3);
const holdoutRevisionId = id(4);
const targetedExperimentId = id(5);
const holdoutExperimentId = id(6);

function receipt(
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

const suites = new Map([
  [targetedRevisionId, { suiteId: "targeted-suite", name: "Fixture targeted suite" }],
  [holdoutRevisionId, { suiteId: "held-out-suite", name: "Fixture held-out suite" }],
]);

function qualification(
  receiptValue: FactoryImprovementValidationReceipt | null | undefined,
  canManage = true,
) {
  return renderToStaticMarkup(
    <ImprovementQualification
      baseActivationNumber={3}
      canManage={canManage}
      factoryId="fixture-factory"
      receipt={receiptValue}
      suites={suites}
      workspaceSlug="test"
    />,
  );
}

it("shows both pinned comparisons with links to their benchmark pages", () => {
  const html = qualification(receipt("qualified"));
  expect(html).toContain('id="benchmark-qualification"');
  expect(html).toContain("Qualified");
  expect(html).toContain(
    `/targeted-suite/comparisons/${targetedExperimentId}?factory=fixture-factory`,
  );
  expect(html).toContain(
    `/held-out-suite/comparisons/${holdoutExperimentId}?factory=fixture-factory`,
  );
  expect(html).toContain("Fixture targeted suite");
  expect(html).toContain("6 of 6");
  expect(html).toContain("As of");
});

it("falls back to plain labels when a suite name could not be read", () => {
  const html = renderToStaticMarkup(
    <ImprovementQualification
      baseActivationNumber={3}
      canManage
      factoryId="fixture-factory"
      receipt={receipt("qualified")}
      suites={new Map()}
      workspaceSlug="test"
    />,
  );
  expect(html).toContain("Suite name unavailable");
  expect(html).not.toContain("/comparisons/");
});

it("keeps not run, unavailable and restricted distinct", () => {
  expect(qualification(null)).toContain("Not run yet.");
  expect(qualification(null)).toContain("Not run");
  expect(qualification(undefined)).toContain("Could not load qualification");
  const restricted = qualification(receipt("qualified"), false);
  expect(restricted).toContain("Factory managers can see qualification results");
  expect(restricted).not.toContain("/comparisons/");
});

it.each([
  ["inconclusive", true, "Qualifying"],
  ["inconclusive", false, "Inconclusive"],
  ["failed", false, "Failed"],
  ["stale", false, "A newer proposal revision exists."],
] as const)("labels %s receipts by pending work (%s)", (status, pending, expected) => {
  expect(qualification(receipt(status, pending))).toContain(expected);
});

it("shows a candidate pass-rate gain as a rise", () => {
  const value = receipt("qualified");
  value.targeted = {
    ...value.targeted,
    baseline: { ...value.targeted.baseline, passRateBps: 5000 },
    candidate: { ...value.targeted.candidate, passRateBps: 8000 },
  };
  const html = qualification(value);
  expect(html).toContain("50% → 80%");
  expect(html).toContain("↑");
  expect(html).not.toContain("↓");
});

it("shows stored thresholds and allowances at basis-point precision", () => {
  const value = receipt("failed");
  value.thresholds = {
    ...value.thresholds,
    minimumCandidatePassRateBps: 9049,
    maxPassRateDropBps: 4,
    maxMeanCostIncreaseBps: 1000,
  };
  value.targeted = {
    ...value.targeted,
    candidate: { ...value.targeted.candidate, meanCostUsd: 0.05502 },
  };
  const html = qualification(value);
  expect(html).toContain("90.49%");
  expect(html).toContain("0.04 pts");
  expect(html).toContain("over the limit");
});

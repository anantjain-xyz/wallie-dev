import { describe, expect, it } from "vitest";

import {
  routingDraftEvidenceSchema,
  routingEvidenceCost,
  routingEvidenceCostLabels,
} from "./draft-contracts";

const fixtureId = (n: number) => `56200000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const common = {
  experimentId: fixtureId(1),
  candidateKey: "a".repeat(64),
  suite: { id: fixtureId(2), revisionId: fixtureId(3), purpose: "holdout", name: "Delivery" },
  scorerRevisionId: fixtureId(4),
  scorerName: "Delivery scorer",
  taskClassName: "Invoice delivery",
  definitionDigest: "c".repeat(64),
  replayPolicyRevisionId: fixtureId(5),
  replayPolicyDigest: "b".repeat(64),
  ruleId: fixtureId(6),
  capturedAt: "2026-12-03T10:00:00Z",
  qualityPassRateBps: 9_000,
  resolvedTrials: 5,
  constraints: {
    qualityFloorBps: 8_000,
    minResolvedTrials: 5,
    maxMeanCostUsd: 0.1,
    maxLatencyMs: null,
    minConfidenceBps: null,
  },
  p95WallLatencyMs: 1_200,
  isRecommended: true,
};
const measured = { ...common, version: 1, measuredMeanCostUsd: "0.08" };
const priced = {
  ...common,
  version: 2,
  meanCostUsd: "0.03522",
  costProvenance: "priced",
  priceRevisionIds: [fixtureId(7)],
};

describe("routing draft evidence receipts", () => {
  it("keeps measured receipts in their original shape", () => {
    const evidence = routingDraftEvidenceSchema.parse(measured);
    expect(routingEvidenceCost(evidence)).toEqual({
      provenance: "measured",
      meanCostUsd: "0.08",
      priceRevisionIds: [],
    });
    expect(routingEvidenceCostLabels.measured).toBe("Measured mean cost");
  });

  it("reads priced receipts with their pinned price revision", () => {
    const evidence = routingDraftEvidenceSchema.parse(priced);
    expect(routingEvidenceCost(evidence)).toEqual({
      provenance: "priced",
      meanCostUsd: "0.03522",
      priceRevisionIds: [fixtureId(7)],
    });
    expect(routingEvidenceCostLabels.priced).toBe("Priced mean cost");
  });

  it.each([
    { ...measured, costProvenance: "priced" },
    { ...priced, measuredMeanCostUsd: "0.03522" },
    { ...priced, costProvenance: "measured" },
    { ...priced, priceRevisionIds: [] },
    { ...priced, version: 1 },
  ])("rejects a receipt that mixes measured and priced cost: %#", (receipt) => {
    expect(routingDraftEvidenceSchema.safeParse(receipt).success).toBe(false);
  });

  it("keeps the stage a per-stage receipt's evidence came from, on either cost format", () => {
    for (const receipt of [measured, priced]) {
      const evidence = routingDraftEvidenceSchema.parse({ ...receipt, evidenceStageSlug: "plan" });
      expect(evidence.evidenceStageSlug).toBe("plan");
    }
    // Receipts without a stage are unchanged and still parse without one.
    expect(routingDraftEvidenceSchema.parse(measured)).not.toHaveProperty("evidenceStageSlug");
    expect(
      routingDraftEvidenceSchema.safeParse({ ...measured, evidenceStageSlug: "" }).success,
    ).toBe(false);
  });
});

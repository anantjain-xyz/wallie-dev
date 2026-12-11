import { describe, expect, it } from "vitest";

import {
  orderRoutingDraftReceipts,
  routingDraftEvidenceSchema,
  routingDraftReceiptFor,
  routingDraftReceiptsSchema,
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

describe("routing draft receipts", () => {
  const plan = { ...measured, ruleId: fixtureId(8) };
  const build = { ...priced, ruleId: fixtureId(9) };

  it("keeps one receipt per rule, of either cost format", () => {
    expect(routingDraftReceiptsSchema.parse([plan, build])).toHaveLength(2);
    expect(
      routingDraftReceiptsSchema.safeParse([plan, { ...plan, candidateKey: "d".repeat(64) }])
        .success,
    ).toBe(false);
    expect(routingDraftReceiptsSchema.parse([])).toEqual([]);
  });

  it("holds a receipt for every rule a policy can have", () => {
    const receipts = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ ...plan, ruleId: fixtureId(1_000 + index) }));
    expect(routingDraftReceiptsSchema.parse(receipts(100))).toHaveLength(100);
    expect(routingDraftReceiptsSchema.safeParse(receipts(101)).success).toBe(false);
  });

  it("finds the receipt of the rule in question", () => {
    const receipts = routingDraftReceiptsSchema.parse([plan, build]);
    expect(routingDraftReceiptFor(receipts, fixtureId(9))?.version).toBe(2);
    expect(routingDraftReceiptFor(receipts, fixtureId(10))).toBeUndefined();
    expect(routingDraftReceiptFor(undefined, fixtureId(8))).toBeUndefined();
    expect(routingDraftReceiptFor(receipts, undefined)).toBeUndefined();
  });

  it("orders receipts by their rules, with receipts of unlisted rules last", () => {
    const stray = { ...measured, ruleId: fixtureId(1) };
    const receipts = routingDraftReceiptsSchema.parse([stray, plan, build]);
    expect(
      orderRoutingDraftReceipts(receipts, [fixtureId(9), fixtureId(8)]).map(({ ruleId }) => ruleId),
    ).toEqual([fixtureId(9), fixtureId(8), fixtureId(1)]);
  });
});

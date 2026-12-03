import { describe, expect, it } from "vitest";

import {
  buildFrontier,
  fixtureId,
} from "@/features/factory-benchmarks/benchmark-comparison.fixtures";

import { benchmarkFrontierSchema } from "./frontier-contracts";

const priceRevision = { id: fixtureId(90), revision: 1, createdAt: "2026-12-03T10:00:00Z" };

function pricedFrontier() {
  return buildFrontier([
    {
      position: 1,
      model: "gpt-priced",
      pass: 12,
      cost: "0.035",
      range: null,
      status: "frontier",
      recommended: true,
      pricedTrials: 12,
      pricedUsd: "0.0044",
      priceRevision,
    },
  ]);
}

describe("benchmark frontier cost provenance", () => {
  it("labels a candidate and recommendation with priced trials as priced", () => {
    const frontier = pricedFrontier();
    expect(frontier.policy.revision).toBe("measured-or-priced-usd-v2");
    expect(frontier.items[0].cost.provenance).toBe("priced");
    expect(frontier.items[0].priceRevision).toEqual(priceRevision);
    expect(frontier.recommendation.costProvenance).toBe("priced");
  });

  it("keeps a measured-only candidate measured", () => {
    const frontier = buildFrontier([
      {
        position: 1,
        model: "gpt-measured",
        pass: 12,
        cost: "0.2",
        range: null,
        status: "frontier",
      },
    ]);
    expect(frontier.items[0].cost).toMatchObject({
      provenance: "measured",
      pricedTrials: 0,
      pricedUsd: null,
    });
    expect(frontier.items[0].priceRevision).toBeNull();
  });

  it.each([
    ["priced provenance without priced trials", { pricedTrials: 0, pricedUsd: null }],
    ["measured provenance with priced trials", { provenance: "measured" }],
    ["a provenance without a complete mean", { meanCostUsd: null }],
    ["priced trials without priced dollars", { pricedUsd: null }],
  ])("rejects %s", (_label, override) => {
    const frontier = pricedFrontier();
    const item = { ...frontier.items[0], cost: { ...frontier.items[0].cost, ...override } };
    expect(benchmarkFrontierSchema.safeParse({ ...frontier, items: [item] }).success).toBe(false);
  });

  it("requires recommendation provenance exactly when a recommendation exists", () => {
    const frontier = pricedFrontier();
    expect(
      benchmarkFrontierSchema.safeParse({
        ...frontier,
        recommendation: { ...frontier.recommendation, costProvenance: null },
      }).success,
    ).toBe(false);
  });
});

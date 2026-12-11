import { describe, expect, it } from "vitest";

import {
  buildFrontier,
  fixtureId,
} from "@/features/factory-benchmarks/benchmark-comparison.fixtures";

import {
  MAX_BENCHMARK_COMPARISON_TRIALS,
  MAX_BENCHMARK_INFERENCE_REQUESTS_PER_TRIAL,
} from "./comparison-contracts";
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

describe("benchmark frontier model identity", () => {
  function unpinnedFrontier(
    modelIdentity: {
      pinning: "provider-unpinned";
      identityCount: number;
      constant: boolean | null;
    },
    exclusions: ("model_identity_changed" | "incomplete_quality")[] = [],
  ) {
    const frontier = pricedFrontier();
    return exclusions.length
      ? {
          ...frontier,
          items: [
            {
              ...frontier.items[0],
              status: "excluded" as const,
              isRecommended: false,
              exclusions,
              modelIdentity,
            },
          ],
          frontierCount: 0,
          recommendation: unavailable,
        }
      : { ...frontier, items: [{ ...frontier.items[0], modelIdentity }] };
  }
  const unavailable = {
    status: "unavailable",
    reason: "no_eligible_candidate",
    candidates: [],
    candidateCount: 0,
    meanCostUsd: null,
    passRateBps: null,
    costProvenance: null,
  } as const;

  it("leaves a pinned candidate without an identity object", () => {
    expect(pricedFrontier().items[0].modelIdentity).toBeUndefined();
  });

  it("carries a provider-unpinned candidate's identity", () => {
    const parsed = benchmarkFrontierSchema.parse(
      unpinnedFrontier({ pinning: "provider-unpinned", identityCount: 1, constant: true }),
    );
    expect(parsed.items[0].modelIdentity).toEqual({
      pinning: "provider-unpinned",
      identityCount: 1,
      constant: true,
    });
    expect(
      benchmarkFrontierSchema.safeParse(
        unpinnedFrontier({ pinning: "provider-unpinned", identityCount: 0, constant: null }),
      ).success,
    ).toBe(true);
  });

  it("requires the identity exclusion exactly when the identity changed", () => {
    const changed = { pinning: "provider-unpinned" as const, identityCount: 2, constant: false };
    expect(
      benchmarkFrontierSchema.safeParse(unpinnedFrontier(changed, ["model_identity_changed"]))
        .success,
    ).toBe(true);
    expect(benchmarkFrontierSchema.safeParse(unpinnedFrontier(changed)).success).toBe(false);
    expect(
      benchmarkFrontierSchema.safeParse(
        unpinnedFrontier({ pinning: "provider-unpinned", identityCount: 1, constant: true }, [
          "model_identity_changed",
        ]),
      ).success,
    ).toBe(false);
    const pinned = pricedFrontier();
    expect(
      benchmarkFrontierSchema.safeParse({
        ...pinned,
        items: [
          {
            ...pinned.items[0],
            status: "excluded",
            isRecommended: false,
            exclusions: ["model_identity_changed"],
          },
        ],
        frontierCount: 0,
        recommendation: unavailable,
      }).success,
    ).toBe(false);
  });

  it("bounds the identity count by requests, not trials", () => {
    const manyIdentities = MAX_BENCHMARK_COMPARISON_TRIALS + 1;
    expect(
      benchmarkFrontierSchema.safeParse(
        unpinnedFrontier(
          { pinning: "provider-unpinned", identityCount: manyIdentities, constant: false },
          ["model_identity_changed"],
        ),
      ).success,
    ).toBe(true);
    const most = MAX_BENCHMARK_COMPARISON_TRIALS * MAX_BENCHMARK_INFERENCE_REQUESTS_PER_TRIAL;
    expect(
      benchmarkFrontierSchema.safeParse(
        unpinnedFrontier({ pinning: "provider-unpinned", identityCount: most, constant: false }, [
          "model_identity_changed",
        ]),
      ).success,
    ).toBe(true);
    expect(
      benchmarkFrontierSchema.safeParse(
        unpinnedFrontier(
          { pinning: "provider-unpinned", identityCount: most + 1, constant: false },
          ["model_identity_changed"],
        ),
      ).success,
    ).toBe(false);
  });

  it.each([
    ["a constant identity with two identities", { identityCount: 2, constant: true }],
    ["an unknown identity with a count", { identityCount: 1, constant: null }],
    ["a constant identity with none", { identityCount: 0, constant: true }],
  ])("rejects %s", (_label, override) => {
    expect(
      benchmarkFrontierSchema.safeParse(
        unpinnedFrontier({ pinning: "provider-unpinned", ...override }),
      ).success,
    ).toBe(false);
  });

  it("rejects an identity object for a pinned model", () => {
    expect(
      benchmarkFrontierSchema.safeParse(
        unpinnedFrontier({
          pinning: "pinned" as "provider-unpinned",
          identityCount: 1,
          constant: true,
        }),
      ).success,
    ).toBe(false);
  });
});

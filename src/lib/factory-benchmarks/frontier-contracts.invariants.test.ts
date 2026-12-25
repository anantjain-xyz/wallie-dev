import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { buildFrontier } from "@/features/factory-benchmarks/benchmark-comparison.fixtures";

import { benchmarkFrontierSchema } from "./frontier-contracts";

// A comparison holds at most 10,000 trials, and the database lets each trial begin 40 requests.
const maxTrials = 10_000;
const maxIdentities = maxTrials * 40;

function frontierWithIdentities(identityCount: number) {
  const frontier = buildFrontier([
    { position: 1, model: "unpinned", pass: 12, cost: "0.2", range: null, status: "frontier" },
  ]);
  const constant = identityCount === 0 ? null : identityCount === 1;
  const item = {
    ...frontier.items[0],
    modelIdentity: { pinning: "provider-unpinned", identityCount, constant },
  };
  if (constant !== false) return { ...frontier, items: [item] };
  return {
    ...frontier,
    items: [
      {
        ...item,
        status: "excluded",
        isRecommended: false,
        exclusions: ["model_identity_changed"],
      },
    ],
    frontierCount: 0,
    recommendation: {
      status: "unavailable",
      reason: "no_eligible_candidate",
      candidates: [],
      candidateCount: 0,
      meanCostUsd: null,
      passRateBps: null,
      costProvenance: null,
    },
  };
}

describe("benchmark frontier invariants", () => {
  // Fix: 0644d55a (#1024)
  it("accepts a distinct model identity for each of 40 requests in each of 10,000 trials, and no more", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.nat({ max: 3 }),
          fc.integer({ min: maxTrials - 3, max: maxTrials + 3 }),
          fc.integer({ min: maxIdentities - 3, max: maxIdentities + 3 }),
          fc.nat({ max: maxIdentities * 2 }),
        ),
        (identityCount) => {
          expect(
            benchmarkFrontierSchema.safeParse(frontierWithIdentities(identityCount)).success,
          ).toBe(identityCount <= maxIdentities);
        },
      ),
      { numRuns: 300 },
    );
  });
});

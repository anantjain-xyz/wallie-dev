import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { BenchmarkModelPrice } from "@/lib/benchmark-model-prices/contracts";

import { buildFrontier, finishedSpecs, fixtureId } from "./benchmark-comparison.fixtures";
import { modelPriceRows, modelPriceStatusText } from "./benchmark-model-price-model";

const modelKey = "openai/model-small";
const day = fc.integer({ min: 1, max: 28 }).map((n) => `2026-11-${String(n).padStart(2, "0")}`);
const price = fc.record({
  id: fc.integer({ min: 80, max: 83 }).map(fixtureId),
  revision: fc.integer({ min: 1, max: 9 }),
  createdAt: day.map((date) => `${date}T09:00:00Z`),
});

// Why a configuration has or lacks a cost.
const costs = {
  measured: {},
  priced: { pricedTrials: 12, pricedUsd: "3.6" },
  "no cost yet": { cost: null, unavailableCost: 12, exclusions: ["unavailable_cost" as const] },
  "partly unpriced": {
    pricedTrials: 6,
    pricedUsd: "1.8",
    unavailableCost: 6,
    exclusions: ["unavailable_cost" as const],
  },
};
const configurations = fc.array(fc.constantFrom(...Object.values(costs)), {
  minLength: 1,
  maxLength: 4,
});

describe("model price status text", () => {
  // Fix: 759302ea (#1012)
  it("never blames token usage for a missing cost, and under a pinned price says only that cost is not available yet", () => {
    fc.assert(
      fc.property(
        configurations,
        fc.option(price, { freq: 3 }),
        fc.option(price),
        (states, pinned, current) => {
          const { items } = buildFrontier(
            states.map((state, index) => ({
              ...finishedSpecs[3],
              ...state,
              position: index + 1,
              canonicalModelKey: modelKey,
              priceRevision: pinned,
            })),
          );
          const saved: BenchmarkModelPrice | null = current && {
            ...current,
            modelKey,
            inputUsdPerMillion: "2.5",
            cachedInputUsdPerMillion: null,
            outputUsdPerMillion: "10",
            sourceNote: "Provider price list",
            createdBy: fixtureId(91),
          };
          const [row] = modelPriceRows(items, new Map(saved ? [[modelKey, saved]] : []));
          const text = modelPriceStatusText(row);
          expect(text).not.toMatch(/token|usage/i);
          const missing = states.some((state) => "unavailableCost" in state);
          if (pinned) {
            expect(text.includes("but cost is not available yet for some trials.")).toBe(missing);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

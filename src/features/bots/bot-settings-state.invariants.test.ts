import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { formatBotCost } from "./bot-settings-state";

describe("bot usage cost invariants", () => {
  // Fix: 36d42545 (#1299)
  it("shows every cost from one cent to one dollar to within half of its fourth decimal", () => {
    const cost = fc.oneof(
      fc.integer({ min: 10_000, max: 999_999 }).map((millionths) => millionths / 1_000_000),
      fc.integer({ min: 100, max: 9_999 }).map((tenThousandths) => tenThousandths / 10_000),
      fc.double({ max: 1, maxExcluded: true, min: 0.01, noNaN: true }),
    );
    fc.assert(
      fc.property(cost, (value) => {
        const text = formatBotCost(value);
        expect(text).toMatch(/^\$\d+\.\d{2,}$/);
        expect(Math.abs(Number(text.slice(1)) - value)).toBeLessThanOrEqual(0.000_05 + 1e-12);
      }),
    );
  });
});

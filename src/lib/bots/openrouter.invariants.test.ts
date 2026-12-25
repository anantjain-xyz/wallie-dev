import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { BotUsage } from "./contracts";
import { addBotUsage } from "./openrouter";

/** The number a decimal literal names, from its exact whole number of pico-dollars. */
const dollars = (pico: bigint) => {
  const digits = pico.toString().padStart(13, "0");
  return Number(`${digits.slice(0, -12)}.${digits.slice(-12)}`);
};
const total = (picos: readonly bigint[]) =>
  picos.reduce<BotUsage>(
    (sum, pico) => addBotUsage(sum, { inputTokens: 1, outputTokens: 1, costUsd: dollars(pico) }),
    { inputTokens: 0, outputTokens: 0, costUsd: 0 },
  ).costUsd;

/** A price up to $10 with a coarser or finer number of decimals, 12 at most. */
const price = fc
  .record({
    decimals: fc.constantFrom(2, 6, 7, 9, 12),
    share: fc.integer({ min: 0, max: 1_000_000 }),
  })
  .map(({ decimals, share }) => {
    const unit = BigInt(10) ** BigInt(12 - decimals);
    return ((BigInt(share) * BigInt(10_000_000)) / unit) * unit;
  });

describe("bot usage invariants", () => {
  // Fix: cd899a7d (#1290)
  it("adds model costs of at most 12 decimals to their exact decimal sum in any order, for totals under $1,000", () => {
    fc.assert(
      fc.property(
        fc
          .array(price, { minLength: 1, maxLength: 40 })
          .chain((prices) =>
            fc.tuple(
              fc.constant(prices),
              fc.shuffledSubarray(prices, { minLength: prices.length }),
            ),
          ),
        ([prices, shuffled]) => {
          const exact = dollars(prices.reduce((sum, pico) => sum + pico, BigInt(0)));
          expect(total(prices)).toBe(exact);
          expect(total(shuffled)).toBe(exact);
        },
      ),
    );
  });
});

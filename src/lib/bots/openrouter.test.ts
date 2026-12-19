import { describe, expect, it } from "vitest";

import { addBotCost, addBotUsage, unavailableBotUsage } from "./openrouter";

describe("addBotUsage", () => {
  it("sums costs without float noise", () => {
    expect(0.0000001 + 0.0007103).toBe(0.0007103999999999999);
    expect(addBotCost(0.0000001, 0.0007103)).toBe(0.0007104);
    expect(String(addBotCost(0.1, 0.2))).toBe("0.3");
    const total = [0.0000001, 0.0007103, 0.000123456789].reduce<number | null>(
      (sum, cost) => addBotCost(sum, cost),
      0,
    );
    expect(String(total)).toBe("0.000833856789");
    expect(addBotCost(0.0000000000004, 0)).toBe(0);
    expect(addBotCost(0, 0)).toBe(0);
  });

  it("keeps unknown cost and tokens unknown, never zero", () => {
    expect(addBotCost(null, 0.5)).toBeNull();
    expect(addBotCost(0.5, null)).toBeNull();
    expect(
      addBotUsage(
        { inputTokens: 10, outputTokens: 2, costUsd: 0.0000001 },
        { inputTokens: null, outputTokens: 3, costUsd: 0.0007103 },
      ),
    ).toEqual({ inputTokens: null, outputTokens: 5, costUsd: 0.0007104 });
    expect(
      addBotUsage(unavailableBotUsage, { inputTokens: 1, outputTokens: 1, costUsd: 1 }),
    ).toEqual(unavailableBotUsage);
  });

  it("falls back to a plain sum beyond the exact range", () => {
    expect(addBotCost(1e6, 1e6)).toBe(2e6);
  });
});

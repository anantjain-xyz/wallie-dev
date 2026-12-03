import { expect, it } from "vitest";

import { spendSummary } from "./improvement-outcomes";

const spend = {
  measuredAttempts: 1,
  estimatedAttempts: 0,
  unavailableAttempts: 0,
  pendingAttempts: 1,
};

it("labels baseline spend with its own coverage", () => {
  expect(spendSummary({ ...spend, state: "partial", knownUsd: 0.2 })).toBe("$0.20+ (partial)");
  expect(spendSummary({ ...spend, state: "estimated", knownUsd: 0.2 })).toBe(
    "$0.20 (includes estimates)",
  );
  expect(spendSummary({ ...spend, state: "measured", knownUsd: 0.2 })).toBe("$0.20");
  expect(spendSummary({ ...spend, state: "unavailable", knownUsd: null })).toBe("unavailable");
});

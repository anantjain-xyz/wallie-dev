import type { AgentRunUsage } from "./types";

/** Token telemetry is measured only when both counts are safe, nonnegative integers. */
export function normalizeMeasuredUsage(
  inputTokens: unknown,
  outputTokens: unknown,
  costUsd?: unknown,
): AgentRunUsage | undefined {
  if (!isTokenCount(inputTokens) || !isTokenCount(outputTokens)) return undefined;

  return {
    inputTokens,
    outputTokens,
    provenance: "measured",
    ...(isCostUsd(costUsd) ? { costUsd, costProvenance: "measured" as const } : {}),
  };
}

/** Adds cached to uncached input. Callers default an omitted cache count themselves. */
export function totalInputTokens(...counts: unknown[]): number | undefined {
  if (!counts.every(isTokenCount)) return undefined;
  const total = counts.reduce((sum, count) => sum + count, 0);
  return isTokenCount(total) ? total : undefined;
}

export function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isCostUsd(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

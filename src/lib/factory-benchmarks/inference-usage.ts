import { z } from "zod";

import type { BenchmarkInferenceUsagePaths } from "./inference-providers";

// Request token counts are stored as Postgres integers.
const tokenCount = z.number().int().nonnegative().max(2_147_483_647);

/**
 * Token usage one inference request reported. Input includes the cached share
 * and output includes reasoning. A detail the provider did not report, or
 * reported inconsistently, is absent: unknown, never zero.
 */
export type BenchmarkInferenceUsage = {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  reasoningOutputTokens?: number;
};

/** Read a nested field of a JSON value; undefined when any step is missing. */
export function responseField(value: unknown, path: readonly string[]) {
  let current = value;
  for (const key of path) {
    if (
      typeof current !== "object" ||
      current === null ||
      Array.isArray(current) ||
      !Object.hasOwn(current, key)
    )
      return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/**
 * Read a response's usage through the provider's usage paths. Missing or
 * malformed input or output makes the whole usage unknown. Missing or
 * malformed details only make that detail unknown, so a request that reports
 * valid totals keeps them.
 */
export function readBenchmarkInferenceUsage(
  provider: { readonly usage: BenchmarkInferenceUsagePaths },
  usage: unknown,
): BenchmarkInferenceUsage | undefined {
  const paths = provider.usage;
  const input = tokenCount.safeParse(responseField(usage, paths.inputTokens));
  const output = tokenCount.safeParse(responseField(usage, paths.outputTokens));
  if (!input.success || !output.success) return undefined;
  const cached = tokenCount.safeParse(responseField(usage, paths.cachedInputTokens));
  const reasoning = tokenCount.safeParse(responseField(usage, paths.reasoningOutputTokens));
  return {
    inputTokens: input.data,
    outputTokens: output.data,
    ...(cached.success && cached.data <= input.data ? { cachedInputTokens: cached.data } : {}),
    ...(reasoning.success && reasoning.data <= output.data
      ? { reasoningOutputTokens: reasoning.data }
      : {}),
  };
}

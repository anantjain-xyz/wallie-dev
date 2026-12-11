import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { latestRoutine } from "../../../test/support/migration-sql";

import { benchmarkInferenceUpstreamModel } from "./inference-providers";

// Benchmark SQL reads the upstream model of a canonical model key with
// internal.benchmark_inference_upstream_model, which keeps every slash after
// the first (split_part(key, '/', 2) dropped them). This test proves the SQL
// that reads candidate keys uses only the helper, and that TypeScript reads a
// key exactly as the pgTAP cases say SQL does.
const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const helperCall = "internal.benchmark_inference_upstream_model(candidate.canonical_model_key)";
const readers = [
  { name: "public.begin_factory_benchmark_inference_request", occurrences: 1 },
  { name: "public.start_factory_benchmark_live_trial", occurrences: 1 },
  { name: "internal.factory_benchmark_frontier_trial_facts", occurrences: 6 },
];

function pgTapCases() {
  const source = readFileSync(
    join(root, "supabase/tests/benchmark_inference_upstream_model.sql"),
    "utf8",
  );
  const block = source.match(
    /-- upstream-model-cases:begin\n([\s\S]*?)\n\s*-- upstream-model-cases:end/,
  )?.[1];
  if (!block) throw new Error("The pgTAP upstream model markers are missing.");
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const row = line.match(/^\('([^']*)', '([^']*)'\),?$/);
      if (!row) throw new Error(`Unrecognized upstream model case: ${line}`);
      return { modelKey: row[1]!, expected: row[2]! };
    });
}

describe("upstream model key parity", () => {
  it.each(readers.map((entry) => [entry.name, entry] as const))(
    "%s reads the upstream model only through the helper",
    (name, { occurrences }) => {
      const { body } = latestRoutine(name);
      expect(body.split(helperCall)).toHaveLength(occurrences + 1);
      expect(body).not.toContain("split_part(candidate.canonical_model_key");
    },
  );

  it("reads keys in TypeScript exactly as the pgTAP cases say SQL reads them", () => {
    const cases = pgTapCases();
    expect(cases.length).toBeGreaterThan(5);
    for (const { modelKey, expected } of cases) {
      expect(benchmarkInferenceUpstreamModel(modelKey)).toBe(expected);
    }
  });
});

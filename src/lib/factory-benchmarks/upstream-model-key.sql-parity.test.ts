import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { benchmarkInferenceUpstreamModel } from "./inference-providers";

// Migration 20261214130000 replaces split_part(candidate.canonical_model_key,
// '/', 2) with internal.benchmark_inference_upstream_model, which keeps every
// slash after the first. This test proves each replaced body is its previous
// definition with only that substitution applied, and that TypeScript reads a
// key exactly as the pgTAP cases say SQL does.
const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const migrations = join(root, "supabase/migrations");
const replacement = "20261214130000_benchmark_inference_upstream_model.sql";
const substitution = [
  "split_part(candidate.canonical_model_key,'/',2)",
  "internal.benchmark_inference_upstream_model(candidate.canonical_model_key)",
] as const;
const replaced = [
  { name: "public.begin_factory_benchmark_inference_request", occurrences: 1 },
  { name: "public.start_factory_benchmark_live_trial", occurrences: 1 },
  { name: "internal.factory_benchmark_frontier_trial_facts", occurrences: 6 },
];

function functionBody(file: string, name: string) {
  const source = readFileSync(join(migrations, file), "utf8");
  const header = `CREATE OR REPLACE FUNCTION ${name}(`;
  const bodies: string[] = [];
  for (let start = source.indexOf(header); start >= 0; start = source.indexOf(header, start + 1)) {
    const end = source.indexOf("\n$function$;\n", start);
    if (end < 0) throw new Error(`Unterminated ${name} in ${file}.`);
    bodies.push(source.slice(start, end + "\n$function$;\n".length));
  }
  if (bodies.length !== 1)
    throw new Error(`Expected one ${name} in ${file}, found ${bodies.length}.`);
  return bodies[0]!;
}

function latestPreviousDefinition(name: string) {
  const pattern = new RegExp(`create (or replace )?function ${name.replace(".", "\\.")}\\(`, "i");
  const file = readdirSync(migrations)
    .filter((entry) => entry.endsWith(".sql") && entry < replacement)
    .sort()
    .filter((entry) => pattern.test(readFileSync(join(migrations, entry), "utf8")))
    .at(-1);
  if (!file) throw new Error(`No previous definition of ${name}.`);
  return file;
}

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
  it.each(replaced.map((entry) => [entry.name, entry] as const))(
    "%s is its previous body with only the upstream model substitution",
    (name, { occurrences }) => {
      const previous = functionBody(latestPreviousDefinition(name), name);
      const [before, after] = substitution;
      expect(previous.split(before)).toHaveLength(occurrences + 1);
      expect(functionBody(replacement, name)).toBe(previous.split(before).join(after));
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

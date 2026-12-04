import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import substitutions from "./candidate-provider-pins.sql-parity.json";

// Migration 20261214120000 replaces every benchmark pin site so it selects
// the provider of the candidate instead of the qualified live runner. This
// test proves each replaced body is its previous definition with exactly the
// substitutions listed in the JSON file applied, and nothing else. The pgTAP
// suites prove each substitution returns what the qualified runner returned
// while only `openai` is registered (benchmark_inference_candidate_providers.sql)
// and that the behaviour suites written against the previous bodies still pass.
const migrations = join(dirname(fileURLToPath(import.meta.url)), "../../../supabase/migrations");
const replacement = "20261214120000_candidate_inference_provider_pins.sql";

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
  return readdirSync(migrations)
    .filter((file) => file.endsWith(".sql") && file < replacement)
    .sort()
    .filter((file) => pattern.test(readFileSync(join(migrations, file), "utf8")))
    .at(-1);
}

describe("candidate provider pin sites", () => {
  it.each(substitutions.map((entry) => [entry.name, entry] as const))(
    "%s is its previous body with only the listed substitutions",
    (name, entry) => {
      expect(latestPreviousDefinition(name)).toBe(entry.from);
      let expected = functionBody(entry.from, name);
      for (const [before, after] of entry.replace) {
        expect(expected.split(before)).toHaveLength(2);
        expected = expected.replace(before, () => after);
      }
      expect(functionBody(replacement, name)).toBe(expected);
    },
  );

  it("leaves no replaced body naming the qualified runner except as a no-candidate fallback", () => {
    const fallback =
      "internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision())";
    for (const { name } of substitutions) {
      const body = functionBody(replacement, name).split(fallback).join("");
      expect(body).not.toContain("qualified_benchmark_runner_revision");
    }
  });
});

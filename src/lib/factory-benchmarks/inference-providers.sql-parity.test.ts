import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { BENCHMARK_INFERENCE_PROVIDERS } from "./inference-providers";

// The database keeps its own copy of the provider facts SQL reads, in
// internal.benchmark_inference_providers. The pgTAP suite asserts the seeded
// table equals the rows between its registry markers; this test asserts the
// TypeScript registry renders to exactly those rows. Together they fail when
// either registry changes without the other.
const pgTapSuite = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../supabase/tests/benchmark_inference_provider_registry.sql",
);

function sqlRegistryRows() {
  const source = readFileSync(pgTapSuite, "utf8");
  const block = source.match(
    /-- inference-provider-registry:begin\n([\s\S]*?)\n\s*-- inference-provider-registry:end/,
  )?.[1];
  if (!block) throw new Error("The pgTAP registry markers are missing.");
  const lines = block
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.map((line) => {
    const row = line.match(
      /^\('([^']*)', '([^']*)', '([^']*)', '([^']*)', '([^']*)', '([^']*)'\),?$/,
    );
    if (!row) throw new Error(`Unrecognized registry row: ${line}`);
    const [
      ,
      providerId,
      runnerRevision,
      modelIdPattern,
      observedModelSource,
      modelPinning,
      harnesses,
    ] = row;
    return {
      providerId,
      runnerRevision,
      modelIdPattern,
      observedModelSource,
      modelPinning,
      harnesses,
    };
  });
}

// POSIX ARE and JavaScript agree on this subset: anchors, bracket classes of
// literal characters and ranges, `+`, bounded repetition and literals. Postgres
// rejects a repetition bound above 255. A slash appears in a bracket class,
// because RegExp#source escapes a bare one.
const portablePattern =
  /^\^(?:[a-z0-9.-]|\[[a-z0-9./-]+\]|[+]|\{(?:[0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5])\})+\$$/;

describe("benchmark inference provider SQL parity", () => {
  it("renders the TypeScript registry to exactly the seeded SQL rows", () => {
    const rendered = Object.values(BENCHMARK_INFERENCE_PROVIDERS)
      .map((provider) => ({
        providerId: provider.providerId,
        runnerRevision: provider.runnerRevision,
        modelIdPattern: provider.modelIdPattern.source,
        observedModelSource: provider.observedModelSource,
        modelPinning: provider.modelPinning,
        harnesses: provider.harnesses.join(","),
      }))
      .sort((a, b) => a.providerId.localeCompare(b.providerId));
    expect(sqlRegistryRows()).toEqual(rendered);
  });

  // Postgres compiles repetition bounds up to RE_DUP_MAX, which is 255.
  it("allows only repetition bounds Postgres can compile", () => {
    expect("^gpt-[0-9]{255}$").toMatch(portablePattern);
    expect("^gpt-[0-9]{256}$").not.toMatch(portablePattern);
  });

  it("keeps every model id pattern portable between JavaScript and Postgres", () => {
    for (const provider of Object.values(BENCHMARK_INFERENCE_PROVIDERS)) {
      expect(provider.modelIdPattern.flags).toBe("");
      expect(provider.modelIdPattern.source).toMatch(portablePattern);
      expect(provider.providerId).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(provider.runnerRevision).not.toBe("recorded-fixture-v1");
    }
  });
});

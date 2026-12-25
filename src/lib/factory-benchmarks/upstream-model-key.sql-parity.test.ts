import { describe, expect, it } from "vitest";

import { latestRoutine } from "../../../test/support/migration-sql";

// Benchmark SQL reads the upstream model of a canonical model key with
// internal.benchmark_inference_upstream_model, which keeps every slash after
// the first (split_part(key, '/', 2) dropped them). This test proves the SQL
// that reads candidate keys uses only the helper.
const helperCall = "internal.benchmark_inference_upstream_model(candidate.canonical_model_key)";
const readers = [
  { name: "public.begin_factory_benchmark_inference_request", occurrences: 1 },
  { name: "public.start_factory_benchmark_live_trial", occurrences: 1 },
  { name: "internal.factory_benchmark_frontier_trial_facts", occurrences: 6 },
];

describe("upstream model key parity", () => {
  it.each(readers.map((entry) => [entry.name, entry] as const))(
    "%s reads the upstream model only through the helper",
    (name, { occurrences }) => {
      const { body } = latestRoutine(name);
      expect(body.split(helperCall)).toHaveLength(occurrences + 1);
      expect(body).not.toContain("split_part(candidate.canonical_model_key");
    },
  );
});

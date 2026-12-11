import { describe, expect, it } from "vitest";

import { latestRoutine } from "../../../test/support/migration-sql";

// Every benchmark pin site selects the inference provider of the candidate
// (by its model key) rather than the qualified live runner's. The qualified
// runner may appear only as the fallback when there is no candidate to pin
// from. The pgTAP suite benchmark_inference_candidate_providers.sql proves
// each site returns what the qualified runner returned while only `openai` is
// registered.
const pinSites = [
  "internal.factory_benchmark_axis_profiles",
  "internal.freeze_factory_benchmark_experiment_axes",
  "public.configure_factory_benchmark_live_schedule",
  "internal.admit_factory_benchmark_live_trial",
  "public.start_factory_benchmark_live_trial",
  "internal.lock_live_factory_benchmark_trial",
  "public.finish_factory_benchmark_live_trial",
  "public.begin_factory_benchmark_inference_request",
];

const fallback =
  "internal.benchmark_inference_provider_for_runner(internal.qualified_benchmark_runner_revision())";

describe("candidate provider pin sites", () => {
  it.each(pinSites)("%s names the qualified runner only as a no-candidate fallback", (name) => {
    const body = latestRoutine(name).body.split(fallback).join("");
    expect(body).not.toContain("qualified_benchmark_runner_revision");
  });
});

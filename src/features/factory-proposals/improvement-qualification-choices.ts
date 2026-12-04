import "server-only";

import { z } from "zod";

import {
  qualifiedBenchmarkInferenceConnection,
  readBenchmarkInferenceConnections,
} from "@/lib/factory-benchmarks/inference-connections";
import {
  QUALIFIED_BENCHMARK_INFERENCE_PROVIDER,
  type BenchmarkInferenceProvider,
} from "@/lib/factory-benchmarks/inference-providers";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

import type { loadImprovementScope } from "./improvement-scope";
import type { QualificationChoices } from "./improvement-run-qualification";

type Scope = NonNullable<Awaited<ReturnType<typeof loadImprovementScope>>>;
type Definition = { revisionId: string; digest: string };

/** Suites offered in the form; each costs one profile read, so keep it bounded. */
const MAX_SUITES = 12;

const inferenceSchema = z.object({ id: z.string().uuid() }).nullable();

/** Copy for a factory without a current connection for the provider qualification needs. */
export function missingInferenceConnectionReason(
  provider: Pick<BenchmarkInferenceProvider, "displayName">,
) {
  return `Connect ${provider.displayName} benchmark inference in Benchmarks before running qualification.`;
}

export type QualificationChoicesResult =
  | { kind: "ready"; choices: QualificationChoices }
  | { kind: "blocked"; reason: string };

/**
 * The exact pins a qualification run needs: suites, a live replay policy, a
 * scorer revision, the factory's benchmark inference connection, and Workerd
 * runtime qualifications that cover both the active release and the candidate.
 */
export async function loadQualificationChoices(
  scope: Scope,
  { base, candidate }: { base: Definition; candidate: Definition },
): Promise<QualificationChoicesResult> {
  const args = { p_workspace_id: scope.workspaceId, p_factory_id: scope.factoryId };
  const [inference, suites, policies, scorers] = await Promise.all([
    readBenchmarkInferenceConnections(
      createSupabaseAdminClient(),
      scope,
      AbortSignal.timeout(10_000),
    ),
    scope.supabase
      .from("factory_benchmark_suite_revisions")
      .select("id, suite_id, name, purpose, revision_number")
      .eq("workspace_id", scope.workspaceId)
      .eq("factory_id", scope.factoryId)
      .order("created_at", { ascending: false })
      .limit(200),
    scope.supabase
      .from("factory_benchmark_replay_policy_revisions")
      .select("id, revision_number")
      .eq("workspace_id", scope.workspaceId)
      .eq("factory_id", scope.factoryId)
      .eq("profile", "blocked")
      .order("revision_number", { ascending: false })
      .limit(20),
    scope.supabase
      .from("factory_scorer_revisions")
      .select("id, revision_number, scorer:factory_scorers!inner(name)")
      .eq("workspace_id", scope.workspaceId)
      .eq("factory_id", scope.factoryId)
      .order("revision_number", { ascending: false })
      .limit(100),
  ]);
  if (!inference.ok || suites.error || policies.error || scorers.error) {
    return { kind: "blocked", reason: "Could not load the benchmark choices. Reload to retry." };
  }
  // Qualification trials run on the qualified live runner, so they need that
  // runner's provider connection.
  const qualified = qualifiedBenchmarkInferenceConnection(inference.connections);
  const connection = inferenceSchema.safeParse(qualified?.connection ?? null);
  if (!connection.success || !connection.data) {
    return {
      kind: "blocked",
      reason: missingInferenceConnectionReason(
        qualified?.provider ?? QUALIFIED_BENCHMARK_INFERENCE_PROVIDER,
      ),
    };
  }

  // The newest revision of each suite.
  const latest = new Map<string, NonNullable<typeof suites.data>[number]>();
  for (const revision of suites.data ?? []) {
    if (!latest.has(revision.suite_id)) latest.set(revision.suite_id, revision);
  }
  const suiteRevisions = [...latest.values()].slice(0, MAX_SUITES);
  if (
    !suiteRevisions.some(({ purpose }) => purpose === "regression") ||
    !suiteRevisions.some(({ purpose }) => purpose === "holdout")
  ) {
    return {
      kind: "blocked",
      reason: "Qualification needs two benchmark suites: one targeted and one held-out.",
    };
  }
  if (!policies.data?.length) {
    return {
      kind: "blocked",
      reason: "Save a live replay policy in Benchmarks before running qualification.",
    };
  }
  if (!scorers.data?.length) {
    return { kind: "blocked", reason: "Add a scorer before running qualification." };
  }

  const profileReads = await Promise.all(
    suiteRevisions.map((suite) =>
      scope.supabase.rpc("list_factory_benchmark_axis_profiles", {
        ...args,
        p_suite_revision_id: suite.id,
      }),
    ),
  );
  // A failed read is not a missing runtime: say so instead of asking for setup that may exist.
  if (profileReads.some(({ error }) => error)) {
    return {
      kind: "blocked",
      reason: "Could not load the runtime qualifications. Reload to retry.",
    };
  }
  const profiles = new Map<string, string>();
  const availability: Record<string, string[]> = {};
  suiteRevisions.forEach((suite, index) => {
    const rows = profileReads[index]?.data ?? [];
    const usable = (definition: Definition) =>
      new Set(
        rows
          .filter(
            (row) =>
              row.worker_runtime === "workerd" &&
              !row.unavailable_reason &&
              row.definition_id === definition.revisionId &&
              row.definition_digest === definition.digest,
          )
          .map((row) => row.id),
      );
    const forBase = usable(base);
    const both = [...usable(candidate)].filter((id) => forBase.has(id));
    availability[suite.id] = both;
    for (const row of rows) {
      if (both.includes(row.id) && !profiles.has(row.id)) {
        profiles.set(row.id, `${row.model_key} · ${row.harness} · ${row.toolchain}`);
      }
    }
  });
  const initial = firstSharedPair(suiteRevisions, availability);
  if (!initial) {
    return {
      kind: "blocked",
      reason:
        "No Workerd runtime qualification covers both the active release and this candidate on a targeted and a held-out suite. Qualify one in Benchmarks first.",
    };
  }

  return {
    kind: "ready",
    choices: {
      inferenceConnectionRevision: connection.data.id,
      baseRevisionId: base.revisionId,
      candidateRevisionId: candidate.revisionId,
      suites: suiteRevisions.map((suite) => ({
        value: suite.id,
        label: `${suite.name} · revision ${suite.revision_number}`,
        purpose: suite.purpose,
      })),
      policies: policies.data.map(({ id, revision_number }) => ({
        value: id,
        label: `Live replay policy · revision ${revision_number}`,
      })),
      scorers: scorers.data.map(({ id, revision_number, scorer }) => ({
        value: id,
        label: `${scorer.name} · revision ${revision_number}`,
      })),
      profiles: [...profiles].map(([value, label]) => ({ value, label })),
      availability,
      initial,
    },
  };
}

/**
 * The first targeted (regression) and held-out suite pair that shares a usable
 * runtime, or null. "Ready" must mean the form can submit the pair it opens with.
 */
export function firstSharedPair(
  suites: readonly { id: string; purpose: string }[],
  availability: Readonly<Record<string, readonly string[]>>,
) {
  for (const targeted of suites.filter(({ purpose }) => purpose === "regression")) {
    for (const holdout of suites.filter(({ purpose }) => purpose === "holdout")) {
      const shared = (availability[targeted.id] ?? []).some((id) =>
        (availability[holdout.id] ?? []).includes(id),
      );
      if (shared) return { targeted: targeted.id, holdout: holdout.id };
    }
  }
  return null;
}

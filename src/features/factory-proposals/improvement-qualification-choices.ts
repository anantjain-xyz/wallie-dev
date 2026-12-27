import "server-only";

import { z } from "zod";

import { readBenchmarkInferenceConnections } from "@/lib/factory-benchmarks/inference-connections";
import { benchmarkInferenceProviderForModelKey } from "@/lib/factory-benchmarks/inference-providers";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Tables } from "@/lib/supabase/database.types";
import { readAllRows } from "@/lib/supabase/read-all-rows";

import type { loadImprovementScope } from "./improvement-scope";
import type { QualificationChoices } from "./improvement-run-qualification";

type Scope = NonNullable<Awaited<ReturnType<typeof loadImprovementScope>>>;
type SuiteRow = {
  id: string;
  factory_benchmark_suite_revisions: Pick<
    Tables<"factory_benchmark_suite_revisions">,
    "id" | "name" | "purpose" | "revision_number" | "created_at"
  >[];
};
type Definition = { revisionId: string; digest: string };

/** Suites offered in the form; each costs one profile read, so keep it bounded. */
const MAX_SUITES = 12;

const inferenceSchema = z.object({ id: z.string().uuid() }).nullable();

/** Copy for a factory without a current connection for any provider qualification can use. */
export function missingInferenceConnectionReason(
  providers: readonly { readonly displayName: string }[],
) {
  const names = providers.map(({ displayName }) => displayName);
  const list =
    names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : (names[0] ?? "");
  return `Connect ${list} benchmark inference in Benchmarks before running qualification.`;
}

export type QualificationChoicesResult =
  | { kind: "ready"; choices: QualificationChoices }
  | { kind: "blocked"; reason: string };

/** Every suite of the factory with its newest revision. */
function readSuites(scope: Scope) {
  return readAllRows<SuiteRow>((limit, after) => {
    const page = scope.supabase
      .from("factory_benchmark_suites")
      .select(
        "id, factory_benchmark_suite_revisions(id, name, purpose, revision_number, created_at)",
      )
      .eq("workspace_id", scope.workspaceId)
      .eq("factory_id", scope.factoryId)
      .order("id", { ascending: true })
      .order("revision_number", {
        referencedTable: "factory_benchmark_suite_revisions",
        ascending: false,
      })
      .limit(1, { referencedTable: "factory_benchmark_suite_revisions" })
      .limit(limit);
    return after ? page.gt("id", after.id) : page;
  });
}

/**
 * The exact pins a qualification run needs: suites, a live replay policy, a
 * scorer revision, Workerd runtime qualifications that cover both the active
 * release and the candidate, and for each of them the current benchmark
 * inference connection of its model's provider.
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
    readSuites(scope).then(
      (data) => ({ data, error: null }),
      (error: unknown) => ({ data: null, error }),
    ),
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
  // Each runtime qualification runs on the runner of its model's provider, so
  // it pins that provider's current connection; there is no fallback provider.
  const connectionByProvider = new Map<string, string>();
  for (const { provider, connection } of inference.connections) {
    const current = inferenceSchema.safeParse(connection);
    if (current.success && current.data)
      connectionByProvider.set(provider.providerId, current.data.id);
  }
  if (!connectionByProvider.size) {
    return {
      kind: "blocked",
      reason: missingInferenceConnectionReason(
        inference.connections.map(({ provider }) => provider),
      ),
    };
  }

  // The newest revision of each suite, most recently revised first.
  const suiteRevisions = offeredSuites(
    (suites.data ?? [])
      .flatMap(({ factory_benchmark_suite_revisions: revisions }) => revisions)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
  );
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
  const connections: Record<string, string> = {};
  const availability: Record<string, string[]> = {};
  const profileConnection = (modelKey: string) => {
    const provider = benchmarkInferenceProviderForModelKey(modelKey);
    return provider && connectionByProvider.get(provider.providerId);
  };
  suiteRevisions.forEach((suite, index) => {
    const rows = profileReads[index]?.data ?? [];
    const usable = (definition: Definition) =>
      new Set(
        rows
          .filter(
            (row) =>
              row.worker_runtime === "workerd" &&
              !row.unavailable_reason &&
              profileConnection(row.model_key) !== undefined &&
              row.definition_id === definition.revisionId &&
              row.definition_digest === definition.digest,
          )
          .map((row) => row.id),
      );
    const forBase = usable(base);
    const both = [...usable(candidate)].filter((id) => forBase.has(id));
    availability[suite.id] = both;
    for (const row of rows) {
      const connection = profileConnection(row.model_key);
      if (both.includes(row.id) && !profiles.has(row.id) && connection) {
        profiles.set(row.id, `${row.model_key} · ${row.harness} · ${row.toolchain}`);
        connections[row.id] = connection;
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
      inferenceConnectionRevisions: connections,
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
 * At most MAX_SUITES suites, in the given order. Each purpose is sure of half
 * the places and can take what the other leaves, so many suites of one purpose
 * never hide the other.
 */
function offeredSuites<T extends { purpose: string }>(suites: readonly T[]) {
  const holdouts = suites.filter(({ purpose }) => purpose === "holdout");
  const targeted = suites.filter(({ purpose }) => purpose === "regression");
  const half = MAX_SUITES / 2;
  const offered = new Set([
    ...holdouts.slice(0, Math.max(half, MAX_SUITES - targeted.length)),
    ...targeted.slice(0, Math.max(half, MAX_SUITES - holdouts.length)),
  ]);
  return suites.filter((suite) => offered.has(suite));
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

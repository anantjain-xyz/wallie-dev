import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

import {
  BENCHMARK_INFERENCE_PROVIDERS,
  QUALIFIED_BENCHMARK_INFERENCE_PROVIDER,
  type BenchmarkInferenceProvider,
} from "./inference-providers";

/** A factory's current benchmark inference connection for one provider, unparsed. */
export type BenchmarkInferenceConnectionRead = {
  readonly provider: BenchmarkInferenceProvider;
  /** The read RPC's result: the current connection, or null when there is none. */
  readonly connection: unknown;
};

export type BenchmarkInferenceConnectionsResult =
  | { readonly ok: true; readonly connections: readonly BenchmarkInferenceConnectionRead[] }
  | { readonly ok: false; readonly code?: string };

type Scope = { workspaceId: string; factoryId: string; actorUserId: string };

/**
 * Read a factory's current inference connection for every registered provider,
 * in registry order. Connections are per provider, so a caller picks the entry
 * of the provider it needs; any failed read fails the whole list.
 */
export async function readBenchmarkInferenceConnections(
  admin: SupabaseClient<Database>,
  scope: Scope,
  signal: AbortSignal,
): Promise<BenchmarkInferenceConnectionsResult> {
  const providers: readonly BenchmarkInferenceProvider[] = Object.values(
    BENCHMARK_INFERENCE_PROVIDERS,
  );
  const reads = await Promise.all(
    providers.map((provider) =>
      admin
        .rpc("read_factory_benchmark_inference_connection", {
          p_workspace_id: scope.workspaceId,
          p_factory_id: scope.factoryId,
          p_actor_user_id: scope.actorUserId,
          p_provider_id: provider.providerId,
        })
        .abortSignal(signal),
    ),
  );
  const failed = reads.find(({ error }) => error);
  if (failed?.error) return { ok: false, code: failed.error.code };
  return {
    ok: true,
    connections: providers.map((provider, index) => ({
      provider,
      connection: reads[index]?.data ?? null,
    })),
  };
}

/** The entry of the provider the qualified live runner replays against. */
export function qualifiedBenchmarkInferenceConnection(
  connections: readonly BenchmarkInferenceConnectionRead[],
) {
  return connections.find(
    ({ provider }) => provider.providerId === QUALIFIED_BENCHMARK_INFERENCE_PROVIDER.providerId,
  );
}

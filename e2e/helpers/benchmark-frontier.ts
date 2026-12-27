import type { SupabaseClient } from "@supabase/supabase-js";

import { benchmarkFrontierSchema } from "@/lib/factory-benchmarks/frontier-contracts";

/** Reads the frontier the comparison page shows, with its default quality floor and minimum. */
export async function readFrontier(
  admin: SupabaseClient,
  fixture: { workspaceId: string; factoryId: string; ownerId: string },
  experimentId: string,
  scorerRevisionId: string,
  limit = 50,
) {
  const { data, error } = await admin.rpc("read_factory_benchmark_frontier", {
    p_workspace_id: fixture.workspaceId,
    p_factory_id: fixture.factoryId,
    p_actor_user_id: fixture.ownerId,
    p_experiment_id: experimentId,
    p_scorer_revision_id: scorerRevisionId,
    p_limit: limit,
  });
  if (error) throw error;
  return benchmarkFrontierSchema.parse(data);
}

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  BENCHMARK_MODEL_PRICE_COLUMNS,
  mapBenchmarkModelPrice,
  type BenchmarkModelPrice,
  type BenchmarkModelPriceRow,
} from "@/lib/benchmark-model-prices/contracts";
import type { Database } from "@/lib/supabase/database.types";

type Client = Pick<SupabaseClient<Database>, "from">;

/**
 * The workspace's current price for each model key, read through RLS with
 * exact text casts. Models without a saved price are absent from the map.
 */
export async function loadCurrentBenchmarkModelPrices(
  supabase: Client,
  workspaceId: string,
  modelKeys: readonly string[],
): Promise<Map<string, BenchmarkModelPrice>> {
  const keys = [...new Set(modelKeys)];
  if (!keys.length) return new Map();
  const current = await supabase
    .from("benchmark_model_prices")
    .select("current_revision_id")
    .eq("workspace_id", workspaceId)
    .in("model_key", keys);
  if (current.error) throw current.error;
  if (!current.data.length) return new Map();
  const revisions = await supabase
    .from("benchmark_model_price_revisions")
    .select(BENCHMARK_MODEL_PRICE_COLUMNS)
    .eq("workspace_id", workspaceId)
    .in(
      "id",
      current.data.map(({ current_revision_id }) => current_revision_id),
    )
    .returns<BenchmarkModelPriceRow[]>();
  if (revisions.error) throw revisions.error;
  return new Map(
    revisions.data.map((row) => {
      const price = mapBenchmarkModelPrice(row);
      return [price.modelKey, price] as const;
    }),
  );
}

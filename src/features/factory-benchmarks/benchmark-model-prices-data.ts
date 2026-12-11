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

/** Exact revisions read through RLS with text casts, so prices stay exact. */
function readRevisions(supabase: Client, workspaceId: string, revisionIds: readonly string[]) {
  return supabase
    .from("benchmark_model_price_revisions")
    .select(BENCHMARK_MODEL_PRICE_COLUMNS)
    .eq("workspace_id", workspaceId)
    .in("id", revisionIds)
    .returns<BenchmarkModelPriceRow[]>();
}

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
  const revisions = await readRevisions(
    supabase,
    workspaceId,
    current.data.map(({ current_revision_id }) => current_revision_id),
  );
  if (revisions.error) throw revisions.error;
  return new Map(
    revisions.data.map((row) => {
      const price = mapBenchmarkModelPrice(row);
      return [price.modelKey, price] as const;
    }),
  );
}

/**
 * The stored rates of the price revisions a comparison pinned, keyed by
 * revision id. Only the given ids are read, so the query stays bounded to the
 * configurations on the page.
 */
export async function loadPinnedBenchmarkModelPrices(
  supabase: Client,
  workspaceId: string,
  revisionIds: readonly string[],
): Promise<Map<string, BenchmarkModelPrice>> {
  const ids = [...new Set(revisionIds)];
  if (!ids.length) return new Map();
  const revisions = await readRevisions(supabase, workspaceId, ids);
  if (revisions.error) throw revisions.error;
  return new Map(
    revisions.data.map((row) => {
      const price = mapBenchmarkModelPrice(row);
      return [price.id, price] as const;
    }),
  );
}

export type LoadedBenchmarkModelPrices = {
  /** Current prices keyed by model key. */
  current: Map<string, BenchmarkModelPrice>;
  /** Pinned revisions keyed by revision id. */
  pinned: Map<string, BenchmarkModelPrice>;
};

/**
 * Current and pinned prices for a page of comparison configurations. A frozen
 * result does not need them, so a failed read is logged and returns null and
 * the page still renders.
 */
export async function loadBenchmarkModelPrices(
  supabase: Client,
  workspaceId: string,
  items: readonly {
    canonicalModelKey: string | null;
    priceRevision: { id: string } | null;
  }[],
): Promise<LoadedBenchmarkModelPrices | null> {
  try {
    const [current, pinned] = await Promise.all([
      loadCurrentBenchmarkModelPrices(
        supabase,
        workspaceId,
        items.flatMap(({ canonicalModelKey }) => (canonicalModelKey ? [canonicalModelKey] : [])),
      ),
      loadPinnedBenchmarkModelPrices(
        supabase,
        workspaceId,
        items.flatMap(({ priceRevision }) => (priceRevision ? [priceRevision.id] : [])),
      ),
    ]);
    return { current, pinned };
  } catch (error) {
    console.error("[benchmarks] could not load model prices", error);
    return null;
  }
}

import "server-only";

import { z } from "zod/v4";
import type { createSupabaseAdminClient } from "@/lib/supabase/admin";

type Admin = Pick<ReturnType<typeof createSupabaseAdminClient>, "rpc">;

interface ProjectionSlice {
  sliceMs?: number;
  isShuttingDown?: () => boolean;
}

const batchSize = 25;
const projectionBatch = z.object({
  processed: z.number().int().min(0).max(batchSize),
  hasMore: z.boolean(),
});
/** No batch starts after this. The rest of the 60-second interval stays free for other work. */
const defaultSliceMs = 20_000;
/**
 * A batch does nothing when its factory fails, is locked by another worker or has nothing to
 * rebuild. The next one can serve another factory, but a locked one would be offered forever.
 */
const maxMissesInARow = 3;
const exportPruningLimit = 100;
const prunedExportCount = z.number().int().min(0).max(exportPruningLimit);

async function projectNextBatch(admin: Admin) {
  const { data, error } = await admin
    .rpc("process_factory_flow_projection", { p_limit: batchSize })
    .abortSignal(AbortSignal.timeout(15_000));
  const result = projectionBatch.safeParse(data);
  if (error || !result.success) throw new Error("Could not process factory flow projections.");
  return result.data;
}

/**
 * Projects batches until the queue is empty or the slice ends. Postgres picks the factory for
 * each batch and serves the one that has waited longest, so a long rebuild shares the slice.
 * A batch that fails is skipped and still reported when the slice ends.
 */
export async function processFactoryFlowProjection(
  admin: Admin,
  { sliceMs = defaultSliceMs, isShuttingDown = () => false }: ProjectionSlice = {},
) {
  const stopAt = Date.now() + sliceMs;
  let processed = 0;
  let hasMore = true;
  let misses = 0;
  let failure: unknown;
  do {
    try {
      const batch = await projectNextBatch(admin);
      processed += batch.processed;
      hasMore = batch.hasMore;
      misses = batch.processed > 0 ? 0 : misses + 1;
    } catch (error) {
      failure ??= error;
      misses += 1;
    }
  } while (hasMore && misses < maxMissesInARow && Date.now() < stopAt && !isShuttingDown());
  if (failure) throw failure;
  return { processed, hasMore };
}

export async function pruneFactoryAnalyticsExports(admin: Admin) {
  const { data, error } = await admin
    .rpc("prune_factory_analytics_exports", { p_limit: exportPruningLimit })
    .abortSignal(AbortSignal.timeout(15_000));
  const count = prunedExportCount.safeParse(data);
  if (error || !count.success)
    throw new Error("Could not prune expired factory analytics exports.");
  return count.data;
}

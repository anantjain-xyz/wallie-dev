import "server-only";

import type { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { VALIDATION_EVIDENCE_BUCKET } from "@/lib/validation-evidence/contracts";
import { redactedLogError } from "@/lib/worker/log-error";

type AdminClient = ReturnType<typeof createSupabaseAdminClient>;

type Step<T> = () => PromiseLike<{ data: T | null; error: unknown }>;

/**
 * Expire access first, then independently drain each bounded, durable cleanup queue.
 * A failed step holds back only the rest of its own queue; the failures are thrown at the end.
 */
export async function drainRunRetention(admin: AdminClient) {
  const failures: unknown[] = [];
  async function run<T>(step: Step<T>): Promise<{ done: boolean; data: T | null }> {
    try {
      const { data, error } = await step();
      if (error) throw error;
      return { done: true, data };
    } catch (error) {
      failures.push(error);
      return { done: false, data: null };
    }
  }
  async function purge(
    claim: Step<{ claim_id: string; storage_path: string }[]>,
    complete: (args: { p_claim_ids: string[] }) => ReturnType<Step<number>>,
  ) {
    const { data: claims } = await run(claim);
    if (!claims?.length) return 0;
    // A failed remove or lost acknowledgement leaves the claim ready to retry
    // after its lease. Retrying absent paths through Storage is safe.
    const removed = await run(() =>
      admin.storage
        .from(VALIDATION_EVIDENCE_BUCKET)
        .remove(claims.map(({ storage_path }) => storage_path)),
    );
    if (!removed.done) return 0;
    const p_claim_ids = claims.map(({ claim_id }) => claim_id);
    return (await run(() => complete({ p_claim_ids }))).data ?? 0;
  }

  const { data: marked } = await run(() => admin.rpc("mark_expired_workspace_run_content"));
  const { data: visualExpired } = await run(() => admin.rpc("mark_expired_visual_proofs"));
  const { data: transcriptsPurged } = await run(() => admin.rpc("purge_expired_run_transcripts"));
  const { data: memoryBodiesPurged } = await run(() =>
    admin.rpc("purge_expired_factory_memory_bodies"),
  );
  const evidencePurged = await purge(
    () => admin.rpc("claim_run_evidence_purges"),
    (args) => admin.rpc("complete_run_evidence_purges", args),
  );
  const visualPurged = await purge(
    () => admin.rpc("claim_visual_proof_purges"),
    (args) => admin.rpc("complete_visual_proof_purges", args),
  );
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(
      failures,
      `${failures.length} run retention steps failed: ${failures.map(redactedLogError).join("; ")}`,
    );
  return {
    transcriptsExpired: marked?.[0]?.transcripts_expired ?? 0,
    evidenceExpired: (marked?.[0]?.evidence_expired ?? 0) + (visualExpired ?? 0),
    transcriptsPurged: transcriptsPurged ?? 0,
    memoryBodiesPurged: memoryBodiesPurged ?? 0,
    evidencePurged: evidencePurged + visualPurged,
  };
}

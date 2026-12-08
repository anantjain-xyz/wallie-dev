import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { readVerifiedPrivateObject } from "@/lib/storage/private-object";
import type { Database } from "@/lib/supabase/database.types";
import {
  MAX_VISUAL_PROOF_BYTES,
  MAX_VISUAL_PROOF_HEIGHT,
  MAX_VISUAL_PROOF_WIDTH,
} from "./screenshot-png";

export const VISUAL_PROOF_FIELDS =
  "id, workspace_id, session_id, run_id, evidence_key, label, required, storage_path, sha256, content_type, size_bytes, width_px, height_px, created_at" as const;

export function visualProofPath(workspaceId: string, runId: string, assetId: string): string {
  return `${workspaceId}/${runId}/visual-proofs/${assetId}.png`;
}

const assetSchema = z.object({
  id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  session_id: z.string().uuid(),
  run_id: z.string().uuid(),
  storage_path: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  content_type: z.literal("image/png"),
  size_bytes: z.number().int().positive().max(MAX_VISUAL_PROOF_BYTES),
  width_px: z.number().int().positive().max(MAX_VISUAL_PROOF_WIDTH),
  height_px: z.number().int().positive().max(MAX_VISUAL_PROOF_HEIGHT),
});

type PrivateVisualProofInput = {
  supabase: SupabaseClient<Database>;
  viewer?: SupabaseClient<Database>;
  workspaceId: string;
  sessionId: string;
  runId: string;
  asset: unknown;
  signal?: AbortSignal;
};

const withholdingSchema = z.enum(["expired", "erased"]);

async function visualProofWithholding(
  supabase: SupabaseClient<Database>,
  assetId: string,
  signal: AbortSignal,
) {
  const { data, error } = await supabase
    .from("session_visual_proof_withholdings")
    .select("state")
    .eq("asset_id", assetId)
    .abortSignal(signal)
    .maybeSingle();
  if (error) return { status: "unavailable" as const };
  if (!data) return null;
  const availability = withholdingSchema.safeParse(data.state);
  return availability.success
    ? { status: "withheld" as const, availability: availability.data }
    : { status: "unavailable" as const };
}

/** The caller scopes the manifest to an authorized session or exact worker checkpoint. */
export async function readPrivateVisualProof(input: PrivateVisualProofInput) {
  const asset = assetSchema.safeParse(input.asset);
  if (
    !asset.success ||
    asset.data.workspace_id !== input.workspaceId ||
    asset.data.session_id !== input.sessionId ||
    asset.data.run_id !== input.runId ||
    asset.data.storage_path !== visualProofPath(input.workspaceId, input.runId, asset.data.id)
  ) {
    return { status: "integrity_mismatch" as const };
  }
  const deadline = AbortSignal.timeout(10_000);
  const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
  const before = await visualProofWithholding(input.supabase, asset.data.id, signal);
  if (before) return before;
  const object = await readVerifiedPrivateObject({
    supabase: input.supabase,
    bucket: "session-validation-evidence",
    path: asset.data.storage_path,
    sizeBytes: asset.data.size_bytes,
    sha256: asset.data.sha256,
    signal,
  });
  if (input.viewer) {
    const { data, error } = await input.viewer
      .from("session_visual_proof_assets")
      .select("id")
      .eq("id", asset.data.id)
      .eq("workspace_id", input.workspaceId)
      .eq("session_id", input.sessionId)
      .eq("run_id", input.runId)
      .abortSignal(signal)
      .maybeSingle();
    if (error || data?.id !== asset.data.id) return { status: "viewer_unavailable" as const };
  }
  const after = await visualProofWithholding(input.supabase, asset.data.id, signal);
  return after ?? object;
}

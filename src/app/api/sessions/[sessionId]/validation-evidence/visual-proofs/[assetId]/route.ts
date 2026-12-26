import { z } from "zod";

import {
  loadReviewContext,
  reviewErrorResponse,
  reviewJson,
  reviewSessionParamsSchema,
} from "@/features/sessions/review/http";
import { browserEvidenceSelection } from "@/features/wallie/browser-evidence-contracts";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadArtifactEvidenceCheckpoint } from "@/lib/validation-evidence/artifact-links";
import {
  VISUAL_PROOF_FIELDS,
  readPrivateVisualProof,
} from "@/lib/validation-evidence/visual-proof-assets";

export const preferredRegion = "home";
type RouteContext = { params: Promise<{ sessionId: string; assetId: string }> };
const paramsSchema = reviewSessionParamsSchema.extend({ assetId: z.string().uuid() });

/** Reauthorize the exact private harness proof and verify its retained bytes. */
export async function GET(request: Request, { params }: RouteContext) {
  try {
    const { sessionId, assetId } = paramsSchema.parse(await params);
    const selection = browserEvidenceSelection(request.url);
    const { session, supabase } = await loadReviewContext(sessionId);
    const checkpoint = selection.artifactId
      ? await loadArtifactEvidenceCheckpoint({
          supabase,
          sessionId: session.id,
          workspaceId: session.workspace_id,
          artifactId: selection.artifactId,
        })
      : null;
    if (
      selection.artifactId &&
      (!checkpoint || (selection.runId && selection.runId !== checkpoint.runId))
    ) {
      return reviewJson({ error: "Evidence is unavailable for this artifact." }, 409);
    }
    const exactRunId = checkpoint?.runId ?? selection.runId;
    const query = supabase
      .from("session_visual_proof_assets")
      .select(VISUAL_PROOF_FIELDS)
      .eq("id", assetId)
      .eq("workspace_id", session.workspace_id)
      .eq("session_id", session.id);
    if (exactRunId) query.eq("run_id", exactRunId);
    const { data: asset, error } = await query.abortSignal(request.signal).maybeSingle();
    if (error) throw error;
    if (!asset) return reviewJson({ error: "Visual proof not found." }, 404);
    const result = await readPrivateVisualProof({
      supabase: createSupabaseAdminClient(),
      viewer: supabase,
      workspaceId: session.workspace_id,
      sessionId: session.id,
      runId: asset.run_id,
      asset,
      signal: request.signal,
    });
    if (result.status === "viewer_unavailable") {
      return reviewJson({ error: "Visual proof not found." }, 404);
    }
    if (result.status === "withheld") {
      return reviewJson(
        { error: "Visual proof is unavailable.", availability: result.availability },
        410,
      );
    }
    if (result.status !== "available") {
      return reviewJson(
        { error: "Visual proof is unavailable." },
        result.status === "unavailable" ? 503 : 409,
      );
    }
    return new Response(result.bytes, {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Type": "image/png",
        "Content-Disposition": `inline; filename="visual-proof-${assetId}.png"`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    return reviewErrorResponse(error);
  }
}

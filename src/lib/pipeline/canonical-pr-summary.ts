import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { resolveAppOrigin } from "@/lib/app-url";
import type { Database, Json, Tables } from "@/lib/supabase/database.types";

import {
  neutralizeEvidenceLinks,
  renderCanonicalPrBody,
  type BrowserProofLink,
  type CanonicalPrBodyInput,
  type ValidationSummary,
  type VisualProofLink,
} from "./canonical-pr-body";

type Admin = SupabaseClient<Database>;
type Operation = Tables<"session_pr_operations">;

function validationSummary(records: Json): ValidationSummary[] {
  if (!Array.isArray(records)) return [];
  const result: ValidationSummary[] = [];
  for (const record of records) {
    if (typeof record !== "object" || record === null) continue;
    const value = record as Record<string, unknown>;
    if (typeof value.key !== "string" || typeof value.status !== "string") continue;
    result.push({
      key: value.key.slice(0, 200),
      status: value.status.slice(0, 32),
      exitCode: typeof value.exitCode === "number" ? value.exitCode : null,
    });
  }
  return result;
}

/**
 * Load the exact accepted-checkpoint context for the managed PR block. Any
 * unavailable read falls back to the minimal legacy body rather than blocking
 * Git promotion or PR identity checks.
 */
export async function loadCanonicalPrBody(
  admin: Admin,
  operation: Operation,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const [
      sessionResult,
      workspaceResult,
      artifactResult,
      runResult,
      evidenceResult,
      proofs,
      browser,
    ] = await Promise.all([
      admin
        .from("sessions")
        .select("title, number")
        .eq("id", operation.session_id)
        .eq("workspace_id", operation.workspace_id)
        .abortSignal(signal)
        .maybeSingle(),
      admin
        .from("workspaces")
        .select("slug")
        .eq("id", operation.workspace_id)
        .abortSignal(signal)
        .maybeSingle(),
      admin
        .from("session_git_checkpoints")
        .select("artifact_id")
        .eq("run_id", operation.checkpoint_run_id)
        .eq("session_id", operation.session_id)
        .eq("workspace_id", operation.workspace_id)
        .abortSignal(signal)
        .maybeSingle(),
      admin
        .from("agent_runs")
        .select("stage_name")
        .eq("id", operation.checkpoint_run_id)
        .eq("workspace_id", operation.workspace_id)
        .abortSignal(signal)
        .maybeSingle(),
      admin
        .from("session_validation_evidence")
        .select("records, commit_sha")
        .eq("run_id", operation.checkpoint_run_id)
        .eq("session_id", operation.session_id)
        .eq("workspace_id", operation.workspace_id)
        .abortSignal(signal)
        .maybeSingle(),
      admin
        .from("session_visual_proof_assets")
        .select("id, evidence_key, label, width_px, height_px, sha256")
        .eq("run_id", operation.checkpoint_run_id)
        .eq("session_id", operation.session_id)
        .eq("workspace_id", operation.workspace_id)
        .abortSignal(signal)
        .order("created_at", { ascending: true })
        .limit(10),
      admin
        .from("session_browser_verification_assets")
        .select("id, content_type, evidence_key")
        .eq("run_id", operation.checkpoint_run_id)
        .eq("session_id", operation.session_id)
        .eq("workspace_id", operation.workspace_id)
        .abortSignal(signal)
        .limit(20),
    ]);
    signal.throwIfAborted();
    if (
      sessionResult.error ||
      !sessionResult.data ||
      workspaceResult.error ||
      !workspaceResult.data ||
      artifactResult.error ||
      !artifactResult.data ||
      runResult.error ||
      evidenceResult.error ||
      proofs.error ||
      browser.error
    ) {
      return null;
    }
    const artifactId = artifactResult.data?.artifact_id ?? null;
    let artifact: { artifact_json: Json; stage_slug: string } | null = null;
    if (artifactId) {
      const { data, error } = await admin
        .from("session_artifacts")
        .select("artifact_json, stage_slug")
        .eq("id", artifactId)
        .eq("session_id", operation.session_id)
        .eq("workspace_id", operation.workspace_id)
        .abortSignal(signal)
        .maybeSingle();
      if (error || !data) return null;
      artifact = data;
    }
    signal.throwIfAborted();
    const evidence = evidenceResult.data;
    const visualProofs: VisualProofLink[] = (proofs.data ?? []).map((proof) => ({
      id: proof.id,
      label: proof.label,
      evidenceKey: proof.evidence_key,
      widthPx: proof.width_px,
      heightPx: proof.height_px,
      sha256: proof.sha256,
    }));
    const browserProofs: BrowserProofLink[] = (browser.data ?? []).map((asset) => ({
      id: asset.id,
      kind: asset.content_type === "video/webm" ? "video" : "screenshot",
      label: asset.content_type === "video/webm" ? "Browser recording" : "Browser screenshot",
    }));
    const input: CanonicalPrBodyInput = {
      appOrigin: resolveAppOrigin(),
      workspaceSlug: workspaceResult.data.slug,
      sessionNumber: sessionResult.data.number,
      sessionTitle: sessionResult.data.title,
      artifactId,
      stageSlug: artifact?.stage_slug ?? null,
      stageName: runResult.data?.stage_name ?? null,
      runId: operation.checkpoint_run_id,
      commitSha:
        evidence?.commit_sha === operation.desired_sha
          ? evidence.commit_sha
          : operation.desired_sha,
      stageOutput:
        typeof artifact?.artifact_json === "string"
          ? neutralizeEvidenceLinks(artifact.artifact_json)
          : null,
      validation: validationSummary(evidence?.records ?? []),
      visualProofs,
      browserProofs,
    };
    return renderCanonicalPrBody(input);
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

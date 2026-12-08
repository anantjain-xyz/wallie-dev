import { z } from "zod";

import type { BrowserEvidenceScope } from "./browser-evidence-contracts";

const uuid = z.string().uuid();
const sha = z.string().regex(/^[a-f0-9]{40}$/);

export type VisualProofsScope = BrowserEvidenceScope;

export function visualProofAnchor(assetId: string) {
  return `visual-proof-${assetId}`;
}

export function isVisualProofHash(hash: string) {
  return (
    hash.startsWith("#visual-proof-") && uuid.safeParse(hash.slice("#visual-proof-".length)).success
  );
}

export function visualProofsPath(
  sessionId: string,
  selection: { runId?: string; artifactId?: string },
) {
  const query = new URLSearchParams();
  if (selection.runId) query.set("runId", selection.runId);
  if (selection.artifactId) query.set("artifactId", selection.artifactId);
  return `/api/sessions/${sessionId}/validation-evidence${query.size ? `?${query}` : ""}`;
}

export function visualProofDownloadPath(
  sessionId: string,
  assetId: string,
  selection: { runId?: string; artifactId?: string },
) {
  const query = new URLSearchParams();
  if (selection.runId) query.set("runId", selection.runId);
  if (selection.artifactId) query.set("artifactId", selection.artifactId);
  return `/api/sessions/${sessionId}/validation-evidence/visual-proofs/${assetId}${
    query.size ? `?${query}` : ""
  }`;
}

export const exactVisualProofsSchema = z.object({
  visualProofs: z
    .array(
      z.object({
        id: uuid,
        run_id: uuid,
        evidence_key: z.string().min(1).max(200),
        label: z.string().min(1).max(200),
        width_px: z.number().int().positive().max(2560),
        height_px: z.number().int().positive().max(8000),
        size_bytes: z
          .number()
          .int()
          .positive()
          .max(2 * 1024 * 1024),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        created_at: z.string(),
        commitSha: sha,
        treeSha: sha,
        downloadUrl: z.string().optional(),
      }),
    )
    .max(100),
});

export type VisualProofRecord = z.infer<typeof exactVisualProofsSchema>["visualProofs"][number];

export function visualProofScopeSelection(scope: VisualProofsScope) {
  return scope.trial
    ? { runId: scope.trial.runId, artifactId: undefined }
    : { runId: scope.runId, artifactId: scope.artifactId };
}

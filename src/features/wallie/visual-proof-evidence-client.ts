"use client";

import { useCallback } from "react";

import { useEvidenceRequest } from "./browser-evidence-client";
import {
  browserEvidencePath,
  visualProofDownloadPath,
  type SessionEvidenceScope,
} from "./browser-evidence-contracts";
import { exactVisualProofsSchema, type VisualProofRecord } from "./visual-proof-evidence-contracts";

export function useVisualProofs(scope: SessionEvidenceScope, expanded: boolean) {
  const { runId } = scope;
  const read = useCallback(
    (payload: unknown) => {
      const { visualProofs } = exactVisualProofsSchema.parse(payload);
      if (runId !== undefined && visualProofs.some((proof) => proof.run_id !== runId))
        throw new Error("Visual proof belongs to a different run.");
      return visualProofs;
    },
    [runId],
  );
  return useEvidenceRequest(browserEvidencePath(scope.sessionId, scope), expanded, read);
}

export function visualProofPath(scope: SessionEvidenceScope, proof: VisualProofRecord) {
  return visualProofDownloadPath(scope.sessionId, proof.id, scope);
}

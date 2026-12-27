"use client";

import { useEffect, useState } from "react";

import {
  browserEvidencePath,
  visualProofDownloadPath,
  type SessionEvidenceScope,
} from "./browser-evidence-contracts";
import { exactVisualProofsSchema, type VisualProofRecord } from "./visual-proof-evidence-contracts";

export function useVisualProofs(scope: SessionEvidenceScope, expanded: boolean) {
  const { runId } = scope;
  const endpoint = browserEvidencePath(scope.sessionId, scope);
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<VisualProofRecord[] | "unavailable" | null>(null);
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(endpoint, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Visual proof request failed.");
        const { visualProofs } = exactVisualProofsSchema.parse(await response.json());
        if (runId !== undefined && visualProofs.some((proof) => proof.run_id !== runId))
          throw new Error("Visual proof belongs to a different run.");
        if (!controller.signal.aborted) setResult(visualProofs);
      } catch {
        if (!controller.signal.aborted) setResult("unavailable");
      }
    })();
    return () => controller.abort();
  }, [endpoint, expanded, request, runId]);

  return {
    result,
    reset: () => setResult(null),
    retry: () => {
      setResult(null);
      setRequest((value) => value + 1);
    },
  };
}

export function visualProofPath(scope: SessionEvidenceScope, proof: VisualProofRecord) {
  return visualProofDownloadPath(scope.sessionId, proof.id, scope);
}

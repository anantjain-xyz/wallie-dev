"use client";

import { useEffect, useState } from "react";

import { fetchBrowserEvidenceAsset } from "./browser-evidence-client";
import {
  exactVisualProofsSchema,
  visualProofDownloadPath,
  visualProofsPath,
  visualProofScopeSelection,
  type VisualProofRecord,
  type VisualProofsScope,
} from "./visual-proof-evidence-contracts";

export function useVisualProofs(scope: VisualProofsScope, expanded: boolean) {
  const selection = visualProofScopeSelection(scope);
  const endpoint = scope.trial
    ? `${scope.trial.endpoint}/visual-proofs`
    : visualProofsPath(scope.sessionId, selection);
  const runId = scope.trial?.runId ?? scope.runId;
  const commitSha = scope.trial?.commitSha;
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
        if (
          visualProofs.some(
            (proof) =>
              (runId !== undefined && proof.run_id !== runId) ||
              (commitSha !== undefined && proof.commitSha !== commitSha),
          )
        )
          throw new Error("Visual proof belongs to a different revision.");
        if (!controller.signal.aborted) setResult(visualProofs);
      } catch {
        if (!controller.signal.aborted) setResult("unavailable");
      }
    })();
    return () => controller.abort();
  }, [commitSha, endpoint, expanded, request, runId]);

  return {
    result,
    reset: () => setResult(null),
    retry: () => {
      setResult(null);
      setRequest((value) => value + 1);
    },
  };
}

export function visualProofPath(scope: VisualProofsScope, proof: VisualProofRecord) {
  const selection = visualProofScopeSelection(scope);
  return visualProofDownloadPath(scope.trial ? "" : scope.sessionId, proof.id, selection);
}

export { fetchBrowserEvidenceAsset as fetchVisualProof };

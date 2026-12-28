"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import {
  browserEvidencePath,
  exactBrowserEvidenceSchema,
  type BrowserEvidenceScope,
} from "./browser-evidence-contracts";

function subscribeToHash(change: () => void) {
  window.addEventListener("hashchange", change);
  return () => window.removeEventListener("hashchange", change);
}

export function useBrowserEvidenceHash() {
  return useSyncExternalStore(
    subscribeToHash,
    () => window.location.hash,
    () => "",
  );
}

/** Loads evidence while its section is open. Keep `read` stable: a new one loads again. */
export function useEvidenceRequest<T extends readonly unknown[]>(
  endpoint: string,
  expanded: boolean,
  read: (payload: unknown) => T,
) {
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<T | "unavailable" | null>(null);
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(endpoint, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Evidence request failed.");
        const evidence = read(await response.json());
        if (!controller.signal.aborted) setResult(evidence);
      } catch {
        if (!controller.signal.aborted) setResult("unavailable");
      }
    })();
    return () => controller.abort();
  }, [endpoint, expanded, read, request]);

  return {
    result,
    reset: () => setResult(null),
    retry: () => {
      setResult(null);
      setRequest((value) => value + 1);
    },
  };
}

export function useBrowserEvidence(scope: BrowserEvidenceScope, expanded: boolean) {
  const endpoint = scope.trial ? scope.trial.endpoint : browserEvidencePath(scope.sessionId, scope);
  const runId = scope.trial?.runId ?? scope.runId;
  const attemptCount = scope.trial?.attemptCount;
  const commitSha = scope.trial?.commitSha;
  const treeSha = scope.trial?.treeSha;
  const read = useCallback(
    (payload: unknown) => {
      const { browserEvidence } = exactBrowserEvidenceSchema.parse(payload);
      if (
        browserEvidence.some(
          (item) =>
            (runId !== undefined && item.runId !== runId) ||
            (attemptCount !== undefined && item.attemptCount !== attemptCount) ||
            (commitSha !== undefined && item.commitSha !== commitSha) ||
            (treeSha !== undefined && item.treeSha !== treeSha),
        )
      )
        throw new Error("Evidence belongs to a different revision.");
      return browserEvidence;
    },
    [attemptCount, commitSha, runId, treeSha],
  );
  return useEvidenceRequest(endpoint, expanded, read);
}

export async function fetchBrowserEvidenceAsset(
  path: string,
  signal: AbortSignal,
): Promise<Response | "expired" | "erased"> {
  const response = await fetch(path, { cache: "no-store", signal });
  if (response.status !== 410) return response;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  if (typeof body === "object" && body && "availability" in body) {
    if (body.availability === "expired" || body.availability === "erased") return body.availability;
  }
  return response;
}

/**
 * Loads a PNG of exactly `expectedBytes`, with the size its header states. Null when the bytes
 * are not that image; callers check the dimensions they allow.
 */
export async function loadEvidencePng(path: string, expectedBytes: number, signal: AbortSignal) {
  const response = await fetchBrowserEvidenceAsset(path, signal);
  if (typeof response === "string") return response;
  if (!response.ok || response.headers.get("content-type") !== "image/png") return null;
  const blob = await response.blob();
  if (blob.size !== expectedBytes || blob.size < 24) return null;
  const header = new DataView(await blob.slice(0, 24).arrayBuffer());
  if (
    header.getUint32(0) !== 0x89504e47 ||
    header.getUint32(4) !== 0x0d0a1a0a ||
    header.getUint32(8) !== 13 ||
    header.getUint32(12) !== 0x49484452
  )
    return null;
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  return width > 0 && height > 0 ? { blob, width, height } : null;
}

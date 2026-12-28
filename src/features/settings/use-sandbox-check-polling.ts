"use client";

import { useEffect, useEffectEvent } from "react";

import type {
  SandboxCapabilityCheckLatestResponse,
  SandboxCapabilityCheckState,
} from "@/lib/sandbox-capabilities/contracts";

const POLL_INTERVAL_MS = 2_000;
const POLL_TIMEOUT_MS = 10_000;

/**
 * Reads a running sandbox check again every two seconds, one request at a time.
 * `url` is null while no check is running. A new `url` or `checkId` drops the request in flight.
 */
export function useSandboxCheckPolling({
  checkId,
  describeError,
  errorText,
  onCheck,
  onError,
  url,
}: {
  checkId: string | null | undefined;
  /** The message for a refused read, or nothing to show `errorText`. */
  describeError: (status: number, body: unknown) => string | null | undefined;
  errorText: string;
  onCheck: (check: SandboxCapabilityCheckState) => void;
  onError: (message: string) => void;
  url: string | null;
}) {
  // Separate from `poll`, so an answer meets the setup on screen now, not when it was asked for.
  const receive = useEffectEvent((check: SandboxCapabilityCheckState) => onCheck(check));
  const poll = useEffectEvent(async (url: string, signal: AbortSignal) => {
    try {
      const response = await fetch(url, {
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(POLL_TIMEOUT_MS)]),
      });
      const body = (await response.json().catch(() => null)) as
        | (SandboxCapabilityCheckLatestResponse & { error?: string })
        | null;
      if (signal.aborted) return;
      if (!response.ok || !body?.check) {
        onError(describeError(response.status, body) ?? errorText);
        return;
      }
      receive(body.check);
    } catch {
      if (!signal.aborted) onError(errorText);
    }
  });

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    let polling = false;
    const timer = window.setInterval(async () => {
      if (polling) return;
      polling = true;
      await poll(url, controller.signal);
      polling = false;
    }, POLL_INTERVAL_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [checkId, url]);
}

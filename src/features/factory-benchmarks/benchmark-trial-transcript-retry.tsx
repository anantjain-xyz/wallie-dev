"use client";

import { useEffect, useRef, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { PageSection } from "@/components/ui/page-shell";
import type { RunTranscriptPage } from "@/features/wallie/run-transcript-contracts";
import { RunTranscriptLive } from "@/features/wallie/run-transcript-live";

export function BenchmarkTrialTranscriptRetry({
  workspaceId,
  runId,
  attemptCount,
  endpoint,
}: {
  workspaceId: string;
  runId: string;
  attemptCount: number;
  endpoint: string;
}) {
  const [state, setState] = useState<RunTranscriptPage | "loading" | "unavailable" | "retry">(
    "retry",
  );
  const request = useRef<AbortController | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const unavailable = useRef<HTMLParagraphElement>(null);
  const restoreFocus = useRef(false);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!restoreFocus.current) return;
    (state === "unavailable" ? unavailable.current : transcript.current)?.focus({
      preventScroll: true,
    });
  }, [state]);

  async function retry() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    setState("loading");
    try {
      const response = await fetch(endpoint, { signal, cache: "no-store" });
      const noLongerAvailable = [401, 403, 404, 410].includes(response.status);
      if (!response.ok && !noLongerAvailable) throw new Error();
      const page: RunTranscriptPage | null = noLongerAvailable ? null : await response.json();
      signal.throwIfAborted();
      restoreFocus.current = document.activeElement === button.current;
      setState(page?.runId === runId && page.attemptCount === attemptCount ? page : "unavailable");
    } catch {
      if (!controller.signal.aborted) setState("retry");
    } finally {
      request.current = null;
    }
  }

  if (typeof state !== "string")
    return (
      <div ref={transcript} aria-label="Transcript" role="group" tabIndex={-1}>
        <RunTranscriptLive
          workspaceId={workspaceId}
          runId={runId}
          initialPage={state}
          trialEndpoint={endpoint}
        />
      </div>
    );

  const pending = state === "loading";
  return (
    <PageSection title="Transcript">
      <div className="ui-sheet space-y-2 p-4 sm:p-5">
        <p role="status" className="type-secondary text-muted" ref={unavailable} tabIndex={-1}>
          {state === "unavailable"
            ? "This attempt’s transcript isn’t available. Refresh trial evidence to check again."
            : pending
              ? "Loading transcript…"
              : "Couldn’t load the transcript."}
        </p>
        {state !== "unavailable" ? (
          <Button
            ref={button}
            type="button"
            aria-disabled={pending}
            className="ui-button aria-disabled:cursor-not-allowed aria-disabled:text-muted"
            onClick={() => {
              if (state === "retry") void retry();
            }}
          >
            <ActionButtonLabel idle="Retry transcript" pending={pending} pendingLabel="Retrying…" />
          </Button>
        ) : null}
      </div>
    </PageSection>
  );
}

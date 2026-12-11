"use client";

import Link from "next/link";
import { type MouseEvent, useEffect, useState } from "react";
import { Wallie, type WallieMood } from "@/components/shared/wallie";

export const SESSION_REVIEW_DECISION_ID = "session-review-decision";

/** How long Wallie celebrates an approval before settling back to idle. */
export const CELEBRATION_MS = 2400;

export function SessionReviewHandoff({
  title,
  status,
  detail,
  confirmation,
  jumpLabel,
  onRetry,
  retryLabel = "Check review link again",
  recoveryHref,
  recoveryLabel = "Open current review",
}: {
  title?: string;
  status?: string;
  detail?: string;
  confirmation?: string;
  jumpLabel?: string;
  onRetry?: () => void;
  retryLabel?: string;
  recoveryHref?: string;
  recoveryLabel?: string;
}) {
  // Celebrate each confirmation once; a re-render of the same receipt keeps Wallie settled.
  const [celebrated, setCelebrated] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!confirmation || celebrated === confirmation) return;
    const timer = window.setTimeout(() => setCelebrated(confirmation), CELEBRATION_MS);
    return () => window.clearTimeout(timer);
  }, [confirmation, celebrated]);

  function jumpToDecision(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = document.getElementById(SESSION_REVIEW_DECISION_ID);
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  if (!title) return null;
  // A plain pending review: the decision bar already names the stage and version.
  const namedByDecision =
    jumpLabel === "Jump to decision" &&
    !status &&
    !detail &&
    !confirmation &&
    !onRetry &&
    !recoveryHref;
  const pendingDecision = !confirmation && !onRetry && !recoveryHref && !!jumpLabel;
  const mood: WallieMood | undefined = confirmation
    ? celebrated === confirmation
      ? "idle"
      : "happy"
    : pendingDecision && status
      ? "thinking"
      : pendingDecision && jumpLabel === "Jump to decision"
        ? "review"
        : undefined;
  return (
    <section
      aria-labelledby="session-review-handoff-heading"
      data-named-by-decision={namedByDecision ? "" : undefined}
      className="relative flex min-w-0 items-start gap-2"
    >
      <span className="-my-1 shrink-0 text-accent" hidden={!mood}>
        <Wallie mood={mood ?? "idle"} className="h-9 w-10" />
      </span>
      <div className="min-w-0">
        <div aria-live="polite" aria-atomic="true">
          <h2
            className="text-pretty text-base font-semibold [overflow-wrap:anywhere]"
            id="session-review-handoff-heading"
          >
            {title}
          </h2>
          {status ? <p className="mt-1 text-sm text-muted">{status}</p> : null}
          {detail ? <p className="mt-1 text-sm text-muted">{detail}</p> : null}
        </div>
        {onRetry ? (
          <button
            type="button"
            className="mr-4 inline-flex min-h-11 items-center rounded-content text-sm text-accent underline underline-offset-2 focus-visible:outline-accent sm:min-h-8"
            onClick={onRetry}
          >
            {retryLabel}
          </button>
        ) : null}
        {recoveryHref ? (
          <Link
            className="inline-flex min-h-11 items-center rounded-content text-sm text-accent hover:underline focus-visible:outline-accent sm:min-h-8"
            href={recoveryHref}
          >
            {recoveryLabel}
          </Link>
        ) : jumpLabel ? (
          <a
            className="sr-only focus:not-sr-only focus:absolute focus:z-20 focus:rounded-content focus:bg-sheet focus:p-2 focus:text-accent focus:outline-accent"
            href={`#${SESSION_REVIEW_DECISION_ID}`}
            onClick={jumpToDecision}
          >
            {jumpLabel} <span aria-hidden="true">↓</span>
          </a>
        ) : null}
      </div>
    </section>
  );
}

"use client";

import { useEffect, useId, useRef } from "react";

import { Spinner } from "@/components/shared/spinner";
import { TimeDisplay } from "@/components/shared/time-display";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { botThreadSummaryErrorCopy } from "./bot-summary-contracts";
import type { BotThreadSummaryState } from "./bot-summary-state";

export type BotSummaryPanelProps = {
  botName: string;
  className?: string;
  /** The time the summary was read at, so the first render matches the server's clock. */
  initialNow: string;
  onAskClear: () => void;
  onCancelClear: () => void;
  onConfirmClear: () => void;
  onReload: () => void;
  state: BotThreadSummaryState;
};

/**
 * The Summary section of the bot's settings: the rolling summary of the older
 * part of the conversation that the bot reads before every reply, what it
 * covers, and Clear, which asks first. Pure: the section owns the requests.
 * The summary is plain text, never Markdown or HTML.
 */
export function BotSummaryPanel(props: BotSummaryPanelProps) {
  const { botName, className, initialNow, onReload, state } = props;
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const clearRef = useRef<HTMLButtonElement | null>(null);
  const phase = state.clear.phase;
  const previousPhaseRef = useRef(phase);
  useEffect(() => {
    const previous = previousPhaseRef.current;
    previousPhaseRef.current = phase;
    if (phase === "confirming" && previous !== "confirming") confirmRef.current?.focus();
    if (phase === "idle" && previous === "confirming") clearRef.current?.focus();
    // The summary and its buttons go away: keep focus in the section.
    if (phase === "cleared" && previous !== "cleared") headingRef.current?.focus();
  }, [phase]);

  const summary = state.summary;
  return (
    <section
      aria-labelledby={headingId}
      className={cn("space-y-3", className)}
      data-bot-summary-section=""
    >
      <div className="space-y-1">
        <h3
          className="text-sm font-semibold text-foreground outline-none"
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
        >
          Conversation summary
        </h3>
        <p className="text-sm leading-6 text-muted">
          When this conversation gets long, {botName} keeps a short summary of the older messages it
          can no longer see in full, and reads it before every reply. A model writes it, so it can
          miss things; it never gives {botName} more access.
        </p>
      </div>
      {state.load === "loading" ? (
        <p aria-busy="true" className="text-sm text-muted" role="status">
          Loading summary…
        </p>
      ) : state.load === "failed" ? (
        <div className="space-y-3" data-bot-summary-load-error="">
          <p className="text-sm text-foreground" role="alert">
            {state.loadError === "not_found"
              ? `${botName}’s summary isn’t available.`
              : `Couldn’t load ${botName}’s summary. ${botThreadSummaryErrorCopy(state.loadError ?? "server")}`}
          </p>
          {state.loadError === "not_found" ? null : (
            <Button className="ui-button min-h-9 text-sm" onClick={onReload} type="button">
              Try again
            </Button>
          )}
        </div>
      ) : summary === null ? (
        <p
          className="rounded-content border border-border bg-control-muted px-3 py-3 text-sm text-muted"
          data-bot-summary-empty={phase === "cleared" ? "cleared" : ""}
          role={phase === "cleared" ? "status" : undefined}
        >
          {phase === "cleared"
            ? `Summary cleared. Older messages are still in this conversation; ${botName} starts a new summary from the oldest of them as the conversation goes on.`
            : `No summary yet. ${botName} writes one once older messages no longer fit in what it reads for a reply.`}
        </p>
      ) : (
        <div className="space-y-2" data-bot-summary={phase}>
          <p
            aria-label={`${botName}’s summary`}
            role="group"
            className="max-h-64 overflow-y-auto rounded-content border border-border bg-control-muted px-3 py-2.5 text-sm leading-6 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
            data-bot-summary-text=""
            tabIndex={0}
          >
            {summary.text}
          </p>
          <p className="text-xs text-muted" data-bot-summary-covers="">
            {summary.coversThroughAt ? (
              <>
                Covers messages up to{" "}
                <TimeDisplay
                  absoluteStyle="short"
                  initialNow={initialNow}
                  value={summary.coversThroughAt}
                />
                .{" "}
              </>
            ) : (
              "Covers the oldest part of this conversation. "
            )}
            Updated{" "}
            <TimeDisplay absoluteStyle="short" initialNow={initialNow} value={summary.writtenAt} />.
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted">
            {phase === "confirming" ? (
              <span className="flex flex-wrap items-center gap-2" role="group">
                <span className="text-foreground">
                  Clear the summary? Older messages stay in the conversation.
                </span>
                <Button
                  className="ui-button-danger min-h-9 text-xs"
                  onClick={props.onConfirmClear}
                  ref={confirmRef}
                  type="button"
                >
                  Clear
                </Button>
                <Button
                  className="ui-button min-h-9 text-xs"
                  onClick={props.onCancelClear}
                  type="button"
                >
                  Keep
                </Button>
              </span>
            ) : phase === "clearing" ? (
              <span className="inline-flex min-h-9 items-center gap-2" role="status">
                <Spinner />
                Clearing…
              </span>
            ) : (
              <Button
                aria-label={
                  phase === "failed" ? "Try clearing the summary again" : "Clear the summary"
                }
                className="ui-button min-h-9 text-xs"
                onClick={phase === "failed" ? props.onConfirmClear : props.onAskClear}
                ref={clearRef}
                type="button"
              >
                {phase === "failed" ? "Try again" : "Clear"}
              </Button>
            )}
          </div>
          {state.clear.phase === "failed" ? (
            <p className="text-xs text-foreground" role="alert">
              Couldn’t clear the summary. {botThreadSummaryErrorCopy(state.clear.error)}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}

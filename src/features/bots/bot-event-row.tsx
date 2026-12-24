"use client";

import Link from "next/link";

import { Button } from "@/components/ui/button";
import type { BotSessionEventNotice } from "@/lib/bots/message-payload";
import { cn } from "@/lib/utils";

import { BOT_WAITING_TARGET } from "./bot-card";
import { BOT_ROW_GRID, BotTime } from "./bot-message-group";
import { botSessionEventLabel } from "./bot-thread-layout";

/** A session reference inside a line of text: "#142", quiet until hovered. */
export const BOT_SESSION_REF =
  "rounded-full bg-control-muted px-1.5 text-[0.94em] font-semibold whitespace-nowrap text-foreground tabular-nums no-underline transition-colors duration-150 hover:bg-accent-soft hover:text-accent motion-reduce:transition-none";

const DOT: Record<BotSessionEventNotice["event"], string> = {
  review_ready: "bg-accent",
  clarification_asked: "bg-accent",
  run_failed: "bg-danger",
  session_done: "bg-success",
};

/** The link's accessible name keeps saying what opening the session is for. */
function sessionEventLink(event: BotSessionEventNotice) {
  switch (event.event) {
    case "review_ready":
      return `Review #${event.session.number}`;
    case "clarification_asked":
      return `Answer #${event.session.number}`;
    default:
      return `Open #${event.session.number}`;
  }
}

/** What leads the session reference: "Plan of", "Build run of", or nothing. */
function sessionEventLead(event: BotSessionEventNotice) {
  if (!event.stageName) return null;
  if (event.event === "review_ready") return `${event.stageName} of`;
  if (event.event === "run_failed" && event.reason !== "budget_exhausted") {
    return `${event.stageName} run of`;
  }
  return null;
}

export type BotEventQuickAction = { label: string; text: string };

/**
 * The questions an event row offers to ask the bot, as the member would type
 * them. Pressing one sends it, like a starter prompt: the bot reads the session
 * and answers, or proposes a card the member confirms ("Approve" and "Retry"
 * lead to one). Nothing acts on the session directly. A budget that ran out cannot be retried, so a run that
 * stopped for that only offers "Why?".
 */
export function botEventQuickActions(event: BotSessionEventNotice): BotEventQuickAction[] {
  const number = `#${event.session.number}`;
  switch (event.event) {
    case "review_ready":
      return [
        { label: "Brief me", text: `Brief me on ${number}` },
        { label: "Draft feedback", text: `Draft feedback for ${number}` },
        { label: "Approve", text: `Approve ${number}` },
      ];
    case "clarification_asked":
      return [{ label: "Draft an answer", text: `Draft an answer for ${number}` }];
    case "run_failed":
      return event.reason === "budget_exhausted"
        ? [{ label: "Why?", text: `Why did ${number} stop?` }]
        : [
            { label: "Why?", text: `Why did ${number} fail?` },
            { label: "Retry", text: `Retry ${number}` },
          ];
    case "session_done":
      return [];
  }
}

/**
 * Wallie telling the owner that a session changed, as one compact line: a dot
 * by kind, the label, the session, the time, and, while the event still waits
 * for the member, the questions they can ask about it. Once something in the
 * thread answered it, the dot goes hollow and the actions go.
 */
export function BotSessionEventRow({
  at,
  botName,
  event,
  hydrated,
  onAsk,
  rowKey,
  waiting,
}: {
  at: string;
  botName: string;
  event: BotSessionEventNotice;
  hydrated: boolean;
  /** Sends a prepared question; no quick actions without it (an archived bot). */
  onAsk?: (text: string) => void;
  /** The row's key, which the "Waiting on you" tray scrolls to. */
  rowKey: string;
  /** Nothing in the thread answered this event yet. */
  waiting: boolean;
}) {
  const label = botSessionEventLabel(event);
  const lead = sessionEventLead(event);
  const actions = waiting && onAsk ? botEventQuickActions(event) : [];
  const filled = waiting || event.event === "session_done";
  return (
    <div
      className={BOT_ROW_GRID}
      data-bot-event-waiting={waiting ? "" : undefined}
      data-bot-session-event={event.event}
    >
      <div aria-hidden="true" className="flex justify-center pt-[7.5px]">
        <span
          className={cn(
            "size-[7px] rounded-full",
            filled ? DOT[event.event] : "shadow-[inset_0_0_0_1.5px_var(--color-border-strong)]",
          )}
        />
      </div>
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1 rounded-control text-[13px] leading-[22px]",
          BOT_WAITING_TARGET,
        )}
        data-bot-waiting-target={rowKey}
        tabIndex={-1}
      >
        <span
          className={cn(
            "whitespace-nowrap",
            waiting ? "font-semibold text-foreground" : "font-medium text-muted",
          )}
        >
          {label}
        </span>
        <span className="min-w-0 text-muted [overflow-wrap:anywhere]">
          {lead ? `${lead} ` : null}
          <Link
            aria-label={`${sessionEventLink(event)}: ${event.session.title}`}
            className={BOT_SESSION_REF}
            href={event.session.path}
          >
            #{event.session.number}
          </Link>{" "}
          {event.session.title}
        </span>
        {actions.length ? (
          <span className="inline-flex flex-wrap gap-2">
            {actions.map((action) => (
              <Button
                aria-label={`Ask ${botName}: ${action.text}`}
                className="ui-button min-h-[26px] px-2 py-0.5 text-xs whitespace-nowrap"
                key={action.label}
                onClick={() => onAsk?.(action.text)}
                type="button"
              >
                {action.label}
              </Button>
            ))}
          </span>
        ) : null}
        <BotTime
          at={at}
          className="ms-auto text-xs whitespace-nowrap text-muted"
          hydrated={hydrated}
        />
      </div>
    </div>
  );
}

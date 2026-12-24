"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";

import { MarkdownContent } from "@/components/shared/markdown-content";
import { WALLIE_POKE_HOST } from "@/components/shared/wallie-attention";
import { WallieAvatar } from "@/components/shared/wallie-avatar";
import type { WallieMood } from "@/components/shared/wallie-rig";
import { Button } from "@/components/ui/button";
import { botImageApiPath } from "@/lib/bots/image-contracts";
import { cn } from "@/lib/utils";

import type { BotSentImage } from "./bot-image-drafts";
import { botSendErrorCopy } from "./bot-send-errors";
import { BotStreamText } from "./bot-stream-text";
import type { BotSummary, BotThreadMessage } from "./bot-thread-contracts";
import type { BotThreadItem } from "./bot-thread-layout";
import type { BotThreadRow, PendingBotMessage } from "./bot-thread-state";
import { botClockTime, botDayLabel } from "./bot-thread-time";

type ToolStepMessage = Extract<BotThreadMessage, { view: "tool_step" }>;
type BotGroupItem = Extract<BotThreadItem, { kind: "bot" }>;

/** The avatar column and the gap beside it; events and cards line up with the text column. */
export const BOT_ROW_GRID = "grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-3 max-sm:gap-x-2.5";

/** A time of day; the day line above it gives the date. UTC until hydrated (see `bot-thread-time.ts`). */
export function BotTime({
  at,
  className,
  hydrated,
}: {
  at: string;
  className?: string;
  hydrated: boolean;
}) {
  return (
    <time className={cn("tabular-nums", className)} dateTime={at}>
      {botClockTime(at, hydrated)}
    </time>
  );
}

export function BotDayLine({ at, hydrated, now }: { at: string; hydrated: boolean; now: number }) {
  return (
    <div
      className="flex items-center gap-3 type-annotation font-mono tracking-[0.06em] text-muted uppercase before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
      data-bot-day=""
      role="separator"
    >
      {botDayLabel(at, now, hydrated)}
    </div>
  );
}

/**
 * One of the member's messages: a bubble on the right, its time beside it.
 * The time's space is always reserved and only its opacity changes, so
 * showing it never moves the thread. It shows on hover, and for every message
 * while keyboard focus is in the conversation: a message is not a tab stop.
 */
export function BotMemberRow({
  botId,
  disabled,
  hydrated,
  onEdit,
  onRetry,
  row,
}: {
  /** For the image route of the message's images. */
  botId: string;
  /** The composer is closed: a failed message offers Dismiss instead of Edit. */
  disabled: boolean;
  hydrated: boolean;
  onEdit: (pending: PendingBotMessage) => void;
  onRetry: (pending: PendingBotMessage) => void;
  row: BotThreadRow;
}) {
  const pending = row.type === "pending" ? row.pending : null;
  const message = row.type === "message" && row.message.view === "user" ? row.message : null;
  if (!pending && !message) return null;
  const text = pending ? pending.text : message!.text;
  const images: BotSentImage[] = (pending ? pending.images : message!.images) ?? [];
  const copy = pending?.error ? botSendErrorCopy(pending.error) : null;
  const sending = pending?.status === "sending";
  return (
    <div className="flex flex-col items-end" data-bot-member={pending ? pending.status : "sent"}>
      <div className="group/member flex w-full items-end justify-end gap-2">
        <span
          className={cn(
            "shrink-0 type-annotation pb-0.5 leading-[18px] whitespace-nowrap text-muted tabular-nums transition-opacity duration-150",
            sending
              ? "opacity-100"
              : "opacity-0 group-hover/member:opacity-100 group-focus-visible/thread:opacity-100 group-has-[:focus-visible]/thread:opacity-100 max-sm:hidden",
          )}
          data-bot-member-time=""
        >
          {sending ? (
            "Sending…"
          ) : message ? (
            <>
              <span className="sr-only">You, </span>
              <BotTime at={message.createdAt} hydrated={hydrated} />
            </>
          ) : null}
        </span>
        <div className="flex max-w-[min(78%,34rem)] flex-col items-end gap-1.5 max-sm:max-w-[88%]">
          {images.length ? (
            <ul
              aria-label="Attached images"
              className={cn("flex flex-wrap justify-end gap-1.5", sending && "opacity-70")}
              data-bot-member-images=""
            >
              {images.map((image) => {
                const href = botImageApiPath(botId, image.id);
                return (
                  <li key={image.id}>
                    <a
                      className="block size-24 overflow-hidden rounded-content border border-border bg-control-muted focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none max-sm:size-20"
                      href={href}
                      rel="noopener"
                      target="_blank"
                    >
                      {/* The owner-only image route (or this tab's preview): next/image cannot fetch it. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        alt={image.fileName}
                        className="size-full object-cover"
                        height={96}
                        loading="lazy"
                        src={image.previewUrl ?? href}
                        width={96}
                      />
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <p
            className={cn(
              "rounded-panel rounded-br-md border border-border bg-control-muted px-3.5 py-2 text-[15px] leading-6 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]",
              sending && "opacity-70",
            )}
          >
            {text}
          </p>
        </div>
      </div>
      {pending && pending.status === "failed" ? (
        <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
          <p className="text-xs text-danger" role="alert">
            {copy?.message}
          </p>
          {copy?.retryable && !disabled ? (
            <Button
              className="ui-button min-h-9 text-xs"
              onClick={() => onRetry(pending)}
              type="button"
            >
              Retry
            </Button>
          ) : null}
          <Button
            className="ui-button min-h-9 text-xs"
            onClick={() => onEdit(pending)}
            type="button"
          >
            {disabled ? "Dismiss" : "Edit"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function stepLabel({ step }: ToolStepMessage) {
  return step.summary ?? step.tool ?? "Tool step";
}

/** The one-line summary of a turn's activity: the first two steps, then a count. */
export function botActivityLine(steps: readonly ToolStepMessage[]) {
  const labels = steps.map(stepLabel);
  return labels.length > 2
    ? `${labels.slice(0, 2).join(" · ")} · +${labels.length - 2} more`
    : labels.join(" · ");
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className={cn(
        "size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
        open && "rotate-90",
      )}
      fill="none"
      viewBox="0 0 16 16"
    >
      <path
        d="M6 4l4 4-4 4"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
      />
    </svg>
  );
}

function StepList({ steps }: { steps: readonly ToolStepMessage[] }) {
  return (
    <ul
      aria-label="Activity"
      className="mt-1 mb-2 grid gap-0.5 border-s border-border type-secondary py-1.5 ps-3 text-muted"
    >
      {steps.map(({ sequence, step }) => (
        <li className="flex min-w-0 flex-wrap items-baseline gap-x-2" key={sequence}>
          <span
            aria-hidden="true"
            className={step.status === "failed" ? "text-danger" : "text-success"}
          >
            {step.status === "failed" ? "✕" : "✓"}
          </span>
          <span className="sr-only">{step.status === "failed" ? "Failed:" : "Done:"}</span>
          <span className="text-foreground [overflow-wrap:anywhere]">
            {step.summary ?? step.tool ?? "Tool step"}
          </span>
          {step.tool ? (
            <code className="font-mono text-xs [overflow-wrap:anywhere]">
              {step.tool}
              {step.arguments ? `(${step.arguments})` : null}
            </code>
          ) : step.arguments ? (
            <span className="[overflow-wrap:anywhere]">{step.arguments}</span>
          ) : null}
          {step.status === "failed" && step.errorCode ? (
            <code className="font-mono text-xs text-danger">{step.errorCode}</code>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

const ACT_LINE =
  "-ms-1 inline-flex max-w-full min-h-5 items-center gap-1.5 rounded-content type-secondary px-1 text-muted";
const ACT_BUTTON =
  "cursor-pointer hover:bg-control-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent";

/** What the bot did for a finished turn: one quiet line that opens into the steps. */
export function BotActivity({
  defaultOpen,
  steps,
}: {
  defaultOpen: boolean;
  steps: readonly ToolStepMessage[];
}) {
  const [open, setOpen] = useState(defaultOpen);
  const failed = steps.filter(({ step }) => step.status === "failed").length;
  return (
    <div className="min-w-0" data-bot-activity="">
      <button
        aria-expanded={open}
        className={cn(ACT_LINE, ACT_BUTTON)}
        onClick={() => setOpen((value) => !value)}
        type="button"
      >
        <Chevron open={open} />
        <span className="min-w-0 truncate">{botActivityLine(steps)}</span>
        <span className="sr-only">
          {steps.length === 1 ? ", 1 step" : `, ${steps.length} steps`}
        </span>
        {failed ? <span className="shrink-0 text-danger">· {failed} failed</span> : null}
      </button>
      {open ? <StepList steps={steps} /> : null}
    </div>
  );
}

/**
 * The working turn's status line: a shimmer over what the bot is doing now
 * ("Thinking it through", then the label of its latest step), which opens
 * into the steps so far. Under reduced motion the shimmer is still text.
 */
function BotLiveLine({
  botName,
  label,
  steps,
}: {
  botName: string;
  label: string;
  steps: readonly ToolStepMessage[];
}) {
  const [open, setOpen] = useState(false);
  const text = (
    <>
      <span className="sr-only">{botName}: </span>
      <span className="activity-shimmer min-w-0 truncate">{label}</span>
    </>
  );
  return (
    <div className="min-w-0" data-bot-live="" role="status">
      {steps.length ? (
        <>
          <button
            aria-expanded={open}
            className={cn(ACT_LINE, ACT_BUTTON)}
            onClick={() => setOpen((value) => !value)}
            type="button"
          >
            <Chevron open={open} />
            {text}
            <span className="sr-only">
              {steps.length === 1 ? ", 1 step so far" : `, ${steps.length} steps so far`}
            </span>
          </button>
          {open ? <StepList steps={steps} /> : null}
        </>
      ) : (
        <p className={ACT_LINE}>{text}</p>
      )}
    </div>
  );
}

function moodOf(item: BotGroupItem, stepping: boolean, writing: boolean): WallieMood {
  if (writing) return "working";
  if (!item.live) return "idle";
  return stepping ? "working" : "thinking";
}

/** The answer's type: the stored answer and the streamed one share it, so the handoff keeps its place. */
const ANSWER_CLASS =
  "max-w-[68ch] min-w-0 text-[15px] leading-6 [overflow-wrap:anywhere] [&_ol]:pl-7";

/**
 * The bot's rows of one turn under one avatar, name and time: its activity,
 * answer, cards and outcome. A stopped turn says so quietly beside the time.
 * While the turn works, the group ends in the live status line.
 */
export function BotMessageGroup({
  bot,
  hydrated,
  item,
  liveLabel,
  renderRow,
  stopping,
  streamText = null,
  toolStepsOpen,
}: {
  bot: Pick<BotSummary, "id" | "name" | "look" | "color">;
  hydrated: boolean;
  item: BotGroupItem;
  /** What the working turn is doing when it has no step yet ("Thinking it through"). */
  liveLabel: string;
  /** Renders a row this group does not draw itself (cards, notices, outcomes). */
  renderRow: (row: BotThreadRow) => ReactNode;
  /** The member pressed Stop and the route has not answered yet. */
  stopping: boolean;
  /**
   * The reply this group's turn is writing (`botReplyStreamView`), shown
   * where the answer will go when the group is `streaming`. While it shows,
   * it takes the live line's place, and the steps so far fold into the
   * activity line as they do once the answer is in.
   */
  streamText?: string | null;
  toolStepsOpen: boolean;
}) {
  const last = item.rows.at(-1);
  const writing = item.streaming && Boolean(streamText);
  // The working turn's newest steps become its live line.
  const liveTools = item.live && !writing && last?.type === "tools" ? last : null;
  const liveSteps = liveTools?.steps ?? [];
  const latestStep = liveSteps.at(-1) ?? item.liveStep;
  const label = stopping ? "Stopping…" : latestStep ? stepLabel(latestStep) : liveLabel;
  const brief = item.brief;
  return (
    <div
      className={BOT_ROW_GRID}
      data-bot-brief={brief ? brief.event : undefined}
      data-bot-group={item.live ? "live" : item.stopped ? "stopped" : ""}
    >
      <div className="flex justify-center pt-0.5" {...WALLIE_POKE_HOST}>
        <WallieAvatar
          color={bot.color}
          group={bot.id}
          look={bot.look}
          mood={moodOf(item, Boolean(latestStep), writing)}
          // The working group moves with this bot's avatar elsewhere on the
          // page (the sidebar uses the same key); finished groups share one
          // resting motion, so a long thread runs two rigs per bot.
          motionKey={item.live || writing ? `bot-${bot.id}` : `bot-thread:${bot.id}:rest`}
          size={34}
        />
      </div>
      <div className="min-w-0">
        <p className="mb-0.5 flex flex-wrap items-baseline gap-x-2 text-xs leading-5 text-muted">
          <span className="text-[13px] font-semibold text-foreground">{bot.name}</span>
          {brief ? (
            <>
              <span className="rounded-full border border-border-strong type-annotation px-2 leading-[18px] font-medium">
                Brief
              </span>
              <Link
                aria-label={`Brief about session #${brief.session.number}: ${brief.session.title}`}
                className="font-medium text-accent underline-offset-2 hover:underline"
                href={brief.session.path}
              >
                #{brief.session.number}
              </Link>
            </>
          ) : null}
          {item.at ? <BotTime at={item.at} hydrated={hydrated} /> : null}
          {item.stopped ? <span data-bot-stopped="">· Stopped</span> : null}
        </p>
        <div className="flex min-w-0 flex-col gap-2">
          {item.rows.map((row) => {
            if (row === liveTools) return null;
            return (
              <BotGroupRow
                key={row.key}
                renderRow={renderRow}
                row={row}
                toolStepsOpen={toolStepsOpen}
              />
            );
          })}
          {writing ? (
            // Not a live region: the stored answer is what gets announced.
            <BotStreamText className={ANSWER_CLASS} text={streamText!} />
          ) : item.live ? (
            <BotLiveLine botName={bot.name} label={label} steps={liveSteps} />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function BotGroupRow({
  renderRow,
  row,
  toolStepsOpen,
}: {
  renderRow: (row: BotThreadRow) => ReactNode;
  row: BotThreadRow;
  toolStepsOpen: boolean;
}) {
  if (row.type === "tools") return <BotActivity defaultOpen={toolStepsOpen} steps={row.steps} />;
  // The marker beside the time says it; a stopped turn needs no row of its own.
  if (row.type === "turn-outcome" && row.outcome === "stopped") return null;
  if (row.type === "message" && row.message.view === "bot") {
    return (
      // The shared 1.25rem list indent clips two-digit markers ("10.") at 15px.
      <MarkdownContent className={ANSWER_CLASS} html={row.message.html} />
    );
  }
  return <div className="min-w-0">{renderRow(row)}</div>;
}

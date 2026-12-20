"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { Spinner } from "@/components/shared/spinner";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import type { BotCardResolution } from "@/lib/bots/message-payload";
import { workspaceSessionsPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

import type { BotActionCard } from "./bot-card-actions";
import {
  BOT_CARD_BUTTON,
  botCardActionName,
  botCardDone,
  botCardDoneLine,
  botCardEffect,
  botCardFailureCopy,
  botCardInProgress,
  botCardTextLabel,
  botCardTitle,
} from "./bot-card-copy";
import type { BotThreadMessage } from "./bot-thread-contracts";
import { botCardStatus, type BotCardLocalState, type BotCardStatus } from "./bot-thread-state";

type CardMessage = Extract<BotThreadMessage, { view: "card" }>;

/** A quiet text button: Dismiss, What was sent. Only its colours change on hover. */
export const BOT_QUIET_BUTTON =
  "inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-content px-3 text-[13px] font-medium text-muted transition-colors duration-150 hover:bg-control-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none";

/** What the tray focuses: a card or an event row, with a ring only for keyboard focus. */
export const BOT_WAITING_TARGET =
  "outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-ring)";

function statusAnnouncement(card: BotActionCard, status: BotCardStatus) {
  const name = botCardActionName(card);
  const failure = botCardFailureCopy(
    status.state === "failed" ? status.resultCode : null,
    card.kind,
  );
  switch (status.state) {
    case "confirmed":
      return `${name}: ${botCardDone(card)}`;
    case "dismissed":
      return `${name}: dismissed. ${
        card.kind === "new_session" || card.text !== null
          ? "Nothing was sent or changed."
          : "Nothing was changed."
      }`;
    case "failed":
      return status.resultCode === "unconfirmed"
        ? `${name}: not confirmed. ${failure}`
        : `${name} didn’t go through. ${failure}`;
    default:
      return null;
  }
}

/**
 * Text a card shows exactly as stored: plain text (never Markdown or HTML),
 * whitespace and line breaks kept, never shortened. A long text scrolls inside
 * a focusable region, so keyboard users can scroll it too. It sits in the box
 * an editable draft would use, so the box can become a text field later
 * without changing the card around it.
 */
function CardText({ label, text }: { label: string; text: string }) {
  const labelId = useId();
  const length = Array.from(text).length;
  return (
    <div className="mt-2.5 min-w-0">
      <p className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 text-xs leading-5 text-muted">
        <span className="font-medium text-foreground" id={labelId}>
          {label}
        </span>
        <span>
          {length.toLocaleString("en-US")} {length === 1 ? "character" : "characters"}, shown in
          full
        </span>
      </p>
      <div
        aria-labelledby={labelId}
        className="max-h-64 overflow-y-auto rounded-control border border-border-strong bg-sheet px-2.5 py-2 text-sm leading-[22px] whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
        data-bot-card-text=""
        role="region"
        tabIndex={0}
      >
        {text}
      </div>
    </div>
  );
}

/** The question an answer card replies to: quoted, quieter than the answer. */
function CardQuestion({ text }: { text: string }) {
  return (
    <div
      aria-label="Question"
      className="mt-2.5 max-h-40 overflow-y-auto border-s-2 border-dotted border-border-strong ps-2.5 text-[13px] leading-5 whitespace-pre-wrap text-muted [overflow-wrap:anywhere]"
      role="region"
      tabIndex={0}
    >
      {text}
    </div>
  );
}

/** The question and drafted text a text card carries, or nothing for other cards. */
function CardTexts({ botName, card }: { botName: string; card: BotActionCard }) {
  if (card.kind === "new_session") {
    return (
      <CardText label={botCardTextLabel("create_session", botName)} text={card.input.prompt} />
    );
  }
  if (card.text === null) return null;
  if (card.action === "answer_clarification") {
    return (
      <>
        {card.expected.question ? <CardQuestion text={card.expected.question} /> : null}
        <CardText label={botCardTextLabel("answer_clarification", botName)} text={card.text} />
      </>
    );
  }
  if (card.action === "request_changes") {
    return <CardText label={botCardTextLabel("request_changes", botName)} text={card.text} />;
  }
  return null;
}

const SESSION_LINE =
  "mt-1.5 flex min-w-0 items-center gap-2 rounded-control border border-border px-2 py-[5px] text-[13px] leading-5 text-foreground";

/**
 * The session the card concerns, as one compact line. A new-session card has
 * no session yet: its line shows the drafted title (or that there is none)
 * and the factory.
 */
function CardTarget({ botName, card }: { botName: string; card: BotActionCard }) {
  if (card.kind === "new_session") {
    return (
      <div className={SESSION_LINE} data-bot-card-target="">
        <span
          aria-hidden="true"
          className="size-[7px] shrink-0 rounded-full shadow-[inset_0_0_0_1.5px_var(--color-border-strong)]"
        />
        {card.input.title === null ? (
          <span className="min-w-0 flex-1 truncate text-muted">
            No title: {botName} names the session from the prompt.
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate font-medium">
            <span className="sr-only">{botCardTextLabel("session_title", botName)}: </span>
            {card.input.title}
          </span>
        )}
        <span className="shrink-0 text-xs text-muted">
          <span className="sr-only">Factory </span>
          {card.factory.name}
        </span>
      </div>
    );
  }
  return (
    <Link
      aria-label={`#${card.session.number} ${card.session.title}`}
      className={cn(
        SESSION_LINE,
        "transition-colors duration-150 hover:border-border-strong hover:bg-control-hover motion-reduce:transition-none",
      )}
      data-bot-card-target=""
      href={card.session.path}
    >
      <span className="shrink-0 font-semibold tabular-nums">#{card.session.number}</span>
      <span className="min-w-0 flex-1 truncate font-medium">{card.session.title}</span>
      {card.expected.stageName ? (
        <span className="shrink-0 text-xs text-muted">{card.expected.stageName}</span>
      ) : null}
    </Link>
  );
}

function CheckIcon() {
  return (
    <svg aria-hidden="true" className="size-[11px]" fill="none" viewBox="0 0 16 16">
      <path
        d="M3.5 8.5l3 3 6-7"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg aria-hidden="true" className="size-[11px]" fill="none" viewBox="0 0 16 16">
      <path d="M4 8h8" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
    </svg>
  );
}

function CrossIcon() {
  return (
    <svg aria-hidden="true" className="size-[11px]" fill="none" viewBox="0 0 16 16">
      <path
        d="M4.5 4.5l7 7m0-7-7 7"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}

function BangIcon() {
  return (
    <svg aria-hidden="true" className="size-[11px]" fill="none" viewBox="0 0 16 16">
      <path d="M8 3.5v5.5" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
      <circle cx="8" cy="12" fill="currentColor" r="1" />
    </svg>
  );
}

type Mark = "done" | "quiet" | "failed" | "unknown";

const MARK_CLASS: Record<Mark, string> = {
  done: "bg-success-soft text-success",
  quiet: "bg-control-muted text-muted",
  failed: "bg-danger-soft text-danger",
  unknown: "bg-warning-soft text-warning",
};

function ResultMark({ mark }: { mark: Mark }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "mt-0.5 grid size-4 shrink-0 place-items-center rounded-[3px]",
        MARK_CLASS[mark],
      )}
    >
      {mark === "done" ? (
        <CheckIcon />
      ) : mark === "failed" ? (
        <CrossIcon />
      ) : mark === "unknown" ? (
        <BangIcon />
      ) : (
        <MinusIcon />
      )}
    </span>
  );
}

const LINK = "font-medium text-accent underline-offset-2 hover:underline";

export type BotCardViewProps = {
  botName: string;
  /** The bot is archived or unreachable: cards can no longer be resolved. */
  closed: boolean;
  /** The session this tab started from this card, when it is a new-session card. */
  createdPath: string | null;
  /** This tab's state for the card, if it confirmed or dismissed it. */
  local: BotCardLocalState | undefined;
  message: CardMessage;
  now: number;
  onConfirm: (message: CardMessage, card: BotActionCard) => void;
  onDismiss: (message: CardMessage, card: BotActionCard) => void;
  /** Records an outcome again after recording failed; never repeats the action. */
  onRetryRecord: (message: CardMessage) => void;
  resolution: BotCardResolution | null;
  /** The row's key, which the "Waiting on you" tray scrolls to. */
  rowKey: string;
};

/**
 * A session action the bot proposed. Nothing happens until the member presses
 * the button named for the action, which calls the member's own route;
 * Dismiss only records the dismissal. Once resolved, the card collapses to a
 * single result line, and focus moves to that line if it was on the card, so
 * a keyboard user does not lose their place when the buttons go.
 */
export function BotCardView({
  botName,
  closed,
  createdPath,
  local,
  message,
  now,
  onConfirm,
  onDismiss,
  onRetryRecord,
  resolution,
  rowKey,
}: BotCardViewProps) {
  const { announce } = useOptionalLiveRegion();
  const statusRef = useRef<HTMLParagraphElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const effectId = useId();
  const textId = useId();
  const [textOpen, setTextOpen] = useState(false);
  const card =
    message.card.kind === "session_action" || message.card.kind === "new_session"
      ? message.card
      : null;
  const status: BotCardStatus | null = card
    ? botCardStatus({ card, closed, local, now, resolution })
    : null;
  const busy = status?.state === "confirming" || status?.state === "dismissing";
  const wasBusyRef = useRef(false);
  const settledText = card && status ? statusAnnouncement(card, status) : null;

  // Announce and keep focus only for a resolution this tab was waiting for.
  useEffect(() => {
    if (busy) {
      wasBusyRef.current = true;
      return;
    }
    if (!wasBusyRef.current || !settledText) return;
    wasBusyRef.current = false;
    announce(settledText);
    const active = document.activeElement;
    if (!active || active === document.body || cardRef.current?.contains(active)) {
      statusRef.current?.focus({ preventScroll: true });
    }
  }, [announce, busy, settledText]);

  if (!card || !status) {
    return (
      <div className="flex max-w-[34rem] items-start gap-2 py-[3px] text-[13px] leading-5 text-muted">
        <ResultMark mark="quiet" />
        <p className="min-w-0 [overflow-wrap:anywhere]">
          {message.card.sentence ? (
            <span className="text-foreground">{message.card.sentence} </span>
          ) : null}
          This page can’t act on this request. Nothing was changed.
        </p>
      </div>
    );
  }

  const name = botCardActionName(card);
  const newSession = card.kind === "new_session";
  const sessionsPath = newSession ? workspaceSessionsPath(card.workspace.slug) : null;
  const openSession = newSession ? (
    <Link className={LINK} href={sessionsPath!}>
      Open Sessions
    </Link>
  ) : (
    <Link className={LINK} href={card.session.path}>
      Open #{card.session.number}
    </Link>
  );
  // Text cards send something; the other cards only change state.
  const carriesText = newSession || card.text !== null;
  const nothingDone = carriesText ? "Nothing was sent or changed." : "Nothing was changed.";
  const doItYourself = newSession ? (
    <>{openSession} to start one yourself.</>
  ) : (
    <>{openSession} to do it yourself.</>
  );
  const open = status.state === "pending" || busy;
  // The route's answer was lost or unreadable: whether it happened is unknown.
  const unconfirmed = status.state === "failed" && status.resultCode === "unconfirmed";
  const primary =
    card.action === "approve" ||
    card.action === "answer_clarification" ||
    card.action === "create_session";

  if (open) {
    return (
      <div className="max-w-[34rem]" data-bot-card={status.state} ref={cardRef}>
        <article
          aria-describedby={effectId}
          aria-labelledby={titleId}
          className={cn(
            "overflow-hidden rounded-content border border-border-strong bg-sheet",
            BOT_WAITING_TARGET,
          )}
          data-bot-waiting-target={rowKey}
          tabIndex={-1}
        >
          <p className="flex items-center gap-2 border-b border-border bg-canvas px-3 py-[5px] font-mono type-annotation leading-4 tracking-[0.06em] text-muted uppercase">
            <span aria-hidden="true" className="size-1.5 shrink-0 bg-accent" />
            Needs your OK
          </p>
          <div className="px-3 pt-3 pb-3">
            <h3
              className="text-[15px] leading-[22px] font-semibold tracking-[-0.01em] text-foreground [overflow-wrap:anywhere]"
              id={titleId}
            >
              {botCardTitle(card)}
            </h3>
            <CardTarget botName={botName} card={card} />
            <CardTexts botName={botName} card={card} />
            <p className="mt-2.5 text-[13px] leading-5 text-muted" id={effectId}>
              {botCardEffect(card)}{" "}
              {carriesText
                ? "Nothing is sent until you confirm."
                : "Nothing changes until you confirm."}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <button
                aria-label={name}
                className={cn(
                  "inline-flex min-h-9 items-center gap-2",
                  primary ? "ui-button-primary" : "ui-button",
                )}
                data-bot-card-confirm=""
                disabled={busy}
                onClick={() => onConfirm(message, card)}
                type="button"
              >
                {status.state === "confirming" ? <Spinner /> : null}
                {status.state === "confirming"
                  ? botCardInProgress(card)
                  : BOT_CARD_BUTTON[card.action]}
              </button>
              <button
                aria-label={`Dismiss “${name}”`}
                className={BOT_QUIET_BUTTON}
                disabled={busy}
                onClick={() => onDismiss(message, card)}
                type="button"
              >
                {status.state === "dismissing" ? <Spinner /> : null}
                {status.state === "dismissing" ? "Dismissing…" : "Dismiss"}
              </button>
            </div>
            <p className="sr-only" ref={statusRef} role="status" tabIndex={-1}>
              {status.state === "pending"
                ? "Waiting for you to confirm or dismiss."
                : status.state === "confirming"
                  ? botCardInProgress(card)
                  : "Dismissing…"}
            </p>
          </div>
        </article>
      </div>
    );
  }

  const resolved =
    status.state === "confirmed" || status.state === "dismissed" || status.state === "failed";
  const text = newSession ? card.input.prompt : card.text;
  const textLabel = newSession
    ? botCardTextLabel("create_session", botName)
    : card.action === "answer_clarification"
      ? botCardTextLabel("answer_clarification", botName)
      : botCardTextLabel("request_changes", botName);

  let mark: Mark = "quiet";
  let line: ReactNode = null;
  switch (status.state) {
    case "confirmed":
      mark = "done";
      line = (
        <>
          <span className="font-medium text-foreground">{botCardDoneLine(card)}</span>{" "}
          {newSession ? (
            createdPath ? (
              <Link className={LINK} href={createdPath}>
                Open the new session
              </Link>
            ) : (
              <>
                Find it in{" "}
                <Link className={LINK} href={sessionsPath!}>
                  Sessions
                </Link>
                .
              </>
            )
          ) : (
            openSession
          )}
        </>
      );
      break;
    case "dismissed":
      line = (
        <>
          Dismissed: {botCardTitle(card)}
          {newSession ? "" : ` for #${card.session.number}`}. {nothingDone}
        </>
      );
      break;
    case "failed":
      mark = unconfirmed ? "unknown" : "failed";
      line = (
        <>
          <span className="font-medium text-foreground">
            {unconfirmed ? "Not confirmed." : "Didn’t go through."}
          </span>{" "}
          <span className="text-foreground">{botCardTitle(card)}</span>
          {newSession ? "" : ` for #${card.session.number}`}.{" "}
          {botCardFailureCopy(status.resultCode, card.kind)} {openSession}
        </>
      );
      break;
    case "expired":
      line = (
        <>
          <span className="text-foreground">{botCardTitle(card)}</span>
          {newSession ? "" : ` for #${card.session.number}`}: this request expired. {nothingDone}{" "}
          {doItYourself}
        </>
      );
      break;
    case "closed":
      line = (
        <>
          <span className="text-foreground">{botCardTitle(card)}</span>
          {newSession ? "" : ` for #${card.session.number}`}: {botName} is unavailable, so this
          request can’t be confirmed here. {nothingDone} {doItYourself}
        </>
      );
      break;
  }

  return (
    <div className="max-w-[34rem]" data-bot-card={status.state} ref={cardRef}>
      <div className="flex items-start gap-2 py-[3px] text-[13px] leading-5 text-muted motion-safe:animate-[wallie-popover-enter_160ms_cubic-bezier(.16,1,.3,1)_both]">
        <ResultMark mark={mark} />
        <div className="min-w-0 flex-1">
          <p
            className="outline-none [overflow-wrap:anywhere]"
            ref={statusRef}
            role="status"
            tabIndex={-1}
          >
            {line}
            {text !== null ? (
              <>
                <span aria-hidden="true"> · </span>
                <button
                  aria-controls={textOpen ? textId : undefined}
                  aria-expanded={textOpen}
                  className="cursor-pointer font-medium text-accent underline-offset-2 hover:underline"
                  onClick={() => setTextOpen((value) => !value)}
                  type="button"
                >
                  {textOpen
                    ? "Hide"
                    : status.state === "confirmed"
                      ? "What was sent"
                      : "Show the draft"}
                </button>
              </>
            ) : null}
          </p>
          {resolved && status.saving ? (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
              {status.saving === "recording" ? (
                <p className="text-muted">Saving the result…</p>
              ) : (
                <>
                  <p className="text-danger" role="alert">
                    Couldn’t save this result to the conversation. Nothing will be done again.
                  </p>
                  <button
                    aria-label={`Save the result of “${name}”`}
                    className="ui-button min-h-8 text-xs"
                    onClick={() => onRetryRecord(message)}
                    type="button"
                  >
                    Save result
                  </button>
                </>
              )}
            </div>
          ) : null}
          {text !== null && textOpen ? (
            <div id={textId}>
              {!newSession && card.action === "answer_clarification" && card.expected.question ? (
                <CardQuestion text={card.expected.question} />
              ) : null}
              <CardText label={textLabel} text={text} />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

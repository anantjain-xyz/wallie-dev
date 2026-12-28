"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { Spinner } from "@/components/shared/spinner";
import { Button } from "@/components/ui/button";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import type { BotCardResolution, BotSessionStart } from "@/lib/bots/message-payload";
import { workspaceSessionsPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

import { botCardDraft, checkBotCardDraft, type BotActionCard } from "./bot-card-actions";
import {
  BOT_CARD_BUTTON,
  botCardActionName,
  botCardDone,
  botCardDoneLine,
  botCardDraftProblemCopy,
  botCardEditedTextLabel,
  botCardEffect,
  botCardFailureCopy,
  botCardInProgress,
  botCardTextLabel,
  botCardTitle,
} from "./bot-card-copy";
import { useAutosize } from "./bot-composer";
import type { BotThreadMessage } from "./bot-thread-contracts";
import { botCardStatus, type BotCardLocalState, type BotCardStatus } from "./bot-thread-state";

type CardMessage = Extract<BotThreadMessage, { view: "card" }>;

/** A quiet text button: Dismiss, What was sent. Only its colours change on hover. */
export const BOT_QUIET_BUTTON =
  "inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-control px-3 text-[13px] font-medium text-muted transition-colors duration-150 hover:bg-control-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60 motion-reduce:transition-none";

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
      return `${name}: ${botCardDone(card, status.resultCode)}`;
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
 * a focusable region, so keyboard users can scroll it too. It is the same box
 * as the editable draft on a pending card. `edited` is a quiet note that the
 * member changed the bot's draft before it was sent.
 */
function CardText({
  edited = null,
  label,
  text,
}: {
  edited?: string | null;
  label: string;
  text: string;
}) {
  const labelId = useId();
  const length = Array.from(text).length;
  return (
    <div className="mt-2.5 min-w-0">
      <p className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 text-xs leading-5 text-muted">
        <span>
          <span className="font-medium text-foreground" id={labelId}>
            {label}
          </span>
          {edited ? (
            <span data-bot-card-edited="">
              <span aria-hidden="true"> · </span>
              {edited}
            </span>
          ) : null}
        </span>
        <span>
          {length.toLocaleString("en-US")} {length === 1 ? "character" : "characters"}, shown in
          full
        </span>
      </p>
      <div
        aria-labelledby={labelId}
        className="max-h-64 overflow-y-auto rounded-content border border-border bg-control-muted px-3 py-2 text-sm leading-[22px] whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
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

/** The heading over a text card's drafted text ("Feedback Wallie drafted"). */
function textKind(card: BotActionCard) {
  return card.kind === "new_session"
    ? "create_session"
    : card.action === "answer_clarification"
      ? "answer_clarification"
      : "request_changes";
}

function textLabel(card: BotActionCard, botName: string) {
  return botCardTextLabel(textKind(card), botName);
}

/** The draft box's edge, as in the read-only box, with the composer's focus ring. */
const DRAFT_BOX =
  "block max-h-64 w-full resize-none overflow-y-auto rounded-content border border-border-control bg-sheet px-3 py-2 text-sm leading-[22px] text-foreground outline-hidden transition-[border-color,box-shadow] duration-150 [field-sizing:content] [overflow-wrap:anywhere] hover:border-border-control focus-visible:border-accent focus-visible:shadow-[inset_0_0_0_1px_var(--color-accent)] disabled:cursor-not-allowed disabled:bg-canvas disabled:text-muted aria-invalid:border-danger motion-reduce:transition-none max-sm:text-base max-sm:leading-6";

/** The box's tallest size: `max-h-64`, past which the text scrolls inside it. */
const DRAFT_BOX_MAX_PX = 256;

/**
 * The drafted text of a pending card, as a box the member can simply type in:
 * no edit mode. It grows with its text up to the read-only box's height and
 * scrolls past it. The count follows what is typed; Reset brings back the
 * bot's draft and shows only once the text differs from it.
 */
function CardDraftField({
  disabled,
  draftText,
  label,
  limit,
  onChange,
  onConfirm,
  problem,
  value,
}: {
  disabled: boolean;
  draftText: string;
  label: string;
  limit: number;
  onChange: (value: string | null) => void;
  /** Cmd/Ctrl+Enter; null while Confirm is unavailable. */
  onConfirm: (() => void) | null;
  /** Why the text can't be sent, in plain words, or null. */
  problem: string | null;
  value: string;
}) {
  const fieldId = useId();
  const problemId = useId();
  const hintId = useId();
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const length = Array.from(value.trim()).length;
  const changed = value !== draftText;

  useAutosize(ref, value, DRAFT_BOX_MAX_PX);

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    onConfirm?.();
  }

  return (
    <div className="mt-2.5 min-w-0">
      <p className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2 text-xs leading-5 text-muted">
        <label className="font-medium text-foreground" htmlFor={fieldId}>
          {label}
        </label>
        <span className="flex items-baseline gap-2">
          {changed && !disabled ? (
            <button
              aria-label="Reset to the draft"
              // The 44px touch target overhangs the line instead of growing it.
              className="cursor-pointer rounded-content font-medium max-md:-my-3 pointer-coarse:-my-3 text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--focus-ring)"
              data-bot-card-reset=""
              onClick={() => {
                onChange(null);
                ref.current?.focus();
              }}
              type="button"
            >
              Reset
            </button>
          ) : null}
          {/* Short on a phone, so Reset appearing does not wrap the line. */}
          <span className={cn("tabular-nums", length > limit && "text-danger")}>
            <span className="max-sm:sr-only">
              {length.toLocaleString("en-US")} of {limit.toLocaleString("en-US")} characters
            </span>
            <span aria-hidden="true" className="sm:hidden">
              {length.toLocaleString("en-US")}/{limit.toLocaleString("en-US")}
            </span>
          </span>
        </span>
      </p>
      <textarea
        aria-describedby={problem ? `${problemId} ${hintId}` : hintId}
        aria-invalid={problem ? true : undefined}
        autoComplete="off"
        className={DRAFT_BOX}
        data-bot-card-draft=""
        disabled={disabled}
        id={fieldId}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        ref={ref}
        rows={1}
        spellCheck
        value={value}
      />
      <span className="sr-only" id={hintId}>
        Command or Control and Enter confirms.
      </span>
      {problem ? (
        <p className="mt-1 text-xs leading-5 text-danger" data-bot-card-problem="" id={problemId}>
          {problem}
        </p>
      ) : null}
    </div>
  );
}

const SESSION_LINE =
  "mt-1.5 flex min-w-0 items-center gap-2 rounded-control border border-border px-3 py-[5px] text-[13px] leading-5 text-foreground";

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
        "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full",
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

// Opens and closes the drafted text under a result line. The buttons stay written inside
// their sentences, where the touch height rule in globals.controls.invariants.test.tsx finds
// them: the 44px touch target overhangs the line instead of growing it.
const TEXT_TOGGLE =
  "cursor-pointer rounded-content font-medium text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--focus-ring) max-md:-my-3 pointer-coarse:-my-3";

/**
 * A session the bot started because the member asked: one result line with the
 * session's link, like a confirmed card's, and the prompt the bot drafted on
 * request. Nothing here waits for the member.
 */
export function BotSessionStartView({
  botName,
  start: { factory, prompt, session },
}: {
  botName: string;
  start: BotSessionStart;
}) {
  const textId = useId();
  const [open, setOpen] = useState(false);
  return (
    <div
      className="flex max-w-[34rem] items-start gap-2 py-[3px] text-[13px] leading-5 text-muted"
      data-bot-session-started=""
    >
      <ResultMark mark="done" />
      <div className="min-w-0 flex-1">
        <p className="[overflow-wrap:anywhere]">
          <span className="font-medium text-foreground">Started</span>{" "}
          <Link className={LINK} href={session.path}>
            #{session.number} {session.title}
          </Link>{" "}
          in {factory.name}
          <span aria-hidden="true"> · </span>
          <button
            aria-controls={open ? textId : undefined}
            aria-expanded={open}
            className={TEXT_TOGGLE}
            onClick={() => setOpen((value) => !value)}
            type="button"
          >
            {open ? "Hide" : "Show the prompt"}
          </button>
        </p>
        {open ? (
          <div id={textId}>
            <CardText label={botCardTextLabel("create_session", botName)} text={prompt} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export type BotCardViewProps = {
  botName: string;
  /** The bot is archived or unreachable: cards can no longer be resolved. */
  closed: boolean;
  /** The session this tab started from this card, when it is a new-session card. */
  createdPath: string | null;
  /**
   * The member's edit of the card's drafted text, kept by the thread so it
   * survives re-renders; undefined while the draft is untouched.
   */
  edit: string | undefined;
  /** This tab's state for the card, if it confirmed or dismissed it. */
  local: BotCardLocalState | undefined;
  message: CardMessage;
  now: number;
  /** `editedText`: the member's checked edit, only when it differs from the draft. */
  onConfirm: (message: CardMessage, card: BotActionCard, editedText?: string) => void;
  onDismiss: (message: CardMessage, card: BotActionCard) => void;
  /** Keeps the member's edit of the draft; null goes back to the draft. */
  onEdit: (messageId: string, value: string | null) => void;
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
  edit,
  local,
  message,
  now,
  onConfirm,
  onDismiss,
  onEdit,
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
    const draft = botCardDraft(card);
    const value = draft ? (edit ?? draft.text) : "";
    const check = draft ? checkBotCardDraft(card, value) : null;
    const problem =
      check && !check.ok
        ? botCardDraftProblemCopy(
            check.problem,
            // Only text cards carry a draft.
            card.action as "request_changes" | "answer_clarification" | "create_session",
            Array.from(value.trim()).length - check.limit,
          )
        : null;
    const canConfirm = !busy && problem === null;
    const confirm = () => {
      if (!canConfirm) return;
      if (check?.ok && check.edited) onConfirm(message, card, check.text);
      else onConfirm(message, card);
    };
    return (
      <div className="max-w-[34rem]" data-bot-card={status.state} ref={cardRef}>
        <article
          aria-describedby={effectId}
          aria-labelledby={titleId}
          className={cn("ui-sheet", BOT_WAITING_TARGET)}
          data-bot-waiting-target={rowKey}
          tabIndex={-1}
        >
          <p className="flex items-center gap-2 border-b border-border bg-control-muted px-4 py-1.5 font-mono type-annotation leading-4 tracking-[0.06em] text-muted uppercase">
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-accent" />
            Needs your OK
          </p>
          <div className="p-4">
            <h3
              className="text-[15px] leading-[22px] font-semibold tracking-[-0.01em] text-foreground [overflow-wrap:anywhere]"
              id={titleId}
            >
              {botCardTitle(card)}
            </h3>
            <CardTarget botName={botName} card={card} />
            {draft ? (
              <>
                {!newSession && card.action === "answer_clarification" && card.expected.question ? (
                  <CardQuestion text={card.expected.question} />
                ) : null}
                <CardDraftField
                  disabled={busy}
                  draftText={draft.text}
                  label={textLabel(card, botName)}
                  limit={draft.limit}
                  onChange={(next) => onEdit(message.id, next)}
                  onConfirm={canConfirm ? confirm : null}
                  problem={problem}
                  value={value}
                />
              </>
            ) : null}
            <p className="mt-2.5 text-[13px] leading-5 text-muted" id={effectId}>
              {botCardEffect(card)}{" "}
              {carriesText
                ? "Nothing is sent until you confirm."
                : "Nothing changes until you confirm."}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                aria-label={name}
                className={cn(
                  "inline-flex min-h-9 items-center gap-2",
                  primary ? "ui-button-primary" : "ui-button",
                )}
                data-bot-card-confirm=""
                disabled={!canConfirm}
                onClick={confirm}
                type="button"
              >
                {status.state === "confirming" ? <Spinner /> : null}
                {status.state === "confirming"
                  ? botCardInProgress(card)
                  : BOT_CARD_BUTTON[card.action]}
              </Button>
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
  // What really went out: the member's edit when they changed the draft.
  const sentText = resolved ? status.sentText : null;
  const text = sentText ?? (newSession ? card.input.prompt : card.text);

  let mark: Mark = "quiet";
  let line: ReactNode = null;
  switch (status.state) {
    case "confirmed":
      mark = "done";
      line = (
        <>
          <span className="font-medium text-foreground">
            {botCardDoneLine(card, status.resultCode)}
          </span>{" "}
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
                  className={TEXT_TOGGLE}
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
                  <Button
                    aria-label={`Save the result of “${name}”`}
                    className="ui-button min-h-8 text-xs"
                    onClick={() => onRetryRecord(message)}
                    type="button"
                  >
                    Save result
                  </Button>
                </>
              )}
            </div>
          ) : null}
          {text !== null && textOpen ? (
            <div id={textId}>
              {!newSession && card.action === "answer_clarification" && card.expected.question ? (
                <CardQuestion text={card.expected.question} />
              ) : null}
              <CardText
                edited={sentText === null ? null : `Edited from ${botName}’s draft`}
                label={
                  sentText === null
                    ? textLabel(card, botName)
                    : botCardEditedTextLabel(textKind(card))
                }
                text={text}
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

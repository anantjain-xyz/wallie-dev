"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { Spinner } from "@/components/shared/spinner";
import { TimeDisplay } from "@/components/shared/time-display";
import { WallieMark } from "@/components/shared/wallie-mark";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import { allowsMotion } from "@/components/ui/motion";
import { insertDictatedText } from "@/features/dictation/text-insertion";
import type { WallieRealtimeConnectionState } from "@/features/wallie/activity-summary";
import { BOT_OPENROUTER_SECRET_NAME } from "@/lib/bots/contracts";
import {
  workspaceIntegrationsPath,
  workspaceSessionsPath,
  workspaceUsageAndRetentionPath,
} from "@/lib/routes";
import { cn } from "@/lib/utils";

import type { BotActionCard } from "./bot-card-actions";
import {
  BOT_CARD_BUTTON,
  botCardTextLabel,
  botCardActionName,
  botCardDone,
  botCardEffect,
  botCardFailureCopy,
  botCardInProgress,
} from "./bot-card-copy";
import {
  botNoticeKindForError,
  type BotCardResolution,
  type BotNoticeKind,
  type BotSessionEventNotice,
} from "@/lib/bots/message-payload";
import { BotComposer } from "./bot-composer";
import { BotMemoryNoticeView, botMemoryAnnouncement, botSavedNoteState } from "./bot-memory-notice";
import {
  BOT_ROW_GRID,
  BotActivity,
  BotDayLine,
  BotMemberRow,
  BotMessageGroup,
} from "./bot-message-group";
import { BotSpendNotice, botSpendNoticeTitle } from "./bot-spend-notice";
import {
  botRetryErrorCopy,
  botRetryErrorIsTransient,
  botStopErrorCopy,
} from "./bot-settings-contracts";
import {
  BOT_MESSAGE_MAX_CHARACTERS,
  type BotThreadMessage,
  type BotTurnView,
} from "./bot-thread-contracts";
import { BotThreadEmpty } from "./bot-thread-empty";
import { botNewBelowCount, buildBotThreadLayout } from "./bot-thread-layout";
import {
  botActiveTurnId,
  botCardStatus,
  botForgottenNoteIds,
  botMessageLength,
  botRetryableTurnId,
  botStopPending,
  botStoppableTurnId,
  botWorkingState,
  buildBotThreadRows,
  sendableBotMessage,
  type BotCardLocalState,
  type BotCardStatus,
  type BotNoteLocal,
  type BotThreadRow,
  type BotThreadState,
  type BotTurnOutcomeKind,
  type BotTurnRetryLocal,
  type PendingBotMessage,
} from "./bot-thread-state";
import { botDayOf } from "./bot-thread-time";

/**
 * Starter prompts for a new thread. Wallie reads sessions and can propose
 * session actions and drafted text as cards the member confirms; keep the
 * prompts honest.
 */
export const BOT_STARTER_PROMPTS = [
  "Which of my sessions are waiting on me?",
  "Summarize what my sessions did today.",
  "Why did my most recent session fail?",
  "What can you help me with?",
] as const;

const PINNED_THRESHOLD_PX = 64;
const COUNTER_FROM = BOT_MESSAGE_MAX_CHARACTERS - 1_000;

export type BotOlderStatus = "idle" | "loading" | "error";

type CardMessage = Extract<BotThreadMessage, { view: "card" }>;

export type BotChatViewProps = {
  canManageWorkspace: boolean;
  className?: string;
  connection?: WallieRealtimeConnectionState;
  /** Asked once on mount whether to focus the composer (a bot just created from New bot). */
  takeComposerFocus?: () => boolean;
  /** Shown before Settings in the header: the bot switcher. */
  headerActions?: ReactNode;
  initialDraft?: string;
  initialNow: string;
  olderStatus: BotOlderStatus;
  onDismissPending: (requestId: string) => void;
  /** Forget on a saved-note notice (`delete_bot_note`); no control without it. */
  onForgetNote?: (noteId: string) => void;
  /** Runs a card's action through the member's own route, then records the outcome. */
  onConfirmCard: (message: CardMessage, card: BotActionCard) => void;
  onDismissCard: (message: CardMessage, card: BotActionCard) => void;
  /** Records an outcome again after recording failed; never repeats the action. */
  onRetryCardRecord: (message: CardMessage) => void;
  onLoadOlder: () => void;
  /** Opens the bot's settings (instructions and usage); no button without it. */
  onOpenSettings?: () => void;
  /**
   * Try again on the newest failed turn (`retry_bot_turn`). Without it the
   * thread offers no Try again.
   */
  onRetryTurn?: (turnId: string) => void;
  /** Sends text; a retry passes the failed message's request id so it stays idempotent. */
  onSend: (text: string, requestId?: string) => void;
  /**
   * Stop on the reply in progress (`stop_bot_turn` on `botStoppableTurnId`).
   * Without it the composer offers no Stop.
   */
  onStop?: () => void;
  /**
   * Unarchive from the archived note under the thread. Resolves to an error
   * to show beside the button, or null once the bot is active again. Without
   * it the note points to Settings.
   */
  onUnarchive?: () => Promise<string | null>;
  /**
   * The newest loaded message is on screen in a visible tab: on load, when
   * messages arrive while the reader is at the bottom, when they scroll back
   * down, and when they return to the tab.
   */
  onSeen?: () => void;
  state: BotThreadState;
  /** Opens every activity row on first render; fixtures use it to show the expanded state. */
  toolStepsOpen?: boolean;
  workspaceSlug: string;
};

function connectionNotice(connection: WallieRealtimeConnectionState | undefined) {
  switch (connection) {
    case "offline":
      return "You’re offline. New messages will show up when you reconnect.";
    case "reconnecting":
    case "failed":
      return "Reconnecting to live updates…";
    case "degraded":
      return "Live updates are unavailable. Checking for new messages every 10 seconds.";
    default:
      return null;
  }
}

function plainTextOf(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return (template.content.textContent ?? "").replace(/\s+/gu, " ").trim();
}

function announcementFor(message: BotThreadMessage, botName: string) {
  if (message.view === "bot") {
    const text = plainTextOf(message.html);
    const who = message.brief
      ? `${botName}, brief on session #${message.brief.session.number}`
      : botName;
    return `${who}: ${Array.from(text).length > 240 ? `${Array.from(text).slice(0, 239).join("")}…` : text}`;
  }
  if (message.view === "session_event") return `${botName}: ${message.event.sentence}`;
  if (message.view === "memory") return botMemoryAnnouncement(message.memory, botName);
  if (message.view === "notice") {
    switch (message.notice.kind) {
      case "openrouter_key_required":
        return `${botName} needs a working OpenRouter API key before it can reply.`;
      case "openrouter_payment_required":
        return `${botName} can’t reply until the workspace’s OpenRouter account has credit.`;
      case "bot_spend_limit":
        return botSpendNoticeTitle(botName, message.notice.errorCode);
      default:
        return `${botName}: ${message.text || "Notice"}`;
    }
  }
  return null;
}

function ArrowDownIcon() {
  return (
    <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 16 16">
      <path
        d="M8 3.5v9m0 0L4.5 9M8 12.5 11.5 9"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function BotChatView({
  canManageWorkspace,
  className,
  connection,
  headerActions,
  initialDraft = "",
  initialNow,
  olderStatus,
  onConfirmCard,
  onDismissCard,
  onDismissPending,
  onForgetNote,
  onLoadOlder,
  onOpenSettings,
  onRetryCardRecord,
  onRetryTurn,
  onSeen,
  onSend,
  onStop,
  onUnarchive,
  state,
  takeComposerFocus,
  toolStepsOpen = false,
  workspaceSlug,
}: BotChatViewProps) {
  const botName = state.bot.name;
  const [draft, setDraft] = useState(initialDraft);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [dictationBusy, setDictationBusy] = useState(false);
  const [unarchive, setUnarchive] = useState<{ pending: boolean; error: string | null }>({
    pending: false,
    error: null,
  });
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pinnedRef = useRef(true);
  const scrollToEndRef = useRef(true);
  const olderAnchorRef = useRef<{ height: number; top: number; first: number } | null>(null);
  const announcedThroughRef = useRef<number | null>(null);
  const { announce } = useOptionalLiveRegion();
  const titleId = useId();
  const hintId = useId();
  const counterId = useId();
  const errorId = useId();

  const rows = buildBotThreadRows(state);
  const retryableTurnId = onRetryTurn ? botRetryableTurnId(state) : null;
  const retriedTurnIds = new Set(
    Object.values(state.turns).flatMap(({ retryOfTurnId }) =>
      retryOfTurnId ? [retryOfTurnId] : [],
    ),
  );
  const forgottenNoteIds = botForgottenNoteIds(state.messages);
  // Deleting a note works on an archived bot too, not once it is unreachable.
  const notesClosed = state.unavailable;
  const archived = state.bot.status === "archived";
  const composerDisabled = archived || state.unavailable;
  const working = botWorkingState(state);
  const empty = !state.messages.length && !state.pending.length && !state.hasOlder && !working;
  const length = botMessageLength(draft);
  const overLimit = length > BOT_MESSAGE_MAX_CHARACTERS;
  const integrationsHref = workspaceIntegrationsPath(workspaceSlug, "workspace-secrets");
  const spendSettingsHref = workspaceUsageAndRetentionPath(workspaceSlug, "bot-spending");
  const notice = connectionNotice(connection);
  const firstSequence = state.messages[0]?.sequence ?? null;
  const newestSequence = state.messages.at(-1)?.sequence ?? 0;

  // Stop: offered on the reply in progress, kept (disabled) while its request is out.
  const stoppableTurnId = onStop && !composerDisabled ? botStoppableTurnId(state) : null;
  const stopPending = botStopPending(state);
  const stopFailure = stoppableTurnId ? state.stops[stoppableTurnId] : undefined;
  const stopError =
    stopFailure?.phase === "failed" ? botStopErrorCopy(stopFailure.error, botName) : null;

  // The working row: the turn the thread shows as working, with what it is doing.
  const liveTurnId = working ? botActiveTurnId(state) : null;
  const liveTurn = liveTurnId ? state.turns[liveTurnId] : undefined;
  const liveLabel = working === "briefing" ? "Writing a brief" : "Thinking it through";

  // Cards expire on their own clock; start from the server's time so the first render matches.
  // Times and days show in UTC until hydrated, then in the reader's own zone.
  const [now, setNow] = useState(() => Date.parse(initialNow));
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
      setHydrated(true);
    };
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 30_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, []);

  const items = buildBotThreadLayout({
    rows,
    liveTurnId,
    liveAt: liveTurn?.queuedAt ?? null,
    dayOf: (iso) => botDayOf(iso, hydrated),
  });

  // Jump to latest: shown while the reader is scrolled up, counting what arrived below.
  const [pinned, setPinned] = useState(true);
  const [seenThrough, setSeenThrough] = useState(newestSequence);
  if (pinned && seenThrough !== newestSequence) setSeenThrough(newestSequence);
  const newBelow = pinned ? 0 : botNewBelowCount(state.messages, seenThrough);

  const takeComposerFocusRef = useRef(takeComposerFocus);
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || textarea.disabled) return;
    // A bot just created always takes focus; otherwise only where typing needs no tap.
    const fine =
      typeof window.matchMedia === "function" && window.matchMedia("(pointer: fine)").matches;
    if (takeComposerFocusRef.current?.() || fine) textarea.focus({ preventScroll: true });
  }, []);

  const scrollToEnd = useCallback((element: HTMLElement) => {
    element.scrollTop = element.scrollHeight;
    pinnedRef.current = true;
    setPinned(true);
  }, []);

  // Keep the reader's place when older history lands above it; otherwise follow
  // new messages only while the reader is at the bottom (or just sent one).
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const anchor = olderAnchorRef.current;
    if (anchor && firstSequence !== null && firstSequence < anchor.first) {
      element.scrollTop = anchor.top + (element.scrollHeight - anchor.height);
      olderAnchorRef.current = null;
      return;
    }
    // A new thread's introduction reads from its top.
    if (empty) return;
    if (scrollToEndRef.current || pinnedRef.current) {
      scrollToEndRef.current = false;
      scrollToEnd(element);
    }
  }, [empty, firstSequence, rows.length, scrollToEnd, state.messages, state.pending, working]);

  // Stay at the latest message when the layout changes under the reader: the
  // composer growing, fonts, an activity line opening, a narrower window.
  useEffect(() => {
    const element = scrollRef.current;
    const content = contentRef.current;
    if (!element || !content || typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current && !empty) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    observer.observe(content);
    return () => observer.disconnect();
  }, [empty]);

  useEffect(() => {
    if (olderStatus === "error") olderAnchorRef.current = null;
  }, [olderStatus]);

  // Report the thread as seen only while its newest message can be on screen.
  const onSeenRef = useRef(onSeen);
  useLayoutEffect(() => {
    onSeenRef.current = onSeen;
  });
  const reportSeen = useCallback(() => {
    if (document.visibilityState !== "visible" || !pinnedRef.current) return;
    onSeenRef.current?.();
  }, []);
  useEffect(() => {
    reportSeen();
  }, [reportSeen, state.messages]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") reportSeen();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", reportSeen);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", reportSeen);
    };
  }, [reportSeen]);

  // Announce messages from the bot that arrive after the page opened.
  useEffect(() => {
    const newest = state.messages.at(-1)?.sequence ?? 0;
    const through = announcedThroughRef.current;
    announcedThroughRef.current = Math.max(through ?? 0, newest);
    if (through === null) return;
    for (const message of state.messages) {
      if (message.sequence <= through) continue;
      const text = announcementFor(message, botName);
      if (text) announce(text);
    }
  }, [announce, botName, state.messages]);

  function updateDraft(value: string) {
    setDraft(value);
    if (draftError) setDraftError(null);
  }

  function focusComposer(caret?: number) {
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      target.focus();
      const position = caret ?? target.value.length;
      target.setSelectionRange(position, position);
    });
  }

  function send(text: string) {
    scrollToEndRef.current = true;
    onSend(text);
  }

  function submit() {
    if (composerDisabled || dictationBusy) return;
    if (overLimit) {
      setDraftError(
        `Shorten your message by ${(length - BOT_MESSAGE_MAX_CHARACTERS).toLocaleString("en-US")} characters to send it.`,
      );
      return;
    }
    const text = sendableBotMessage(draft);
    if (!text) return;
    send(text);
    setDraft("");
    setDraftError(null);
    focusComposer(0);
  }

  function handleDictation(transcript: string) {
    const textarea = textareaRef.current;
    const focused = Boolean(textarea && document.activeElement === textarea);
    const insertion = insertDictatedText({
      currentValue: textarea?.value ?? draft,
      transcript,
      selectionStart: focused && textarea ? textarea.selectionStart : null,
      selectionEnd: focused && textarea ? textarea.selectionEnd : null,
    });
    updateDraft(insertion.nextValue);
    focusComposer(insertion.nextCaret);
  }

  function editPending(pending: PendingBotMessage) {
    // A disabled composer offers "Dismiss": there is nowhere to edit the text.
    if (!composerDisabled) {
      // Keep both texts when a draft is already being written.
      updateDraft(draft.trim() ? `${draft.replace(/\s+$/u, "")}\n\n${pending.text}` : pending.text);
      focusComposer();
    }
    onDismissPending(pending.requestId);
  }

  function retryPending(pending: PendingBotMessage) {
    scrollToEndRef.current = true;
    onSend(pending.text, pending.requestId);
  }

  function loadOlder() {
    const element = scrollRef.current;
    if (element && firstSequence !== null) {
      olderAnchorRef.current = {
        first: firstSequence,
        height: element.scrollHeight,
        top: element.scrollTop,
      };
    }
    onLoadOlder();
  }

  function jumpToLatest() {
    const element = scrollRef.current;
    if (!element) return;
    const smooth = typeof window.matchMedia === "function" && allowsMotion();
    element.scrollTo({ top: element.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    // The button goes once the reader is at the bottom; keep focus somewhere useful.
    const textarea = textareaRef.current;
    if (textarea && !textarea.disabled) textarea.focus({ preventScroll: true });
    else element.focus({ preventScroll: true });
  }

  async function unarchiveBot() {
    if (!onUnarchive || unarchive.pending) return;
    setUnarchive({ pending: true, error: null });
    const error = await onUnarchive();
    setUnarchive({ pending: false, error });
  }

  const describedBy = [
    draftError ? errorId : null,
    composerDisabled ? null : hintId,
    length >= COUNTER_FROM ? counterId : null,
  ]
    .filter(Boolean)
    .join(" ");

  const rowProps: Omit<RowProps, "row"> = {
    botName,
    canManageWorkspace,
    cardsClosed: composerDisabled,
    cardStates: state.cards,
    createdSessions: state.createdSessions,
    disabled: composerDisabled,
    forgottenNoteIds,
    initialNow,
    integrationsHref,
    spendSettingsHref,
    noteStates: state.notes,
    now,
    onConfirmCard,
    onDismissCard,
    onForgetNote: notesClosed ? undefined : onForgetNote,
    onRetryCardRecord,
    onRetryTurn,
    retries: state.retries,
    retriedTurnIds,
    retryableTurnId,
    toolStepsOpen,
  };
  const renderRow = (row: BotThreadRow) => <BotThreadRowView {...rowProps} row={row} />;

  return (
    <section aria-labelledby={titleId} className={cn("flex min-h-0 flex-col", className)}>
      <header className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-2 border-b border-border pt-4 pb-3 sm:pt-8">
        <WallieMark className="mt-1 size-7 shrink-0 text-foreground" />
        {/* On a phone the actions wrap under the title rather than squeezing it. */}
        <div className="min-w-0 flex-1 basis-56">
          <h1 className="type-page-title break-words" id={titleId}>
            {botName}
          </h1>
          <p className="type-body text-muted max-sm:text-[0.8125rem] max-sm:leading-5">
            Your own assistant in this workspace. Only you can see this conversation.
          </p>
        </div>
        {headerActions || onOpenSettings ? (
          <div className="mt-1 flex shrink-0 items-center gap-2 max-sm:ms-10">
            {headerActions}
            {onOpenSettings ? (
              <button
                aria-haspopup="dialog"
                aria-label={`${botName} settings: name, instructions and usage`}
                className="ui-button min-h-9 shrink-0 text-sm"
                data-bot-settings-trigger=""
                onClick={onOpenSettings}
                type="button"
              >
                Settings
              </button>
            ) : null}
          </div>
        ) : null}
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col">
        {/* A tab stop: the keyboard scrolls the conversation from here, and
            while focus is in it each of the member's messages shows its time. */}
        <div
          aria-label={`${botName} conversation`}
          className="group/thread flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pt-6 pb-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
          data-bot-thread-scroller=""
          onScroll={(event) => {
            const element = event.currentTarget;
            const atEnd =
              element.scrollHeight - element.scrollTop - element.clientHeight < PINNED_THRESHOLD_PX;
            pinnedRef.current = atEnd;
            if (atEnd !== pinned) setPinned(atEnd);
            if (atEnd) reportSeen();
          }}
          ref={scrollRef}
          role="region"
          tabIndex={0}
        >
          {/* Short threads sit just above the composer, like the end of a long one. */}
          <div className={cn("mt-auto", empty && "mb-auto")} ref={contentRef}>
            {state.hasOlder ? (
              <div className="mb-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  className="ui-button min-h-9 text-xs"
                  disabled={olderStatus === "loading"}
                  onClick={loadOlder}
                  type="button"
                >
                  {olderStatus === "loading"
                    ? "Loading earlier messages…"
                    : "Load earlier messages"}
                </button>
                {olderStatus === "error" ? (
                  <p className="text-xs text-danger" role="alert">
                    Couldn’t load earlier messages.
                  </p>
                ) : null}
              </div>
            ) : null}

            {empty ? (
              <BotThreadEmpty
                bot={state.bot}
                disabled={composerDisabled}
                onAsk={(prompt) => send(prompt)}
                prompts={BOT_STARTER_PROMPTS}
              />
            ) : (
              <ol aria-label={`Conversation with ${botName}`} aria-live="off" role="log">
                {items.map((item, index) => (
                  <li
                    className={cn(
                      "min-w-0",
                      index === 0
                        ? null
                        : item.kind === "day"
                          ? "mt-7"
                          : item.kind === "event"
                            ? "mt-2.5"
                            : "mt-[18px]",
                    )}
                    key={item.key}
                  >
                    {item.kind === "day" ? (
                      <BotDayLine at={item.at} hydrated={hydrated} now={now} />
                    ) : item.kind === "member" ? (
                      <BotMemberRow
                        disabled={composerDisabled}
                        hydrated={hydrated}
                        onEdit={editPending}
                        onRetry={retryPending}
                        row={item.row}
                      />
                    ) : item.kind === "bot" ? (
                      <BotMessageGroup
                        bot={state.bot}
                        hydrated={hydrated}
                        item={item}
                        liveLabel={liveLabel}
                        renderRow={renderRow}
                        stopping={stopPending}
                        toolStepsOpen={toolStepsOpen}
                      />
                    ) : (
                      <div className={BOT_ROW_GRID}>
                        <span aria-hidden="true" />
                        <div className="min-w-0">{renderRow(item.row)}</div>
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
        {pinned || empty ? null : (
          <button
            aria-label={newBelow ? `${newBelow} new, jump to latest` : "Jump to latest"}
            className="ui-button absolute end-0 bottom-3 z-10 size-8 p-0 shadow-[var(--shadow-elevated)] motion-safe:animate-[wallie-popover-enter_160ms_cubic-bezier(.16,1,.3,1)_both] max-sm:end-1"
            data-bot-jump=""
            onClick={jumpToLatest}
            type="button"
          >
            <ArrowDownIcon />
            {newBelow ? (
              <span
                aria-hidden="true"
                className="absolute -top-2 -end-2 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent type-annotation px-[5px] leading-none font-semibold text-sheet tabular-nums"
              >
                {newBelow}
              </span>
            ) : null}
          </button>
        )}
      </div>

      <div className="shrink-0 pb-3 sm:pb-6">
        {notice ? (
          <p className="mb-2 text-xs text-muted" role="status">
            {notice}
          </p>
        ) : null}
        {state.unavailable ? (
          <p className="mb-2 text-sm text-danger" role="alert">
            This conversation isn’t available anymore. Reload the page to check your access.
          </p>
        ) : null}
        {archived && !state.unavailable ? (
          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border py-2.5 text-[13px] text-muted"
            data-bot-archived-note=""
            role="status"
          >
            <p className="min-w-0 flex-1">
              {onUnarchive
                ? `${botName} is archived. You can read this conversation; unarchive it to talk again.`
                : `${botName} is archived. You can read this conversation, but not send new messages. Unarchive it in Settings to talk again.`}
            </p>
            {onUnarchive ? (
              <button
                className="ui-button inline-flex min-h-9 items-center gap-2"
                disabled={unarchive.pending}
                onClick={() => void unarchiveBot()}
                type="button"
              >
                {unarchive.pending ? <Spinner /> : null}
                {unarchive.pending ? "Unarchiving…" : "Unarchive"}
              </button>
            ) : null}
            {unarchive.error ? (
              <p className="w-full text-xs text-danger" role="alert">
                {unarchive.error}
              </p>
            ) : null}
          </div>
        ) : (
          <BotComposer
            botName={botName}
            counterId={counterId}
            describedBy={describedBy}
            dictationBusy={dictationBusy}
            disabled={composerDisabled}
            draft={draft}
            error={draftError}
            errorId={errorId}
            hintId={hintId}
            length={length}
            onDictationBusyChange={setDictationBusy}
            onDictationTranscript={handleDictation}
            onDraftChange={updateDraft}
            onSubmit={submit}
            sendable={Boolean(sendableBotMessage(draft))}
            stop={{
              offered: Boolean(stoppableTurnId),
              pending: stopPending && Boolean(onStop),
              error: stopError,
              onStop: () => onStop?.(),
            }}
            textareaRef={textareaRef}
          />
        )}
      </div>
    </section>
  );
}

type RowProps = {
  botName: string;
  canManageWorkspace: boolean;
  /** The bot is archived or unreachable: cards can no longer be resolved. */
  cardsClosed: boolean;
  cardStates: Record<string, BotCardLocalState>;
  /** Sessions this tab started from new-session cards, by card message id. */
  createdSessions: Record<string, string>;
  disabled: boolean;
  /** Notes a loaded notice says were forgotten. */
  forgottenNoteIds: ReadonlySet<string>;
  initialNow: string;
  integrationsHref: string;
  /** Workspace → Usage & retention → Bot spending, for the spend limit notice. */
  spendSettingsHref: string;
  /** Forget requests this tab made, by note id. */
  noteStates: Record<string, BotNoteLocal>;
  now: number;
  onConfirmCard: BotChatViewProps["onConfirmCard"];
  onDismissCard: BotChatViewProps["onDismissCard"];
  onForgetNote: BotChatViewProps["onForgetNote"];
  onRetryCardRecord: BotChatViewProps["onRetryCardRecord"];
  onRetryTurn: BotChatViewProps["onRetryTurn"];
  /** Try again requests this tab made, by failed turn id. */
  retries: Record<string, BotTurnRetryLocal>;
  /** Failed turns that a later turn retries. */
  retriedTurnIds: ReadonlySet<string>;
  /** The one failed turn that offers Try again now, if any. */
  retryableTurnId: string | null;
  row: BotThreadRow;
  toolStepsOpen: boolean;
};

function BotThreadRowView(props: RowProps) {
  const { row } = props;
  switch (row.type) {
    case "message":
      return <BotMessageView {...props} message={row.message} />;
    case "tools":
      return <BotActivity defaultOpen={props.toolStepsOpen} steps={row.steps} />;
    case "card":
      return <BotCardView {...props} message={row.message} resolution={row.resolution} />;
    case "turn-outcome":
      return <BotTurnOutcome {...props} outcome={row.outcome} turn={row.turn} />;
    // The member's messages, sent or not, are `BotMemberRow`s.
    case "pending":
      return null;
  }
}

function MessageMeta({
  author,
  createdAt,
  initialNow,
}: {
  author: string;
  createdAt: string;
  initialNow: string;
}) {
  return (
    <p className="mb-1 flex flex-wrap items-baseline gap-x-2 text-xs text-muted">
      <span className="font-medium text-foreground">{author}</span>
      <TimeDisplay absoluteStyle="short" initialNow={initialNow} value={createdAt} />
    </p>
  );
}

function BotMessageView({ message, ...props }: RowProps & { message: BotThreadMessage }) {
  const { botName, canManageWorkspace, initialNow, integrationsHref, spendSettingsHref } = props;
  switch (message.view) {
    // `BotMemberRow` draws the member's messages and `BotMessageGroup` the bot's
    // answers, under its avatar.
    case "user":
    case "bot":
      return null;
    case "notice":
      return message.notice.kind === "generic" ? (
        <div className="rounded-content border border-border bg-canvas px-3 py-2 text-sm text-muted">
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {message.text || `${botName} posted a notice this page can’t show yet.`}
          </p>
        </div>
      ) : (
        <BotProblemNotice
          botName={botName}
          canManageWorkspace={canManageWorkspace}
          detail={message.text}
          errorCode={message.notice.errorCode}
          initialNow={initialNow}
          integrationsHref={integrationsHref}
          kind={message.notice.kind}
          retryAt={message.notice.retryAt}
          secretName={message.notice.secretName}
          spendSettingsHref={spendSettingsHref}
        >
          {message.turnId ? <BotTurnRetry {...props} turnId={message.turnId} /> : null}
        </BotProblemNotice>
      );
    case "session_event":
      return (
        <BotSessionEventView
          event={message.event}
          createdAt={message.createdAt}
          initialNow={initialNow}
        />
      );
    case "memory":
      return (
        <BotMemoryNoticeView
          botName={botName}
          createdAt={message.createdAt}
          initialNow={initialNow}
          memory={message.memory}
          onForget={props.onForgetNote}
          saved={botSavedNoteState(
            message.memory.noteId,
            props.forgottenNoteIds,
            props.noteStates[message.memory.noteId],
          )}
        />
      );
    // Cards are rows of their own; a resolution only settles its card.
    case "card":
    case "card_resolution":
      return null;
    case "tool_step":
      return <BotActivity defaultOpen={false} steps={[message]} />;
  }
}

function sessionEventLabel(event: BotSessionEventNotice) {
  switch (event.event) {
    case "review_ready":
      return "Ready for review";
    case "clarification_asked":
      return "Question waiting";
    case "run_failed":
      return event.reason === "budget_exhausted" ? "Budget exhausted" : "Run failed";
    case "session_done":
      return "Done";
  }
}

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

const SESSION_EVENT_DOT: Record<BotSessionEventNotice["event"], string> = {
  review_ready: "bg-accent",
  clarification_asked: "bg-accent",
  run_failed: "bg-danger",
  session_done: "bg-success",
};

/**
 * Wallie telling the owner that a session they can act on changed. Only the
 * sentence and a link to the session: acting on it happens on the session page.
 */
function BotSessionEventView({
  createdAt,
  event,
  initialNow,
}: {
  createdAt: string;
  event: BotSessionEventNotice;
  initialNow: string;
}) {
  return (
    <div
      className="rounded-content border border-border bg-canvas px-3 py-2.5 text-sm"
      data-bot-session-event={event.event}
    >
      <p className="mb-1 flex flex-wrap items-center gap-x-2 text-xs text-muted">
        <span
          aria-hidden="true"
          className={cn("size-2 shrink-0 rounded-full", SESSION_EVENT_DOT[event.event])}
        />
        <span className="font-medium text-foreground">{sessionEventLabel(event)}</span>
        <TimeDisplay absoluteStyle="short" initialNow={initialNow} value={createdAt} />
      </p>
      <p className="text-foreground [overflow-wrap:anywhere]">{event.sentence}</p>
      <p className="mt-1">
        <Link
          aria-label={`${sessionEventLink(event)}: ${event.session.title}`}
          className="text-accent underline underline-offset-2"
          href={event.session.path}
        >
          {sessionEventLink(event)}
        </Link>
      </p>
    </div>
  );
}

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
 * a focusable region, so keyboard users can scroll it too.
 */
function CardText({ label, text }: { label: string; text: string }) {
  const labelId = useId();
  const length = Array.from(text).length;
  return (
    <div className="mt-2 min-w-0">
      <p className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs text-muted">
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
        className="mt-1 max-h-64 overflow-y-auto rounded-control border border-border bg-canvas px-2.5 py-2 text-foreground whitespace-pre-wrap [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        data-bot-card-text=""
        role="region"
        tabIndex={0}
      >
        {text}
      </div>
    </div>
  );
}

/** The question and drafted text a text card carries, or nothing for other cards. */
function CardTexts({ botName, card }: { botName: string; card: BotActionCard }) {
  if (card.kind === "new_session") {
    return (
      <>
        <p className="mt-2 text-xs text-muted">
          {card.input.title === null ? (
            "No title: Wallie names the session from the prompt."
          ) : (
            <>
              <span className="font-medium text-foreground">
                {botCardTextLabel("session_title", botName)}:
              </span>{" "}
              <span className="whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
                {card.input.title}
              </span>
            </>
          )}
        </p>
        <CardText label={botCardTextLabel("create_session", botName)} text={card.input.prompt} />
      </>
    );
  }
  if (card.text === null) return null;
  if (card.action === "answer_clarification") {
    return (
      <>
        {card.expected.question ? (
          <CardText label="Question" text={card.expected.question} />
        ) : null}
        <CardText label={botCardTextLabel("answer_clarification", botName)} text={card.text} />
      </>
    );
  }
  if (card.action === "request_changes") {
    return <CardText label={botCardTextLabel("request_changes", botName)} text={card.text} />;
  }
  return null;
}

/**
 * A session action the bot proposed. Nothing happens until the member presses
 * the confirm button, which calls the member's own route; Dismiss only records
 * the dismissal. A resolved card keeps focus on its status line so a keyboard
 * user does not lose their place when the buttons go.
 */
function BotCardView({
  botName,
  cardsClosed,
  cardStates,
  createdSessions,
  initialNow,
  message,
  now,
  onConfirmCard,
  onDismissCard,
  onRetryCardRecord,
  resolution,
}: RowProps & { message: CardMessage; resolution: BotCardResolution | null }) {
  const { announce } = useOptionalLiveRegion();
  const statusRef = useRef<HTMLParagraphElement | null>(null);
  const cardRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const card =
    message.card.kind === "session_action" || message.card.kind === "new_session"
      ? message.card
      : null;
  const status: BotCardStatus | null = card
    ? botCardStatus({ card, closed: cardsClosed, local: cardStates[message.id], now, resolution })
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
      statusRef.current?.focus();
    }
  }, [announce, busy, settledText]);

  if (!card || !status) {
    return (
      <div className="rounded-content border border-border bg-canvas px-3 py-2 text-sm">
        <MessageMeta author={botName} createdAt={message.createdAt} initialNow={initialNow} />
        {message.card.sentence ? (
          <p className="whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
            {message.card.sentence}
          </p>
        ) : null}
        <p className="mt-1 text-muted">This page can’t act on this request. Nothing was changed.</p>
      </div>
    );
  }

  const name = botCardActionName(card);
  const newSession = card.kind === "new_session";
  const sessionsPath = newSession ? workspaceSessionsPath(card.workspace.slug) : null;
  const createdPath = newSession ? (createdSessions[message.id] ?? null) : null;
  const target = newSession ? (
    <>Factory {card.factory.name}</>
  ) : (
    <>
      Session{" "}
      <Link
        className="text-accent underline underline-offset-2 [overflow-wrap:anywhere]"
        href={card.session.path}
      >
        #{card.session.number} {card.session.title}
      </Link>
    </>
  );
  const openSession = newSession ? (
    <Link className="text-accent underline underline-offset-2" href={sessionsPath!}>
      Open Sessions
    </Link>
  ) : (
    <Link className="text-accent underline underline-offset-2" href={card.session.path}>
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
  const resolved =
    status.state === "confirmed" || status.state === "dismissed" || status.state === "failed";
  // The route's answer was lost or unreadable: whether it happened is unknown.
  const unconfirmed = status.state === "failed" && status.resultCode === "unconfirmed";

  return (
    <article
      aria-labelledby={titleId}
      className={cn(
        "rounded-content border px-3 py-3 text-sm",
        status.state === "pending" || busy
          ? "border-border-strong bg-sheet"
          : status.state === "failed"
            ? unconfirmed
              ? "border-warning bg-warning-soft"
              : "border-danger bg-danger-soft"
            : "border-border bg-canvas",
      )}
      data-bot-card={status.state}
      ref={cardRef}
    >
      <MessageMeta author={botName} createdAt={message.createdAt} initialNow={initialNow} />
      <p className="font-medium text-foreground [overflow-wrap:anywhere]" id={titleId}>
        {card.sentence}
      </p>
      <p className="mt-1 text-muted [overflow-wrap:anywhere]">{target}</p>
      <CardTexts botName={botName} card={card} />
      {status.state === "pending" || busy ? (
        <p className="mt-2 text-foreground">
          {botCardEffect(card)}{" "}
          {carriesText
            ? "Nothing is sent until you confirm."
            : "Nothing changes until you confirm."}
        </p>
      ) : null}

      <p
        className={cn(
          "mt-2 outline-none",
          status.state === "failed" ? "text-foreground" : "text-muted",
          (status.state === "pending" || status.state === "closed") && "sr-only",
        )}
        ref={statusRef}
        role="status"
        tabIndex={-1}
      >
        {status.state === "pending" ? (
          "Waiting for you to confirm or dismiss."
        ) : busy ? (
          status.state === "confirming" ? (
            botCardInProgress(card)
          ) : (
            "Dismissing…"
          )
        ) : status.state === "confirmed" ? (
          <>
            <span className="font-medium text-foreground">{botCardDone(card)}</span> You confirmed
            this.
            {newSession ? (
              createdPath ? (
                <>
                  {" "}
                  <Link className="text-accent underline underline-offset-2" href={createdPath}>
                    Open the new session
                  </Link>
                </>
              ) : (
                <>
                  {" "}
                  Find it in{" "}
                  <Link className="text-accent underline underline-offset-2" href={sessionsPath!}>
                    Sessions
                  </Link>
                  .
                </>
              )
            ) : null}
          </>
        ) : status.state === "dismissed" ? (
          `Dismissed. ${nothingDone}`
        ) : status.state === "failed" ? (
          <>
            <span className="font-medium">
              {unconfirmed ? "Not confirmed." : "Didn’t go through."}
            </span>{" "}
            {botCardFailureCopy(status.resultCode, card.kind)} {openSession}
          </>
        ) : status.state === "expired" ? (
          <>
            This request expired. {nothingDone} {doItYourself}
          </>
        ) : null}
      </p>
      {status.state === "closed" ? (
        <p className="mt-2 text-muted">
          {botName} is unavailable, so this request can’t be confirmed here. {nothingDone}{" "}
          {doItYourself}
        </p>
      ) : null}

      {resolved && status.saving ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          {status.saving === "recording" ? (
            <p className="text-muted">Saving the result…</p>
          ) : (
            <>
              <p className="text-danger" role="alert">
                Couldn’t save this result to the conversation. Nothing will be done again.
              </p>
              <button
                aria-label={`Save the result of “${name}”`}
                className="ui-button min-h-9 text-xs"
                onClick={() => onRetryCardRecord(message)}
                type="button"
              >
                Save result
              </button>
            </>
          )}
        </div>
      ) : null}

      {status.state === "pending" || busy ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            aria-label={name}
            className={cn(
              "inline-flex min-h-9 items-center gap-2",
              card.action === "approve" ||
                card.action === "answer_clarification" ||
                card.action === "create_session"
                ? "ui-button-primary"
                : "ui-button",
            )}
            disabled={busy}
            onClick={() => onConfirmCard(message, card)}
            type="button"
          >
            {status.state === "confirming" ? <Spinner /> : null}
            {BOT_CARD_BUTTON[card.action]}
          </button>
          <button
            aria-label={`Dismiss “${name}”`}
            className="ui-button min-h-9"
            disabled={busy}
            onClick={() => onDismissCard(message, card)}
            type="button"
          >
            Dismiss
          </button>
        </div>
      ) : null}
    </article>
  );
}

type BotProblemNoticeProps = {
  botName: string;
  /** Shown at the end of the notice: Try again, when the turn offers it. */
  children?: ReactNode;
  canManageWorkspace: boolean;
  /** The runner's fixed explanation (`BOT_TURN_ERROR_DETAILS`), shown as plain text. */
  detail?: string | null;
  errorCode: string | null;
  initialNow: string;
  integrationsHref: string;
  kind: Exclude<BotNoticeKind, "generic">;
  /** For `bot_spend_limit`: when the member's oldest spend ages out. */
  retryAt?: string | null;
  secretName?: string | null;
  spendSettingsHref: string;
  /** A canceled turn, as opposed to a failed one. */
  stopped?: boolean;
};

function keyProblemTitle(botName: string, errorCode: string | null) {
  switch (errorCode) {
    case "openrouter_key_unreadable":
      return `${botName} couldn’t read this workspace’s OpenRouter API key.`;
    case "openrouter_key_rejected":
      return `OpenRouter rejected this workspace’s API key.`;
    default:
      return `${botName} needs an OpenRouter API key to reply.`;
  }
}

function SecretName({ name }: { name: string }) {
  return <code className="font-mono text-[13px] [overflow-wrap:anywhere]">{name}</code>;
}

/**
 * One failed reply, whether the runner posted a notice or only the turn row says so.
 * The two credential problems get a call to action; other failures show the runner's
 * detail and code.
 */
export function BotProblemNotice({
  botName,
  children,
  canManageWorkspace,
  detail,
  errorCode,
  initialNow,
  integrationsHref,
  kind,
  retryAt = null,
  secretName,
  spendSettingsHref,
  stopped = false,
}: BotProblemNoticeProps) {
  const secret = secretName ?? BOT_OPENROUTER_SECRET_NAME;
  if (kind === "bot_spend_limit" && !stopped) {
    return (
      <BotSpendNotice
        botName={botName}
        canManageWorkspace={canManageWorkspace}
        errorCode={errorCode}
        initialNow={initialNow}
        retryAt={retryAt}
        settingsHref={spendSettingsHref}
      >
        {children}
      </BotSpendNotice>
    );
  }
  if (kind === "openrouter_key_required") {
    const verb = errorCode === "openrouter_key_missing" || !errorCode ? "Add" : "Save";
    return (
      <div
        className="rounded-content border border-warning bg-warning-soft px-3 py-2.5 text-sm text-foreground"
        data-bot-notice={kind}
      >
        <p className="font-medium">{keyProblemTitle(botName, errorCode)}</p>
        {canManageWorkspace ? (
          <p className="mt-1">
            {verb} a workspace secret named <SecretName name={secret} /> in{" "}
            <Link className="text-accent underline underline-offset-2" href={integrationsHref}>
              Workspace → Integrations → Workspace secrets
            </Link>
            , then send your message again.
          </p>
        ) : (
          <p className="mt-1">
            Ask a workspace owner or admin to {verb.toLowerCase()} the <SecretName name={secret} />{" "}
            workspace secret in Workspace → Integrations, then send your message again.
          </p>
        )}
        {children}
      </div>
    );
  }
  if (kind === "openrouter_payment_required") {
    return (
      <div
        className="rounded-content border border-warning bg-warning-soft px-3 py-2.5 text-sm text-foreground"
        data-bot-notice={kind}
      >
        <p className="font-medium">
          {botName} can’t reply until this workspace’s OpenRouter account has credit.
        </p>
        <p className="mt-1">
          {canManageWorkspace
            ? "OpenRouter declined the request for lack of credits. Add credit to the OpenRouter account that owns the "
            : "OpenRouter declined the request for lack of credits. Ask a workspace owner or admin to add credit to the OpenRouter account that owns the "}
          <SecretName name={secret} /> workspace secret, then send your message again.
        </p>
        {children}
      </div>
    );
  }
  return (
    <div
      className={cn(
        "rounded-content border px-3 py-2.5 text-sm",
        stopped ? "border-border bg-canvas" : "border-danger bg-danger-soft",
      )}
      data-bot-notice={kind}
    >
      <p className="font-medium text-foreground">
        {stopped ? "This reply was stopped." : `${botName} couldn’t finish this reply.`}
      </p>
      {detail ? (
        <p className="mt-1 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
          {detail}
        </p>
      ) : null}
      {errorCode ? (
        <p className="mt-1 text-xs text-muted">
          Code <code className="font-mono [overflow-wrap:anywhere]">{errorCode}</code>
        </p>
      ) : null}
      {children}
    </div>
  );
}

/**
 * A failed or canceled turn that posted no notice of its own (`message_conflict`,
 * an archive). A turn the member stopped is not a problem: its group says
 * "Stopped" beside the time, and this row shows nothing.
 */
function BotTurnOutcome({
  outcome,
  turn,
  ...props
}: RowProps & { outcome: BotTurnOutcomeKind; turn: BotTurnView }) {
  const { botName, canManageWorkspace, initialNow, integrationsHref, spendSettingsHref } = props;
  if (outcome === "stopped") return null;
  const kind = botNoticeKindForError(turn.errorCode);
  return (
    <div data-bot-turn-outcome={turn.status}>
      <BotProblemNotice
        botName={botName}
        canManageWorkspace={canManageWorkspace}
        detail={turn.errorDetail}
        errorCode={turn.errorCode}
        initialNow={initialNow}
        integrationsHref={integrationsHref}
        kind={kind === "generic" ? "bot_turn_failed" : kind}
        spendSettingsHref={spendSettingsHref}
        stopped={outcome === "canceled"}
      >
        <BotTurnRetry {...props} turnId={turn.id} />
      </BotProblemNotice>
    </div>
  );
}

/**
 * Try again on a failed turn's notice: offered only on the newest failed turn
 * whose failure retrying can fix (`botRetryableTurnId`). Pressing it queues a
 * new turn that answers the same message; nothing is re-sent. Once retried,
 * the notice says so, and focus moves to that line if the button had it.
 */
function BotTurnRetry({
  botName,
  onRetryTurn,
  retries,
  retriedTurnIds,
  retryableTurnId,
  turnId,
}: RowProps & { turnId: string }) {
  const { announce } = useOptionalLiveRegion();
  const local = retries[turnId];
  const retried = retriedTurnIds.has(turnId);
  const offered = Boolean(onRetryTurn) && retryableTurnId === turnId;
  const statusRef = useRef<HTMLParagraphElement | null>(null);
  const buttonHadFocusRef = useRef(false);
  const phase = retried ? "retried" : (local?.phase ?? null);
  const previousPhaseRef = useRef(phase);
  const error = local?.phase === "failed" ? local.error : null;

  useEffect(() => {
    const previous = previousPhaseRef.current;
    previousPhaseRef.current = phase;
    if (previous === phase || previous === null) return;
    if (phase === "retried") {
      announce(`Asked ${botName} to try again.`);
      if (buttonHadFocusRef.current) statusRef.current?.focus();
    } else if (phase === "failed" && error) {
      announce(botRetryErrorCopy(error, botName));
    }
  }, [announce, botName, error, phase]);

  if (retried) {
    return (
      <p
        className="mt-2 text-xs text-muted outline-none"
        data-bot-turn-retry="retried"
        ref={statusRef}
        tabIndex={-1}
      >
        You asked {botName} to try again.
      </p>
    );
  }
  const pending = local?.phase === "pending";
  const showButton = (offered && (!error || botRetryErrorIsTransient(error))) || pending;
  if (!showButton && !error) return null;
  return (
    <div
      className="mt-2 flex flex-wrap items-center gap-2"
      data-bot-turn-retry={phase ?? "offered"}
    >
      {showButton ? (
        <button
          className="ui-button inline-flex min-h-9 items-center gap-2 text-xs"
          disabled={pending}
          onBlur={() => {
            buttonHadFocusRef.current = false;
          }}
          onClick={() => onRetryTurn?.(turnId)}
          onFocus={() => {
            buttonHadFocusRef.current = true;
          }}
          type="button"
        >
          {pending ? <Spinner /> : null}
          {pending ? "Trying again…" : "Try again"}
        </button>
      ) : null}
      {error ? (
        <p className="text-xs text-foreground" role="alert">
          {botRetryErrorCopy(error, botName)}
        </p>
      ) : pending ? null : (
        <p className="text-xs text-muted">
          {botName} answers your last message again. Nothing is sent twice.
        </p>
      )}
    </div>
  );
}

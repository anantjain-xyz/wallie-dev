"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { MarkdownContent } from "@/components/shared/markdown-content";
import { Spinner } from "@/components/shared/spinner";
import { TimeDisplay } from "@/components/shared/time-display";
import { WallieMark } from "@/components/shared/wallie-mark";
import { Disclosure } from "@/components/ui/disclosure";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import { DictationButton } from "@/features/dictation/dictation-button";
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
  type BotBrief,
  type BotCardResolution,
  type BotNoticeKind,
  type BotSessionEventNotice,
  type BotToolStepStatus,
} from "@/lib/bots/message-payload";
import { BotMemoryNoticeView, botMemoryAnnouncement, botSavedNoteState } from "./bot-memory-notice";
import { botSendErrorCopy } from "./bot-send-errors";
import { BotSpendNotice, botSpendNoticeTitle } from "./bot-spend-notice";
import { botRetryErrorCopy, botRetryErrorIsTransient } from "./bot-settings-contracts";
import {
  BOT_MESSAGE_MAX_CHARACTERS,
  type BotThreadMessage,
  type BotTurnView,
} from "./bot-thread-contracts";
import {
  botCardStatus,
  botForgottenNoteIds,
  botMessageLength,
  botRetryableTurnId,
  botWorkingState,
  buildBotThreadRows,
  sendableBotMessage,
  type BotCardLocalState,
  type BotCardStatus,
  type BotNoteLocal,
  type BotThreadRow,
  type BotThreadState,
  type BotTurnRetryLocal,
  type PendingBotMessage,
} from "./bot-thread-state";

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
  state,
  takeComposerFocus,
  toolStepsOpen = false,
  workspaceSlug,
}: BotChatViewProps) {
  const botName = state.bot.name;
  const [draft, setDraft] = useState(initialDraft);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [dictationBusy, setDictationBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const takeComposerFocusRef = useRef(takeComposerFocus);
  useEffect(() => {
    if (takeComposerFocusRef.current?.()) textareaRef.current?.focus();
  }, []);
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
  const working = botWorkingState(state);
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
  const empty = !state.messages.length && !state.pending.length && !state.hasOlder;
  const length = botMessageLength(draft);
  const overLimit = length > BOT_MESSAGE_MAX_CHARACTERS;
  const integrationsHref = workspaceIntegrationsPath(workspaceSlug, "workspace-secrets");
  const spendSettingsHref = workspaceUsageAndRetentionPath(workspaceSlug, "bot-spending");
  const notice = connectionNotice(connection);
  const firstSequence = state.messages[0]?.sequence ?? null;
  // Cards expire on their own clock; start from the server's time so the first render matches.
  const [now, setNow] = useState(() => Date.parse(initialNow));
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 30_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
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
      element.scrollTop = element.scrollHeight;
      scrollToEndRef.current = false;
      pinnedRef.current = true;
    }
  }, [empty, firstSequence, rows.length, state.messages, state.pending, working]);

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
    scrollToEndRef.current = true;
    onSend(text);
    setDraft("");
    setDraftError(null);
    focusComposer(0);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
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

  const describedBy = [
    draftError ? errorId : null,
    composerDisabled ? null : hintId,
    length >= COUNTER_FROM ? counterId : null,
  ]
    .filter(Boolean)
    .join(" ");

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

      <div
        className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain py-4"
        data-bot-thread-scroller=""
        onScroll={(event) => {
          const element = event.currentTarget;
          const pinned =
            element.scrollHeight - element.scrollTop - element.clientHeight < PINNED_THRESHOLD_PX;
          pinnedRef.current = pinned;
          if (pinned) reportSeen();
        }}
        ref={scrollRef}
      >
        {/* Short threads sit just above the composer, like the end of a long one. */}
        <div className={cn("mt-auto", empty && "mb-auto")}>
          {state.hasOlder ? (
            <div className="mb-4 flex flex-wrap items-center justify-center gap-2">
              <button
                className="ui-button min-h-9 text-xs"
                disabled={olderStatus === "loading"}
                onClick={loadOlder}
                type="button"
              >
                {olderStatus === "loading" ? "Loading earlier messages…" : "Load earlier messages"}
              </button>
              {olderStatus === "error" ? (
                <p className="text-xs text-danger" role="alert">
                  Couldn’t load earlier messages.
                </p>
              ) : null}
            </div>
          ) : null}

          {empty ? (
            <BotEmptyState
              botName={botName}
              disabled={composerDisabled}
              onPick={(prompt) => {
                updateDraft(prompt);
                focusComposer();
              }}
            />
          ) : (
            <ol
              aria-label={`Conversation with ${botName}`}
              aria-live="off"
              className="flex flex-col gap-4"
              role="log"
            >
              {rows.map((row) => (
                <li className="min-w-0" key={row.key}>
                  <BotThreadRowView
                    botName={botName}
                    canManageWorkspace={canManageWorkspace}
                    cardsClosed={composerDisabled}
                    cardStates={state.cards}
                    createdSessions={state.createdSessions}
                    disabled={composerDisabled}
                    forgottenNoteIds={forgottenNoteIds}
                    initialNow={initialNow}
                    integrationsHref={integrationsHref}
                    spendSettingsHref={spendSettingsHref}
                    noteStates={state.notes}
                    now={now}
                    onConfirmCard={onConfirmCard}
                    onDismissCard={onDismissCard}
                    onEdit={editPending}
                    onForgetNote={notesClosed ? undefined : onForgetNote}
                    onRetry={retryPending}
                    onRetryCardRecord={onRetryCardRecord}
                    onRetryTurn={onRetryTurn}
                    retries={state.retries}
                    retriedTurnIds={retriedTurnIds}
                    retryableTurnId={retryableTurnId}
                    row={row}
                    toolStepsOpen={toolStepsOpen}
                  />
                </li>
              ))}
            </ol>
          )}

          {working ? (
            <p className="mt-4 flex items-center gap-2 text-sm text-muted" role="status">
              <Spinner />
              {working === "running"
                ? `${botName} is working…`
                : working === "briefing"
                  ? `${botName} is writing a brief…`
                  : `${botName} will reply shortly…`}
            </p>
          ) : null}
        </div>
      </div>

      <div className="shrink-0 border-t border-border pt-3 pb-3 sm:pb-6">
        {notice ? (
          <p className="mb-2 text-xs text-muted" role="status">
            {notice}
          </p>
        ) : null}
        {state.unavailable ? (
          <p className="mb-2 text-sm text-danger" role="alert">
            This conversation isn’t available anymore. Reload the page to check your access.
          </p>
        ) : archived ? (
          <p className="mb-2 text-sm text-muted" role="status">
            {botName} is archived. You can read this conversation, but not send new messages.
            Unarchive it in Settings to talk again.
          </p>
        ) : null}
        <form aria-label={`Message ${botName}`} onSubmit={handleSubmit}>
          <div className="ui-composer">
            <textarea
              aria-describedby={describedBy || undefined}
              aria-invalid={overLimit || Boolean(draftError)}
              aria-label={`Message ${botName}`}
              autoComplete="off"
              className="max-h-[30dvh] min-h-12 text-[15px] leading-6 [field-sizing:content] max-sm:text-base"
              disabled={composerDisabled}
              enterKeyHint="send"
              name="message"
              onChange={(event) => updateDraft(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={composerDisabled ? undefined : `Message ${botName}…`}
              ref={textareaRef}
              rows={1}
              value={draft}
            />
            <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
              <DictationButton
                disabled={composerDisabled}
                onBusyChange={setDictationBusy}
                onTranscript={handleDictation}
              />
              {composerDisabled ? null : (
                <p className="text-xs text-muted max-sm:sr-only" id={hintId}>
                  Enter to send, Shift+Enter for a new line.
                </p>
              )}
              {length >= COUNTER_FROM ? (
                <p
                  className={cn(
                    "ms-auto text-xs tabular-nums",
                    overLimit ? "text-danger" : "text-muted",
                  )}
                  id={counterId}
                >
                  {length.toLocaleString("en-US")} /{" "}
                  {BOT_MESSAGE_MAX_CHARACTERS.toLocaleString("en-US")}
                </p>
              ) : null}
              <button
                className={cn("ui-button-primary min-h-9", length < COUNTER_FROM && "ms-auto")}
                disabled={composerDisabled || dictationBusy || !sendableBotMessage(draft)}
                type="submit"
              >
                Send
              </button>
            </div>
          </div>
          {draftError ? (
            <p className="mt-2 text-xs text-danger" id={errorId} role="alert">
              {draftError}
            </p>
          ) : overLimit ? (
            <p className="mt-2 text-xs text-danger" role="alert">
              {`Messages can be up to ${BOT_MESSAGE_MAX_CHARACTERS.toLocaleString("en-US")} characters. Shorten this one by ${(length - BOT_MESSAGE_MAX_CHARACTERS).toLocaleString("en-US")}.`}
            </p>
          ) : null}
        </form>
      </div>
    </section>
  );
}

function BotEmptyState({
  botName,
  disabled,
  onPick,
}: {
  botName: string;
  disabled: boolean;
  onPick: (prompt: string) => void;
}) {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-4 py-8 text-center">
      <WallieMark className="size-10 text-foreground" />
      <div className="space-y-2">
        <h2 className="type-section-title">Ask {botName} about your sessions</h2>
        <p className="text-sm text-muted">
          {botName} can read your sessions in this workspace and answer questions about them: what’s
          running, what’s waiting on you, and what happened. Ask it to approve, retry, stop, archive
          or unarchive a session, or to draft feedback, an answer to a question or a new session,
          and it shows you a card with exactly what it would do. Nothing is sent or changed until
          you confirm.
        </p>
      </div>
      <ul
        aria-label="Starter prompts"
        className="flex w-full flex-col gap-2 sm:grid sm:grid-cols-2"
      >
        {BOT_STARTER_PROMPTS.map((prompt) => (
          <li key={prompt}>
            <button
              className="ui-button min-h-11 w-full justify-start text-start text-sm"
              disabled={disabled}
              onClick={() => onPick(prompt)}
              type="button"
            >
              {prompt}
            </button>
          </li>
        ))}
      </ul>
    </div>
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
  onEdit: (pending: PendingBotMessage) => void;
  onForgetNote: BotChatViewProps["onForgetNote"];
  onRetry: (pending: PendingBotMessage) => void;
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
      return <BotToolSteps active={row.active} open={props.toolStepsOpen} steps={row.steps} />;
    case "card":
      return <BotCardView {...props} message={row.message} resolution={row.resolution} />;
    case "turn-outcome":
      return <BotTurnOutcome {...props} turn={row.turn} />;
    case "pending":
      return <BotPendingMessage {...props} pending={row.pending} />;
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

/**
 * The heading of a brief: the bot wrote it on its own when a session needed
 * the member, so it says "Brief" and links the session it is about.
 */
function BotBriefMeta({
  botName,
  brief,
  createdAt,
  initialNow,
}: {
  botName: string;
  brief: BotBrief;
  createdAt: string;
  initialNow: string;
}) {
  return (
    <p className="mb-1 flex flex-wrap items-baseline gap-x-2 text-xs text-muted">
      <span className="font-medium text-foreground">{botName}</span>
      <span className="type-annotation rounded-full border border-border px-1.5 py-px font-medium text-muted">
        Brief
      </span>
      <Link
        aria-label={`Brief about session #${brief.session.number}: ${brief.session.title}`}
        className="text-accent underline underline-offset-2"
        href={brief.session.path}
      >
        #{brief.session.number}
      </Link>
      <TimeDisplay absoluteStyle="short" initialNow={initialNow} value={createdAt} />
    </p>
  );
}

function UserBubble({ children, className }: { children: string; className?: string }) {
  return (
    <p
      className={cn(
        "rounded-content bg-control-muted px-3 py-2 text-[15px] leading-6 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]",
        className,
      )}
    >
      {children}
    </p>
  );
}

function BotMessageView({ message, ...props }: RowProps & { message: BotThreadMessage }) {
  const { botName, canManageWorkspace, initialNow, integrationsHref, spendSettingsHref } = props;
  switch (message.view) {
    case "user":
      return (
        <div className="ms-auto flex max-w-[85%] flex-col items-end sm:max-w-[75%]">
          <MessageMeta author="You" createdAt={message.createdAt} initialNow={initialNow} />
          <UserBubble>{message.text}</UserBubble>
        </div>
      );
    case "bot":
      return (
        <div className="min-w-0" data-bot-brief={message.brief ? message.brief.event : undefined}>
          {message.brief ? (
            <BotBriefMeta
              botName={botName}
              brief={message.brief}
              createdAt={message.createdAt}
              initialNow={initialNow}
            />
          ) : (
            <MessageMeta author={botName} createdAt={message.createdAt} initialNow={initialNow} />
          )}
          {/* The shared 1.25rem list indent clips two-digit markers ("10.") at 15px. */}
          <MarkdownContent
            className="min-w-0 text-[15px] leading-6 [overflow-wrap:anywhere] [&_ol]:pl-7"
            html={message.html}
          />
        </div>
      );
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
      return <BotToolSteps active={false} open={false} steps={[message]} />;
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

const STEP_STATUS_LABEL: Record<BotToolStepStatus, string> = {
  succeeded: "Done",
  failed: "Failed",
  unknown: "Step",
};

function BotToolSteps({
  active,
  open,
  steps,
}: {
  /** The turn is still working after these steps. */
  active: boolean;
  open: boolean;
  steps: Extract<BotThreadMessage, { view: "tool_step" }>[];
}) {
  const failed = steps.filter(({ step }) => step.status === "failed").length;
  const count = steps.length === 1 ? "1 tool" : `${steps.length} tools`;
  return (
    <Disclosure
      className="text-xs text-muted"
      defaultOpen={open}
      meta={failed ? <span className="text-danger">{failed} failed</span> : null}
      summary={active ? `Using tools… (${count} so far)` : `Used ${count}`}
    >
      <ul aria-label="Activity" className="mt-1 flex flex-col gap-1.5 border-s border-border ps-3">
        {steps.map(({ sequence, step }) => (
          <li className="min-w-0" key={sequence}>
            <span
              className={cn(
                "me-2 font-medium",
                step.status === "failed" ? "text-danger" : "text-foreground",
              )}
            >
              {STEP_STATUS_LABEL[step.status]}
            </span>
            <span className="text-foreground [overflow-wrap:anywhere]">
              {step.summary ?? step.tool ?? "Tool step"}
            </span>
            {step.tool || step.arguments ? (
              <span className="ms-2 [overflow-wrap:anywhere]">
                {step.tool ? <code className="font-mono">{step.tool}</code> : null}
                {step.arguments ? ` (${step.arguments})` : null}
              </span>
            ) : null}
            {step.status === "failed" && step.errorCode ? (
              <span className="ms-2 text-danger">
                <code className="font-mono">{step.errorCode}</code>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </Disclosure>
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

/** A failed or stopped turn that posted no notice of its own (`message_conflict`, a cancel). */
function BotTurnOutcome({ turn, ...props }: RowProps & { turn: BotTurnView }) {
  const { botName, canManageWorkspace, initialNow, integrationsHref, spendSettingsHref } = props;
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
        stopped={turn.status !== "failed"}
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

function BotPendingMessage({
  disabled,
  onEdit,
  onRetry,
  pending,
}: RowProps & { pending: PendingBotMessage }) {
  const copy = pending.error ? botSendErrorCopy(pending.error) : null;
  return (
    <div className="ms-auto flex max-w-[85%] flex-col items-end sm:max-w-[75%]">
      <p className="mb-1 text-xs font-medium text-foreground">You</p>
      <UserBubble className={cn(pending.status === "sending" && "opacity-70")}>
        {pending.text}
      </UserBubble>
      {pending.status === "sending" ? (
        <p className="mt-1 text-xs text-muted">Sending…</p>
      ) : (
        <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
          <p className="text-xs text-danger" role="alert">
            {copy?.message}
          </p>
          {copy?.retryable && !disabled ? (
            <button
              className="ui-button min-h-9 text-xs"
              onClick={() => onRetry(pending)}
              type="button"
            >
              Retry
            </button>
          ) : null}
          <button
            className="ui-button min-h-9 text-xs"
            onClick={() => onEdit(pending)}
            type="button"
          >
            {disabled ? "Dismiss" : "Edit"}
          </button>
        </div>
      )}
    </div>
  );
}

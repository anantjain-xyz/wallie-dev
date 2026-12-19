"use client";

import Link from "next/link";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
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
import { workspaceIntegrationsPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

import { isMissingModelKeyCode, type BotToolStepStatus } from "./bot-message-payload";
import { botSendErrorCopy } from "./bot-send-errors";
import {
  BOT_MESSAGE_MAX_CHARACTERS,
  type BotThreadMessage,
  type BotTurnView,
} from "./bot-thread-contracts";
import {
  botMessageLength,
  botWorkingState,
  buildBotThreadRows,
  sendableBotMessage,
  type BotThreadRow,
  type BotThreadState,
  type PendingBotMessage,
} from "./bot-thread-state";

/** Starter prompts for a new thread. Wallie can only read in this version; keep them honest. */
export const BOT_STARTER_PROMPTS = [
  "Which of my sessions are waiting on me?",
  "Summarize what my sessions did today.",
  "Why did my most recent session fail?",
  "What can you help me with?",
] as const;

const PINNED_THRESHOLD_PX = 64;
const COUNTER_FROM = BOT_MESSAGE_MAX_CHARACTERS - 1_000;

export type BotOlderStatus = "idle" | "loading" | "error";

export type BotChatViewProps = {
  canManageWorkspace: boolean;
  className?: string;
  connection?: WallieRealtimeConnectionState;
  initialDraft?: string;
  initialNow: string;
  olderStatus: BotOlderStatus;
  onDismissPending: (requestId: string) => void;
  onLoadOlder: () => void;
  /** Sends text; a retry passes the failed message's request id so it stays idempotent. */
  onSend: (text: string, requestId?: string) => void;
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
    return `${botName}: ${Array.from(text).length > 240 ? `${Array.from(text).slice(0, 239).join("")}…` : text}`;
  }
  if (message.view === "notice") {
    return message.notice.missingModelKey
      ? `${botName} needs an OpenRouter API key before it can reply.`
      : `${botName}: ${message.text || "Notice"}`;
  }
  return null;
}

export function BotChatView({
  canManageWorkspace,
  className,
  connection,
  initialDraft = "",
  initialNow,
  olderStatus,
  onDismissPending,
  onLoadOlder,
  onSend,
  state,
  toolStepsOpen = false,
  workspaceSlug,
}: BotChatViewProps) {
  const botName = state.bot.name;
  const [draft, setDraft] = useState(initialDraft);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [dictationBusy, setDictationBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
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
  const working = botWorkingState(state);
  const archived = state.bot.status === "archived";
  const composerDisabled = archived || state.unavailable;
  const empty = !state.messages.length && !state.pending.length && !state.hasOlder;
  const length = botMessageLength(draft);
  const overLimit = length > BOT_MESSAGE_MAX_CHARACTERS;
  const integrationsHref = workspaceIntegrationsPath(workspaceSlug);
  const notice = connectionNotice(connection);
  const firstSequence = state.messages[0]?.sequence ?? null;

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
    onDismissPending(pending.requestId);
    if (!draft.trim()) updateDraft(pending.text);
    focusComposer();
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
      <header className="flex shrink-0 items-start gap-3 border-b border-border pt-4 pb-3 sm:pt-8">
        <WallieMark className="mt-1 size-7 shrink-0 text-foreground" />
        <div className="min-w-0 flex-1">
          <h1 className="type-page-title break-words" id={titleId}>
            {botName}
          </h1>
          <p className="type-body text-muted max-sm:text-[0.8125rem] max-sm:leading-5">
            Your own assistant in this workspace. Only you can see this conversation.
          </p>
        </div>
      </header>

      <div
        className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain py-4"
        data-bot-thread-scroller=""
        onScroll={(event) => {
          const element = event.currentTarget;
          pinnedRef.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < PINNED_THRESHOLD_PX;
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
                    disabled={composerDisabled}
                    initialNow={initialNow}
                    integrationsHref={integrationsHref}
                    onEdit={editPending}
                    onRetry={retryPending}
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
              {working === "running" ? `${botName} is working…` : `${botName} will reply shortly…`}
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
          running, what’s waiting on you, and what happened. For now it only reads. It won’t start,
          approve or change anything.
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
  disabled: boolean;
  initialNow: string;
  integrationsHref: string;
  onEdit: (pending: PendingBotMessage) => void;
  onRetry: (pending: PendingBotMessage) => void;
  row: BotThreadRow;
  toolStepsOpen: boolean;
};

function BotThreadRowView(props: RowProps) {
  const { row } = props;
  switch (row.type) {
    case "message":
      return <BotMessageView {...props} message={row.message} />;
    case "tools":
      return <BotToolSteps open={props.toolStepsOpen} steps={row.steps} />;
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

function BotMessageView({
  botName,
  canManageWorkspace,
  initialNow,
  integrationsHref,
  message,
}: RowProps & { message: BotThreadMessage }) {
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
        <div className="min-w-0">
          <MessageMeta author={botName} createdAt={message.createdAt} initialNow={initialNow} />
          <MarkdownContent
            className="min-w-0 text-[15px] leading-6 [overflow-wrap:anywhere]"
            html={message.html}
          />
        </div>
      );
    case "notice":
      return message.notice.missingModelKey ? (
        <BotMissingKeyNotice
          botName={botName}
          canManageWorkspace={canManageWorkspace}
          integrationsHref={integrationsHref}
        />
      ) : (
        <div className="rounded-content border border-border bg-canvas px-3 py-2 text-sm text-muted">
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {message.text || `${botName} posted a notice this page can’t show yet.`}
          </p>
        </div>
      );
    case "card":
      return (
        <div className="rounded-content border border-border bg-canvas px-3 py-2 text-sm">
          <p className="text-muted">{botName} shared something this page can’t show yet.</p>
          {message.text ? (
            <p className="mt-1 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
              {message.text}
            </p>
          ) : null}
        </div>
      );
    case "tool_step":
      return <BotToolSteps open={false} steps={[message]} />;
  }
}

const STEP_STATUS_LABEL: Record<BotToolStepStatus, string> = {
  running: "Running",
  succeeded: "Done",
  failed: "Failed",
  unknown: "Step",
};

function BotToolSteps({
  open,
  steps,
}: {
  open: boolean;
  steps: Extract<BotThreadMessage, { view: "tool_step" }>[];
}) {
  const running = steps.some(({ step }) => step.status === "running");
  const failed = steps.filter(({ step }) => step.status === "failed").length;
  const summary = running
    ? "Using tools…"
    : `Used ${steps.length === 1 ? "1 tool" : `${steps.length} tools`}`;
  return (
    <Disclosure
      className="text-xs text-muted"
      defaultOpen={open}
      meta={failed ? <span className="text-danger">{failed} failed</span> : null}
      summary={summary}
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
            <code className="font-mono text-foreground [overflow-wrap:anywhere]">
              {step.tool ?? "tool"}
            </code>
            {step.summary ? (
              <span className="ms-2 [overflow-wrap:anywhere]">{step.summary}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

export function BotMissingKeyNotice({
  botName,
  canManageWorkspace,
  integrationsHref,
}: {
  botName: string;
  canManageWorkspace: boolean;
  integrationsHref: string;
}) {
  return (
    <div className="rounded-content border border-warning bg-warning-soft px-3 py-2.5 text-sm text-foreground">
      <p className="font-medium">{botName} needs an OpenRouter API key to reply.</p>
      {canManageWorkspace ? (
        <p className="mt-1">
          Add one in{" "}
          <Link className="text-accent underline underline-offset-2" href={integrationsHref}>
            Workspace → Integrations
          </Link>
          , then send your message again.
        </p>
      ) : (
        <p className="mt-1">
          Ask a workspace owner to add one in Workspace → Integrations, then send your message
          again.
        </p>
      )}
    </div>
  );
}

function BotTurnOutcome({
  botName,
  canManageWorkspace,
  integrationsHref,
  turn,
}: RowProps & { turn: BotTurnView }) {
  if (isMissingModelKeyCode(turn.errorCode)) {
    return (
      <BotMissingKeyNotice
        botName={botName}
        canManageWorkspace={canManageWorkspace}
        integrationsHref={integrationsHref}
      />
    );
  }
  const failed = turn.status === "failed";
  return (
    <div
      className={cn(
        "rounded-content border px-3 py-2.5 text-sm",
        failed ? "border-danger bg-danger-soft" : "border-border bg-canvas",
      )}
      data-bot-turn-outcome={turn.status}
    >
      <p className="font-medium text-foreground">
        {failed ? `${botName} couldn’t finish this reply.` : "This reply was stopped."}
      </p>
      {turn.errorDetail ? (
        <p className="mt-1 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
          {turn.errorDetail}
        </p>
      ) : null}
      {turn.errorCode ? (
        <p className="mt-1 text-xs text-muted">
          Code <code className="font-mono [overflow-wrap:anywhere]">{turn.errorCode}</code>
        </p>
      ) : null}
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

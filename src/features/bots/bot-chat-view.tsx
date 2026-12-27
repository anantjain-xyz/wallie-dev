"use client";

import Link from "next/link";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { LockIcon } from "@/components/shared/icons/lock-icon";
import { Spinner } from "@/components/shared/spinner";
import { WALLIE_POKE_HOST } from "@/components/shared/wallie-attention";
import { WallieAvatar } from "@/components/shared/wallie-avatar";
import { Button } from "@/components/ui/button";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import { allowsMotion } from "@/components/ui/motion";
import { Tooltip } from "@/components/ui/tooltip";
import { insertDictatedText } from "@/features/dictation/text-insertion";
import type { WallieRealtimeConnectionState } from "@/features/wallie/activity-summary";
import { BOT_OPENROUTER_SECRET_NAME } from "@/lib/bots/contracts";
import { BOT_MESSAGE_MAX_IMAGES, botImageApiPath } from "@/lib/bots/image-contracts";
import { workspaceIntegrationsPath, workspaceUsageAndRetentionPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

import type { BotActionCard } from "./bot-card-actions";
import { botNoticeKindForError, type BotNoticeKind } from "@/lib/bots/message-payload";
import { BotCardView } from "./bot-card";
import { BotComposer } from "./bot-composer";
import {
  botImagesSettled,
  checkBotImageFiles,
  type BotImageDraft,
  type BotImageUploads,
  type BotSentImage,
} from "./bot-image-drafts";
import { BotSessionEventRow } from "./bot-event-row";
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
import {
  botNewBelowCount,
  botOpenEventKeys,
  botWaitingItems,
  buildBotThreadLayout,
  sameBotThreadData,
  type BotThreadItem,
} from "./bot-thread-layout";
import {
  botActiveTurnId,
  botForgottenNoteIds,
  botMessageLength,
  botReplyStreamView,
  botRetryableTurnId,
  botStopPending,
  botStoppableTurnId,
  botWorkingState,
  buildBotThreadRows,
  sendableBotMessage,
  type BotCardLocalState,
  type BotNoteLocal,
  type BotThreadRow,
  type BotThreadState,
  type BotTurnOutcomeKind,
  type BotTurnRetryLocal,
  type PendingBotMessage,
} from "./bot-thread-state";
import { botDayOf } from "./bot-thread-time";
import { useBotThreadWheel } from "./bot-thread-wheel";
import { BotWaitingTray } from "./bot-waiting-tray";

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
  /** The Details panel is open beside the conversation: the header's Details button shows it pressed. */
  detailsOpen?: boolean;
  initialDraft?: string;
  /** Edits of cards' drafted text to start with, by card message id (fixtures). */
  initialCardEdits?: Record<string, string>;
  initialNow: string;
  olderStatus: BotOlderStatus;
  onDismissPending: (requestId: string) => void;
  /** Forget on a saved-note notice (`delete_bot_note`); no control without it. */
  onForgetNote?: (noteId: string) => void;
  /**
   * Runs a card's action through the member's own route, then records the
   * outcome. `editedText` is the member's checked edit of a text card's
   * draft, passed only when it differs from the draft.
   */
  onConfirmCard: (message: CardMessage, card: BotActionCard, editedText?: string) => void;
  onDismissCard: (message: CardMessage, card: BotActionCard) => void;
  /** Records an outcome again after recording failed; never repeats the action. */
  onRetryCardRecord: (message: CardMessage) => void;
  onLoadOlder: () => void;
  /** Opens the Details panel, or closes it when open; no Details button without it. */
  onToggleDetails?: () => void;
  /**
   * Try again on the newest failed turn (`retry_bot_turn`). Without it the
   * thread offers no Try again.
   */
  onRetryTurn?: (turnId: string) => void;
  /**
   * Sends text with any uploaded images; a retry passes the failed message's
   * request id (and its images) so it stays idempotent.
   */
  onSend: (text: string, requestId?: string, images?: BotSentImage[]) => void;
  /** Uploads and removes composer images; without it the composer takes text only. */
  imageUploads?: BotImageUploads;
  /** Composer images to start with (fixtures). */
  initialImageDrafts?: BotImageDraft[];
  /** A refused-files message to start with (fixtures). */
  initialImageError?: string;
  /**
   * Stop on the reply in progress (`stop_bot_turn` on `botStoppableTurnId`).
   * Without it the composer offers no Stop.
   */
  onStop?: () => void;
  /**
   * Unarchive from the archived note under the thread. Resolves to an error
   * to show beside the button, or null once the bot is active again. Without
   * it the note points to Details and to Archived bots in Settings.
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

/** Why the header says "Private to you". */
const BOT_PRIVATE_NOTE = "Only you can see this bot and its conversation.";

/** The header's line under the name for a bot with no job. */
function botJobFallback(bot: Pick<BotThreadState["bot"], "isDefault">) {
  return bot.isDefault ? "Keeps an eye on your sessions" : "Your own assistant in this workspace";
}

/** A docked side panel, for the header's Details button. */
function PanelIcon() {
  return (
    <svg aria-hidden="true" className="size-3.5 shrink-0" fill="none" viewBox="0 0 16 16">
      <rect
        height="9.5"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.2"
        width="11.5"
        x="2.25"
        y="3.25"
      />
      <path d="M10 3.5v9" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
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

/** The conversation's reading column, centred in the page. */
const COLUMN = "mx-auto w-full max-w-3xl px-4 sm:px-8";

/** How many images a failed message's Edit would put over the limit beside the composer's. */
function imagesOverLimit(drafts: readonly BotImageDraft[], pending: PendingBotMessage) {
  const missing = (pending.images ?? []).filter(
    (image) => !drafts.some((draft) => draft.image?.id === image.id),
  ).length;
  return drafts.length + missing - BOT_MESSAGE_MAX_IMAGES;
}

/**
 * A handler that keeps its identity and always runs the newest `callback`, so
 * passing it to a memoized row does not render that row again.
 */
function useLatestCallback<Args extends unknown[]>(
  callback: ((...args: Args) => void) | undefined,
) {
  const callbackRef = useRef(callback);
  useLayoutEffect(() => {
    callbackRef.current = callback;
  });
  return useCallback((...args: Args) => callbackRef.current?.(...args), []);
}

export function BotChatView({
  canManageWorkspace,
  className,
  connection,
  detailsOpen = false,
  initialDraft = "",
  initialCardEdits,
  initialNow,
  olderStatus,
  onConfirmCard,
  onDismissCard,
  onDismissPending,
  onForgetNote,
  onLoadOlder,
  onRetryCardRecord,
  onRetryTurn,
  onSeen,
  onSend,
  onStop,
  onToggleDetails,
  onUnarchive,
  imageUploads,
  initialImageDrafts,
  initialImageError,
  state,
  takeComposerFocus,
  toolStepsOpen = false,
  workspaceSlug,
}: BotChatViewProps) {
  const botName = state.bot.name;
  const [draft, setDraft] = useState(initialDraft);
  // The member's edits of cards' drafted text, by card message id: kept here,
  // not in the card, so thread updates and regrouped rows never lose them.
  const [cardEdits, setCardEdits] = useState<Record<string, string>>(() => initialCardEdits ?? {});
  const editCard = useCallback((messageId: string, value: string | null) => {
    setCardEdits((current) => {
      if (value !== null) return { ...current, [messageId]: value };
      if (!(messageId in current)) return current;
      const next = { ...current };
      delete next[messageId];
      return next;
    });
  }, []);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [imageDrafts, setImageDrafts] = useState<BotImageDraft[]>(() => initialImageDrafts ?? []);
  const [imageError, setImageError] = useState<string | null>(initialImageError ?? null);
  // The failed message whose Edit was refused for want of room. Its warning
  // lasts only while that message is still failed (not retrying, sent or
  // dismissed) and its images still don't fit.
  const [editBlockedRequestId, setEditBlockedRequestId] = useState<string | null>(null);
  const imageDraftsRef = useRef(imageDrafts);
  useLayoutEffect(() => {
    imageDraftsRef.current = imageDrafts;
  }, [imageDrafts]);
  const imageUploadsRef = useRef(imageUploads);
  useLayoutEffect(() => {
    imageUploadsRef.current = imageUploads;
  }, [imageUploads]);
  // The object URLs this view made for local previews. Each is revoked once no
  // composer image or unconfirmed message shows it: a confirmed message shows
  // the image route instead.
  const previewUrlsRef = useRef(new Set<string>());
  useEffect(() => {
    const owned = previewUrlsRef.current;
    if (!owned.size) return;
    const shown = new Set<string>();
    for (const draft of imageDrafts) shown.add(draft.previewUrl);
    for (const pending of state.pending) {
      for (const image of pending.images ?? []) if (image.previewUrl) shown.add(image.previewUrl);
    }
    for (const url of owned) {
      if (shown.has(url)) continue;
      URL.revokeObjectURL(url);
      owned.delete(url);
    }
  }, [imageDrafts, state.pending]);
  // Leaving the thread: unsent uploads are removed (they would expire anyway),
  // and every preview is released.
  useEffect(
    () => () => {
      for (const draft of imageDraftsRef.current) {
        if (draft.image && draft.status === "ready")
          imageUploadsRef.current?.remove(draft.image.id);
      }
      for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
      previewUrlsRef.current.clear();
    },
    [],
  );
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

  // Everything the rows are built from is memoized: this component renders on
  // every key typed and every streamed piece of a reply, the rows must not.
  const { messages, turns, pending, cardBoundaries } = state;
  const rows = useMemo(
    () => buildBotThreadRows({ messages, turns, pending, cardBoundaries }),
    [messages, turns, pending, cardBoundaries],
  );
  const retryableTurnId = onRetryTurn ? botRetryableTurnId(state) : null;
  const retriedTurnIds = useMemo(
    () =>
      new Set(
        Object.values(turns).flatMap(({ retryOfTurnId }) => (retryOfTurnId ? [retryOfTurnId] : [])),
      ),
    [turns],
  );
  const forgottenNoteIds = useMemo(() => botForgottenNoteIds(messages), [messages]);
  // Deleting a note works on an archived bot too, not once it is unreachable.
  const notesClosed = state.unavailable;
  const archived = state.bot.status === "archived";
  const composerDisabled = archived || state.unavailable;
  const working = botWorkingState(state);
  // The sidebar's rule for this bot's avatar (they share one motion), asleep once archived.
  const mood = archived ? "sleeping" : working ? "working" : "idle";
  const job = state.bot.job.trim() || botJobFallback(state.bot);
  const jobLine = job.replace(/\s+/gu, " ");
  // The name or job is cut short, measured as the pointer arrives: the tooltip shows them whole.
  const [clipped, setClipped] = useState(false);
  const empty = !state.messages.length && !state.pending.length && !state.hasOlder && !working;
  const length = botMessageLength(draft);
  const overLimit = length > BOT_MESSAGE_MAX_CHARACTERS;
  const imageHint = imageDrafts.some((image) => image.status === "uploading")
    ? "Send is available once the images finish uploading."
    : imageDrafts.some((image) => image.status === "error")
      ? `${imageDrafts.find((image) => image.status === "error")?.fileName ?? "An image"} didn’t upload. Retry or remove it to send.`
      : imageDrafts.length && !sendableBotMessage(draft)
        ? "Add a message to send with the images."
        : null;
  const editBlocked = editBlockedRequestId
    ? state.pending.find(
        (pending) => pending.requestId === editBlockedRequestId && pending.status === "failed",
      )
    : undefined;
  const editOver = editBlocked ? imagesOverLimit(imageDrafts, editBlocked) : 0;
  const editError =
    editOver > 0
      ? `A message can have up to ${BOT_MESSAGE_MAX_IMAGES} images. Remove ${editOver} ${editOver === 1 ? "image" : "images"} here to edit the message that wasn’t sent.`
      : null;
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
  // The reply being written, where its answer will go (`botReplyStreamView`).
  const stream = botReplyStreamView(state);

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

  const liveAt = liveTurn?.queuedAt ?? null;
  const streamTurnId = stream?.turnId ?? null;
  const streamAt = streamTurnId ? (turns[streamTurnId]?.queuedAt ?? null) : null;
  const items = useMemo(
    () =>
      buildBotThreadLayout({
        rows,
        liveTurnId,
        liveAt,
        streamTurnId,
        streamAt,
        dayOf: (iso) => botDayOf(iso, hydrated),
      }),
    [rows, liveTurnId, liveAt, streamTurnId, streamAt, hydrated],
  );

  // What still waits for the member: the tray above the composer, and which
  // event rows still offer their questions.
  const { cards, sessionStates } = state;
  const { waiting, openEventKeys } = useMemo(() => {
    const input = { rows, cards, closed: composerDisabled, now, sessions: sessionStates };
    return { waiting: botWaitingItems(input), openEventKeys: botOpenEventKeys(input) };
  }, [rows, cards, composerDisabled, now, sessionStates]);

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

  useBotThreadWheel(scrollRef);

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

  function send(text: string, images: BotSentImage[] = []) {
    scrollToEndRef.current = true;
    if (images.length) onSend(text, undefined, images);
    else onSend(text);
  }

  function updateImage(clientId: string, change: Partial<BotImageDraft>) {
    setImageDrafts((current) =>
      current.map((draft) => (draft.clientId === clientId ? { ...draft, ...change } : draft)),
    );
  }

  async function uploadImage(clientId: string, file: File) {
    const uploads = imageUploadsRef.current;
    if (!uploads) return;
    const result = await uploads.upload(file);
    // Removed while it uploaded: drop the upload too.
    if (!imageDraftsRef.current.some((draft) => draft.clientId === clientId)) {
      if (result.ok) uploads.remove(result.image.id);
      return;
    }
    if (result.ok) {
      updateImage(clientId, { status: "ready", image: result.image, error: undefined });
    } else {
      updateImage(clientId, { status: "error", error: result.error });
    }
  }

  function addImages(files: File[]) {
    if (!imageUploads || composerDisabled) return;
    const checked = checkBotImageFiles(files, imageDraftsRef.current.length);
    setImageError(checked.error);
    if (!checked.accepted.length) return;
    const added = checked.accepted.map((file): BotImageDraft => {
      const previewUrl = URL.createObjectURL(file);
      previewUrlsRef.current.add(previewUrl);
      return {
        clientId: crypto.randomUUID(),
        file,
        fileName: file.name || "image",
        previewUrl,
        sizeBytes: file.size,
        status: "uploading",
      };
    });
    imageDraftsRef.current = [...imageDraftsRef.current, ...added];
    setImageDrafts(imageDraftsRef.current);
    for (const draft of added) void uploadImage(draft.clientId, draft.file!);
  }

  function removeImage(clientId: string) {
    const draft = imageDraftsRef.current.find((item) => item.clientId === clientId);
    if (!draft) return;
    if (draft.image) imageUploads?.remove(draft.image.id);
    imageDraftsRef.current = imageDraftsRef.current.filter((item) => item.clientId !== clientId);
    setImageDrafts(imageDraftsRef.current);
    setImageError(null);
  }

  function retryImage(clientId: string) {
    const draft = imageDraftsRef.current.find((item) => item.clientId === clientId);
    if (!draft?.file || draft.status !== "error") return;
    updateImage(clientId, { status: "uploading", error: undefined });
    void uploadImage(clientId, draft.file);
  }

  function submit() {
    if (composerDisabled || dictationBusy) return;
    if (overLimit) {
      setDraftError(
        `Shorten your message by ${(length - BOT_MESSAGE_MAX_CHARACTERS).toLocaleString("en-US")} characters to send it.`,
      );
      return;
    }
    if (!botImagesSettled(imageDrafts)) return;
    const text = sendableBotMessage(draft);
    if (!text) return;
    send(
      text,
      imageDrafts.flatMap((image) =>
        image.image ? [{ ...image.image, previewUrl: image.previewUrl }] : [],
      ),
    );
    setDraft("");
    setDraftError(null);
    // The sent message keeps showing the previews until the server confirms it.
    imageDraftsRef.current = [];
    setImageDrafts([]);
    setImageError(null);
    setEditBlockedRequestId(null);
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
      // Its images come back to the composer, still uploaded. When they don't
      // all fit beside the images already there, nothing moves: the failed
      // message stays, so no image is dropped without the member seeing it.
      if (imagesOverLimit(imageDraftsRef.current, pending) > 0) {
        setImageError(null);
        setEditBlockedRequestId(pending.requestId);
        focusComposer();
        return;
      }
      setEditBlockedRequestId(null);
      // Keep both texts when a draft is already being written.
      updateDraft(draft.trim() ? `${draft.replace(/\s+$/u, "")}\n\n${pending.text}` : pending.text);
      const restored = (pending.images ?? [])
        .filter((image) => !imageDraftsRef.current.some((draft) => draft.image?.id === image.id))
        .map(
          (image): BotImageDraft => ({
            clientId: crypto.randomUUID(),
            fileName: image.fileName,
            image,
            previewUrl: image.previewUrl ?? botImageApiPath(state.bot.id, image.id),
            sizeBytes: image.sizeBytes,
            status: "ready",
          }),
        );
      if (restored.length) {
        imageDraftsRef.current = [...imageDraftsRef.current, ...restored];
        setImageDrafts(imageDraftsRef.current);
      }
      focusComposer();
    }
    onDismissPending(pending.requestId);
  }

  function retryPending(pending: PendingBotMessage) {
    scrollToEndRef.current = true;
    // Retrying answers the Edit warning: it is not shown again if this send fails too.
    if (pending.requestId === editBlockedRequestId) setEditBlockedRequestId(null);
    if (pending.images?.length) onSend(pending.text, pending.requestId, pending.images);
    else onSend(pending.text, pending.requestId);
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

  /** A tray chip: bring its card or event into view and put focus on it. */
  function goToWaiting(key: string) {
    const target = Array.from(
      scrollRef.current?.querySelectorAll<HTMLElement>("[data-bot-waiting-target]") ?? [],
    ).find((element) => element.dataset.botWaitingTarget === key);
    if (!target) return;
    const motion = typeof window.matchMedia === "function" && allowsMotion();
    target.scrollIntoView({ block: "center", behavior: motion ? "smooth" : "auto" });
    target.focus({ preventScroll: true });
    if (motion && typeof target.animate === "function") {
      target.animate(
        [
          { boxShadow: "0 0 0 3px var(--accent-soft), 0 0 0 4px var(--accent)", offset: 0 },
          { boxShadow: "0 0 0 3px var(--accent-soft), 0 0 0 4px var(--accent)", offset: 0.4 },
          { boxShadow: "0 0 0 0 transparent", offset: 1 },
        ],
        // `MOTION_EASING.out`, written out: importing the token would add an
        // export to the motion module every route's shared chunk carries.
        { duration: 1100, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
      );
    }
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

  const askFromRow = useLatestCallback((text: string) => send(text));
  const editFromRow = useLatestCallback(editPending);
  const retryFromRow = useLatestCallback(retryPending);
  const confirmCard = useLatestCallback(onConfirmCard);
  const dismissCard = useLatestCallback(onDismissCard);
  const retryCardRecord = useLatestCallback(onRetryCardRecord);
  const forgetNote = useLatestCallback(onForgetNote);
  const retryTurn = useLatestCallback(onRetryTurn);
  const canForgetNotes = Boolean(onForgetNote) && !notesClosed;
  const canRetryTurns = Boolean(onRetryTurn);
  const { createdSessions, notes, retries } = state;
  const rowContext = useMemo(
    (): RowContext => ({
      botName,
      canManageWorkspace,
      cardsClosed: composerDisabled,
      cardEdits,
      cardStates: cards,
      createdSessions,
      forgottenNoteIds,
      initialNow,
      integrationsHref,
      spendSettingsHref,
      noteStates: notes,
      now,
      onConfirmCard: confirmCard,
      onDismissCard: dismissCard,
      onEditCard: editCard,
      onForgetNote: canForgetNotes ? forgetNote : undefined,
      onRetryCardRecord: retryCardRecord,
      onRetryTurn: canRetryTurns ? retryTurn : undefined,
      retries,
      retriedTurnIds,
      retryableTurnId,
      toolStepsOpen,
    }),
    [
      botName,
      canForgetNotes,
      canManageWorkspace,
      canRetryTurns,
      cardEdits,
      cards,
      composerDisabled,
      confirmCard,
      createdSessions,
      dismissCard,
      editCard,
      forgetNote,
      forgottenNoteIds,
      initialNow,
      integrationsHref,
      notes,
      now,
      retriedTurnIds,
      retries,
      retryableTurnId,
      retryCardRecord,
      retryTurn,
      spendSettingsHref,
      toolStepsOpen,
    ],
  );

  return (
    <section aria-labelledby={titleId} className={cn("flex min-h-0 flex-col", className)}>
      {/* A container, so the "Private to you" label gives way when the column is narrow:
          on a phone, or beside the docked Details panel. */}
      <div className={cn(COLUMN, "shrink-0")}>
        <header
          className="@container flex min-h-16 shrink-0 items-center gap-3 border-b border-border py-2.5 max-sm:min-h-14 max-sm:gap-2.5 max-sm:py-2"
          data-bot-header=""
        >
          {/* A fixed box, so nothing moves while the mascot draws. */}
          <span className="flex shrink-0" data-bot-header-avatar={mood} {...WALLIE_POKE_HOST}>
            <WallieAvatar
              className="max-sm:h-[27.6px]! max-sm:w-9!"
              color={state.bot.color}
              group={state.bot.id}
              look={state.bot.look}
              mood={mood}
              motionKey={`bot-${state.bot.id}`}
              size={48}
            />
          </span>
          {/* The full name and job on hover when either is cut short; both are whole in the text. */}
          <Tooltip
            content={
              <span className="block max-w-80 whitespace-pre-line">
                <span className="font-semibold">{botName}</span>
                {"\n"}
                {job}
              </span>
            }
            disabled={!clipped}
          >
            <div
              className="grid min-w-0 flex-1"
              data-bot-header-title=""
              onPointerEnter={(event) => {
                const lines = event.currentTarget.querySelectorAll<HTMLElement>("[data-bot-clip]");
                setClipped(Array.from(lines).some((line) => line.scrollWidth > line.clientWidth));
              }}
            >
              <h1
                className="flex min-w-0 items-center gap-2 text-base leading-[22px] font-bold tracking-[-0.02em] text-foreground"
                id={titleId}
              >
                <span className="truncate" data-bot-clip="">
                  {botName}
                </span>
                {archived ? (
                  <span
                    className="shrink-0 rounded-full border border-border-strong type-annotation px-2 leading-[18px] font-medium tracking-normal text-muted"
                    data-bot-archived-tag=""
                  >
                    Archived
                  </span>
                ) : null}
              </h1>
              <p
                className="truncate text-xs leading-[18px] text-muted"
                data-bot-clip=""
                data-bot-job=""
              >
                {jobLine}
              </p>
            </div>
          </Tooltip>
          <Tooltip content={BOT_PRIVATE_NOTE}>
            <span
              className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-content px-1 text-xs whitespace-nowrap text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
              data-bot-private=""
              // A tab stop, so the explanation is reachable from the keyboard too.
              tabIndex={0}
            >
              <LockIcon className="size-3.5" />
              <span className="@max-md:sr-only">Private to you</span>
              <span className="sr-only">. {BOT_PRIVATE_NOTE}</span>
            </span>
          </Tooltip>
          {onToggleDetails ? (
            <Button
              aria-expanded={detailsOpen}
              aria-label={`${botName} details`}
              className="ui-button min-h-8 shrink-0 gap-1.5 px-2.5 py-1 text-xs aria-expanded:border-border-strong aria-expanded:bg-control-muted max-sm:min-h-9"
              data-bot-details-trigger=""
              onClick={onToggleDetails}
              type="button"
            >
              <PanelIcon />
              Details
            </Button>
          ) : null}
        </header>
      </div>

      <div className="@container/pane relative flex min-h-0 flex-1 flex-col">
        {/* A tab stop: the keyboard scrolls the conversation from here, and
            while focus is in it each of the member's messages shows its time.
            It spans the page, so its scrollbar is the page's, and is positioned,
            so visually hidden text in it cannot stretch the page. Where the
            margins can hold it, a scrollbar's width is kept on both sides, so
            the messages stay in line with the header and composer. */}
        <div
          aria-label={`${botName} conversation`}
          className="group/thread relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pt-6 pb-5 @min-[50rem]/pane:[scrollbar-gutter:stable_both-edges] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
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
          <div className={cn(COLUMN, "mt-auto", empty && "mb-auto")} ref={contentRef}>
            {state.hasOlder ? (
              <div className="mb-4 flex flex-wrap items-center justify-center gap-2">
                <Button
                  className="ui-button min-h-9 text-xs"
                  disabled={olderStatus === "loading"}
                  onClick={loadOlder}
                  type="button"
                >
                  {olderStatus === "loading"
                    ? "Loading earlier messages…"
                    : "Load earlier messages"}
                </Button>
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
                <BotRowContext value={rowContext}>
                  {items.map((item, index) => (
                    <BotThreadItemView
                      bot={state.bot}
                      className={
                        index === 0
                          ? undefined
                          : item.kind === "day"
                            ? "mt-7"
                            : item.kind === "event"
                              ? items[index - 1]?.kind === "event"
                                ? "mt-1"
                                : "mt-2.5"
                              : "mt-[18px]"
                      }
                      disabled={composerDisabled}
                      hydrated={hydrated}
                      item={item}
                      key={item.key}
                      liveLabel={item.kind === "bot" && item.live ? liveLabel : null}
                      now={item.kind === "day" ? now : null}
                      onAsk={askFromRow}
                      onEdit={editFromRow}
                      onRetry={retryFromRow}
                      stopping={item.kind === "bot" && item.live && stopPending}
                      streamText={
                        item.kind === "bot" && item.streaming ? (stream?.text ?? null) : null
                      }
                      toolStepsOpen={toolStepsOpen}
                      waiting={item.kind === "event" && openEventKeys.has(item.key)}
                    />
                  ))}
                </BotRowContext>
              </ol>
            )}
          </div>
        </div>
        {pinned || empty ? null : (
          <div
            className={cn(
              COLUMN,
              "pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-end",
            )}
          >
            <Button
              aria-label={newBelow ? `${newBelow} new, jump to latest` : "Jump to latest"}
              className="ui-button pointer-events-auto relative size-8 p-0 shadow-[var(--shadow-elevated)] motion-safe:animate-[wallie-popover-enter_160ms_cubic-bezier(.16,1,.3,1)_both] max-sm:me-1"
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
            </Button>
          </div>
        )}
      </div>

      <div className={cn(COLUMN, "shrink-0 pb-3 sm:pb-6")}>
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
                : `${botName} is archived. You can read this conversation, but not send new messages. Unarchive it from Details or from Archived bots in Settings to talk again.`}
            </p>
            {onUnarchive ? (
              <Button
                className="ui-button inline-flex min-h-9 items-center gap-2"
                disabled={unarchive.pending}
                onClick={() => void unarchiveBot()}
                type="button"
              >
                {unarchive.pending ? <Spinner /> : null}
                {unarchive.pending ? "Unarchiving…" : "Unarchive"}
              </Button>
            ) : null}
            {unarchive.error ? (
              <p className="w-full text-xs text-danger" role="alert">
                {unarchive.error}
              </p>
            ) : null}
          </div>
        ) : (
          <>
            <BotWaitingTray items={waiting} onGo={goToWaiting} />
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
              images={
                imageUploads
                  ? {
                      drafts: imageDrafts,
                      error: imageError ?? editError,
                      hint: imageHint,
                      onFiles: addImages,
                      onRemove: removeImage,
                      onRetry: retryImage,
                    }
                  : undefined
              }
              sendable={Boolean(sendableBotMessage(draft)) && botImagesSettled(imageDrafts)}
              stop={{
                offered: Boolean(stoppableTurnId),
                pending: stopPending && Boolean(onStop),
                error: stopError,
                onStop: () => onStop?.(),
              }}
              textareaRef={textareaRef}
            />
          </>
        )}
      </div>
    </section>
  );
}

/**
 * One item of the thread. Memoized on the data it shows (`sameBotThreadData`):
 * a key typed in the composer renders none of them, a streamed piece of a
 * reply only the one it lands in, and a new message only what it adds or
 * changes. Cards, notices and outcomes read the rest from `BotRowContext`.
 */
const BotThreadItemView = memo(function BotThreadItemView({
  bot,
  className,
  disabled,
  hydrated,
  item,
  liveLabel,
  now,
  onAsk,
  onEdit,
  onRetry,
  stopping,
  streamText,
  toolStepsOpen,
  waiting,
}: {
  bot: BotThreadState["bot"];
  className?: string;
  disabled: boolean;
  hydrated: boolean;
  item: BotThreadItem;
  /** For the working group; null elsewhere, so a new label renders only that one. */
  liveLabel: string | null;
  /** For a day line ("Today"); null elsewhere, so the clock renders only those. */
  now: number | null;
  onAsk: (text: string) => void;
  onEdit: (pending: PendingBotMessage) => void;
  onRetry: (pending: PendingBotMessage) => void;
  stopping: boolean;
  streamText: string | null;
  toolStepsOpen: boolean;
  waiting: boolean;
}) {
  return (
    <li className={cn("min-w-0", className)}>
      {item.kind === "day" ? (
        <BotDayLine at={item.at} hydrated={hydrated} now={now ?? 0} />
      ) : item.kind === "member" ? (
        <BotMemberRow
          botId={bot.id}
          disabled={disabled}
          hydrated={hydrated}
          onEdit={onEdit}
          onRetry={onRetry}
          row={item.row}
        />
      ) : item.kind === "bot" ? (
        <BotMessageGroup
          bot={bot}
          hydrated={hydrated}
          item={item}
          liveLabel={liveLabel ?? ""}
          renderRow={renderThreadRow}
          stopping={stopping}
          streamText={streamText}
          toolStepsOpen={toolStepsOpen}
        />
      ) : item.row.type === "message" && item.row.message.view === "session_event" ? (
        <BotSessionEventRow
          at={item.row.message.createdAt}
          botName={bot.name}
          event={item.row.message.event}
          hydrated={hydrated}
          onAsk={disabled ? undefined : onAsk}
          rowKey={item.key}
          waiting={waiting}
        />
      ) : (
        <div className={BOT_ROW_GRID}>
          <span aria-hidden="true" />
          <div className="min-w-0">{renderThreadRow(item.row)}</div>
        </div>
      )}
    </li>
  );
}, sameBotThreadData);

type RowProps = {
  botName: string;
  canManageWorkspace: boolean;
  /** The bot is archived or unreachable: cards can no longer be resolved. */
  cardsClosed: boolean;
  /** The member's edits of cards' drafted text, by card message id. */
  cardEdits: Record<string, string>;
  cardStates: Record<string, BotCardLocalState>;
  /** Sessions this tab started from new-session cards, by card message id. */
  createdSessions: Record<string, string>;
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
  onEditCard: (messageId: string, value: string | null) => void;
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

/** What cards, notices and outcomes show beside their own row: the same for the whole thread. */
type RowContext = Omit<RowProps, "row">;

const BotRowContext = createContext<RowContext | null>(null);

function renderThreadRow(row: BotThreadRow) {
  return <BotThreadRowView row={row} />;
}

function BotThreadRowView({ row }: { row: BotThreadRow }) {
  const props: RowProps = { ...useContext(BotRowContext)!, row };
  switch (row.type) {
    case "message":
      return <BotMessageView {...props} message={row.message} />;
    case "tools":
      return <BotActivity defaultOpen={props.toolStepsOpen} steps={row.steps} />;
    case "card":
      return (
        <BotCardView
          botName={props.botName}
          closed={props.cardsClosed}
          createdPath={props.createdSessions[row.message.id] ?? row.resolution?.sessionPath ?? null}
          edit={props.cardEdits[row.message.id]}
          local={props.cardStates[row.message.id]}
          message={row.message}
          now={props.now}
          onConfirm={props.onConfirmCard}
          onDismiss={props.onDismissCard}
          onEdit={props.onEditCard}
          onRetryRecord={props.onRetryCardRecord}
          resolution={row.resolution}
          rowKey={row.key}
        />
      );
    case "turn-outcome":
      return <BotTurnOutcome {...props} outcome={row.outcome} turn={row.turn} />;
    // The member's messages, sent or not, are `BotMemberRow`s.
    case "pending":
      return null;
  }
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
        <div className="rounded-content border border-(--panel-edge) bg-panel px-3 py-2 text-sm text-muted">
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
    // Session events are rows of their own (`BotSessionEventRow`).
    case "session_event":
      return null;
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
        className="rounded-content border border-warning/25 bg-warning-soft px-3 py-2.5 text-sm text-foreground"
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
        className="rounded-content border border-warning/25 bg-warning-soft px-3 py-2.5 text-sm text-foreground"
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
        stopped ? "border-(--panel-edge) bg-panel" : "border-danger/25 bg-danger-soft",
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
        <Button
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
        </Button>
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

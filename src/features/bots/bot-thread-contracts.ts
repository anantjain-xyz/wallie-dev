import type { SanitizedMarkdownHtml } from "@/components/shared/markdown-content";

import type { BotColor, BotLook } from "@/lib/bots/appearance";
import type { BotMessageImage } from "@/lib/bots/image-contracts";
import type {
  BotBrief,
  BotCard,
  BotCardResolution,
  BotMemoryNotice,
  BotNotice,
  BotSessionEventNotice,
  BotSessionStart,
  BotToolStep,
} from "@/lib/bots/message-payload";

/** `post_bot_message` accepts 1–16,000 characters (Postgres `length`, so code points). */
export const BOT_MESSAGE_MAX_CHARACTERS = 16_000;
/** Messages per page when opening the thread or loading older history. */
export const BOT_THREAD_PAGE_SIZE = 50;
/** Messages per catch-up read; the client keeps reading while more are newer. */
export const BOT_THREAD_NEWER_PAGE_SIZE = 100;
/** Turns a catch-up read may ask to have refreshed by id. */
export const BOT_THREAD_MAX_REFRESHED_TURNS = 8;
/** Sessions a read may report the review state of (`BotSessionReviewState`). */
export const BOT_THREAD_MAX_REFRESHED_SESSIONS = 20;

export type BotSummary = {
  id: string;
  name: string;
  status: "active" | "archived";
  /** The member's default bot, "Wallie": it keeps its name, look and colour and cannot be archived. */
  isDefault: boolean;
  /** What the owner set the bot up for; empty when they said nothing. May span lines. */
  job: string;
  look: BotLook;
  color: BotColor;
};

type BotThreadMessageBase = {
  id: string;
  sequence: number;
  requestId: string;
  turnId: string | null;
  createdAt: string;
};

/**
 * One `bot_messages` row as the chat shows it. Only the bot's own `message`
 * carries HTML, from the server's canonical Markdown renderer; everything else
 * is plain text the browser renders as text.
 */
export type BotThreadMessage = BotThreadMessageBase &
  /** `images`: what the member attached, in order; absent when none. */
  (| { view: "user"; text: string; images?: BotMessageImage[] }
    /**
     * `brief`: the bot wrote this on its own about a session event (see
     * docs/architecture/bots.md, "Briefs"), not as an answer; null otherwise.
     */
    | { view: "bot"; html: SanitizedMarkdownHtml; brief?: BotBrief | null }
    | { view: "tool_step"; step: BotToolStep }
    | { view: "notice"; notice: BotNotice; text: string }
    | { view: "card"; card: BotCard }
    /** A session-event notice: a session the owner can act on changed. */
    | { view: "session_event"; event: BotSessionEventNotice }
    /**
     * A note saved to or forgotten from the bot's memory. `memory.note` is
     * plain text: never render it as Markdown or HTML.
     */
    | { view: "memory"; memory: BotMemoryNotice }
    /** A session the bot started because the member asked: a result, nothing to confirm. */
    | { view: "session_started"; start: BotSessionStart }
    /** A `card_resolved` notice: it settles its card and is never a row of its own. */
    | { view: "card_resolution"; resolution: BotCardResolution }
  );

export type BotTurnStatus = "queued" | "running" | "succeeded" | "failed" | "canceled";

export type BotTurnView = {
  id: string;
  status: BotTurnStatus;
  errorCode: string | null;
  errorDetail: string | null;
  /** Turns of a bot run in this order; the newest failed turn is the one Try again offers. */
  queuedAt: string;
  /** The failed turn this turn retries (Try again), or null. */
  retryOfTurnId: string | null;
  /**
   * The session-event notice a brief turn writes about; null or absent for a
   * turn that answers the member. A brief turn never offers Try again and its
   * failure is not shown.
   */
  briefOfMessageId?: string | null;
  updatedAt: string;
};

/**
 * What a session is waiting on now, as the member can read it through RLS, so
 * a `review_ready` or `clarification_asked` notice stops waiting once the
 * member (or anyone) acted on the session elsewhere.
 */
export type BotSessionReviewState = {
  sessionId: string;
  /**
   * The artifact awaiting review: set only while the session is unarchived,
   * `awaiting_review` and has a current artifact. Null otherwise, including a
   * session the member can no longer read.
   */
  reviewArtifactId: string | null;
  /** Its clarifications still `pending`. */
  pendingClarificationIds: string[];
};

/**
 * A window of the thread. `latest` and `before` reads set `hasOlder`; `after`
 * reads set `hasMoreNewer` while another catch-up page is waiting.
 */
export type BotThreadPage = {
  bot: BotSummary;
  messages: BotThreadMessage[];
  turns: BotTurnView[];
  hasOlder: boolean;
  hasMoreNewer: boolean;
  /**
   * The live review state of sessions the page's recent notices (and an
   * `after` read's `sessionIds`) are about. Absent when it could not be read:
   * the thread then judges notices from its own rows alone.
   */
  sessionStates?: BotSessionReviewState[];
};

/**
 * `after` reads may name turns the reader still holds as queued or running, so
 * their current state comes back even when no returned message points at them,
 * and sessions whose notices still wait, so their review state comes back too.
 */
export type BotThreadWindow =
  | { direction: "latest" }
  | { direction: "before"; sequence: number }
  | {
      direction: "after";
      sequence: number;
      turnIds?: readonly string[];
      sessionIds?: readonly string[];
    };

export function botMessagesApiPath(
  botId: string,
  window: BotThreadWindow = { direction: "latest" },
) {
  const path = `/api/bots/${encodeURIComponent(botId)}/messages`;
  if (window.direction === "latest") return path;
  const search = new URLSearchParams({ [window.direction]: String(window.sequence) });
  if (window.direction === "after" && window.turnIds?.length) {
    search.set("turns", window.turnIds.slice(0, BOT_THREAD_MAX_REFRESHED_TURNS).join(","));
  }
  if (window.direction === "after" && window.sessionIds?.length) {
    search.set("sessions", window.sessionIds.slice(0, BOT_THREAD_MAX_REFRESHED_SESSIONS).join(","));
  }
  return `${path}?${search}`;
}

export function botReadApiPath(botId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/read`;
}

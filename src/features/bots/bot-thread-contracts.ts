import type { SanitizedMarkdownHtml } from "@/components/shared/markdown-content";

import type { BotNotice, BotToolStep } from "./bot-message-payload";

/** `post_bot_message` accepts 1–16,000 characters (Postgres `length`, so code points). */
export const BOT_MESSAGE_MAX_CHARACTERS = 16_000;
/** Messages per page when opening the thread or loading older history. */
export const BOT_THREAD_PAGE_SIZE = 50;
/** Messages per catch-up read; the client keeps reading while more are newer. */
export const BOT_THREAD_NEWER_PAGE_SIZE = 100;

export type BotSummary = {
  id: string;
  name: string;
  status: "active" | "archived";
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
  (
    | { view: "user"; text: string }
    | { view: "bot"; html: SanitizedMarkdownHtml }
    | { view: "tool_step"; step: BotToolStep }
    | { view: "notice"; notice: BotNotice; text: string }
    | { view: "card"; text: string }
  );

export type BotTurnStatus = "queued" | "running" | "succeeded" | "failed" | "canceled";

export type BotTurnView = {
  id: string;
  status: BotTurnStatus;
  errorCode: string | null;
  errorDetail: string | null;
  updatedAt: string;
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
};

export type BotThreadWindow =
  | { direction: "latest" }
  | { direction: "before" | "after"; sequence: number };

export function botMessagesApiPath(
  botId: string,
  window: BotThreadWindow = { direction: "latest" },
) {
  const path = `/api/bots/${encodeURIComponent(botId)}/messages`;
  return window.direction === "latest"
    ? path
    : `${path}?${new URLSearchParams({ [window.direction]: String(window.sequence) })}`;
}

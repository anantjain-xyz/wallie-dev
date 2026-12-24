import "server-only";

import { renderConversationMarkdown } from "@/components/shared/markdown-content.server";
import type { Tables } from "@/lib/supabase/database.types";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

import { DEFAULT_BOT_COLOR, DEFAULT_BOT_LOOK, isBotColor, isBotLook } from "@/lib/bots/appearance";
import { parseBotMessageImages } from "@/lib/bots/image-contracts";
import {
  parseBotBrief,
  parseBotCard,
  parseBotCardResolution,
  parseBotMemoryNotice,
  parseBotNotice,
  parseBotSessionEventNotice,
  parseBotToolStep,
} from "@/lib/bots/message-payload";
import {
  BOT_THREAD_NEWER_PAGE_SIZE,
  BOT_THREAD_PAGE_SIZE,
  type BotThreadMessage,
  type BotThreadPage,
  type BotThreadWindow,
  type BotTurnView,
} from "./bot-thread-contracts";

type RlsClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

const MESSAGE_COLUMNS =
  "id, sequence, request_id, author, kind, body_md, payload, turn_id, created_at";
// `authenticated` cannot read the worker's fencing columns, so name every column read.
const TURN_COLUMNS =
  "id, status, error_code, error_detail, queued_at, retry_of_turn_id, brief_of_message_id, updated_at";
/** Recent turns ride along with every read so a turn that ended without a message still shows. */
const RECENT_TURNS = 20;

/** The `bot_messages` columns the chat reads. */
export type BotMessageRow = Pick<
  Tables<"bot_messages">,
  | "id"
  | "sequence"
  | "request_id"
  | "author"
  | "kind"
  | "body_md"
  | "payload"
  | "turn_id"
  | "created_at"
>;
type TurnRow = Pick<
  Tables<"bot_turns">,
  | "id"
  | "status"
  | "error_code"
  | "error_detail"
  | "queued_at"
  | "retry_of_turn_id"
  | "brief_of_message_id"
  | "updated_at"
>;

export class BotThreadReadError extends Error {}

/** Server-side view of one message; the bot's Markdown is rendered and sanitized here. */
export function serializeBotMessage(row: BotMessageRow): BotThreadMessage {
  const base = {
    id: row.id,
    sequence: row.sequence,
    requestId: row.request_id,
    turnId: row.turn_id,
    createdAt: row.created_at,
  };
  if (row.author === "user") {
    const images = parseBotMessageImages(row.payload);
    return images.length
      ? { ...base, view: "user", text: row.body_md, images }
      : { ...base, view: "user", text: row.body_md };
  }
  switch (row.kind) {
    case "message":
      return row.author === "bot"
        ? {
            ...base,
            view: "bot",
            html: renderConversationMarkdown(row.body_md),
            brief: parseBotBrief(row.payload),
          }
        : { ...base, view: "notice", notice: parseBotNotice(row.payload), text: row.body_md };
    case "tool_step":
      return { ...base, view: "tool_step", step: parseBotToolStep(row.payload, row.body_md) };
    case "card":
      return { ...base, view: "card", card: parseBotCard(row.payload, row.body_md) };
    case "notice":
    default: {
      if (row.author === "system") {
        const resolution = parseBotCardResolution(row.payload);
        if (resolution) return { ...base, view: "card_resolution", resolution };
        const event = parseBotSessionEventNotice(row.payload, row.body_md);
        if (event) return { ...base, view: "session_event", event };
        const memory = parseBotMemoryNotice(row.payload);
        if (memory) return { ...base, view: "memory", memory };
      }
      return { ...base, view: "notice", notice: parseBotNotice(row.payload), text: row.body_md };
    }
  }
}

function serializeTurn(row: TurnRow): BotTurnView {
  return {
    id: row.id,
    status: row.status,
    errorCode: row.error_code,
    errorDetail: row.error_detail,
    queuedAt: row.queued_at,
    retryOfTurnId: row.retry_of_turn_id,
    briefOfMessageId: row.brief_of_message_id,
    updatedAt: row.updated_at,
  };
}

/**
 * Reads one window of a bot's thread through RLS: the latest page, the page
 * before a sequence, or the messages after one. Null when the viewer cannot
 * read the bot. Messages come back oldest first.
 */
export async function readBotThread({
  supabase,
  botId,
  window,
  workspaceId,
}: {
  supabase: RlsClient;
  botId: string;
  window: BotThreadWindow;
  /** When given, a bot in any other workspace reads as missing. */
  workspaceId?: string;
}): Promise<BotThreadPage | null> {
  const newer = window.direction === "after";
  const limit = newer ? BOT_THREAD_NEWER_PAGE_SIZE : BOT_THREAD_PAGE_SIZE;
  let messageQuery = supabase
    .from("bot_messages")
    .select(MESSAGE_COLUMNS)
    .eq("bot_id", botId)
    .order("sequence", { ascending: newer })
    .limit(limit + 1);
  if (window.direction === "before") messageQuery = messageQuery.lt("sequence", window.sequence);
  if (window.direction === "after") messageQuery = messageQuery.gt("sequence", window.sequence);

  let botQuery = supabase
    .from("bots")
    .select("id, name, status, is_default, job, look, color")
    .eq("id", botId);
  if (workspaceId !== undefined) botQuery = botQuery.eq("workspace_id", workspaceId);

  const [bot, messages, recentTurns] = await Promise.all([
    botQuery.maybeSingle(),
    messageQuery,
    supabase
      .from("bot_turns")
      .select(TURN_COLUMNS)
      .eq("bot_id", botId)
      .order("queued_at", { ascending: false })
      .limit(RECENT_TURNS),
  ]);
  if (bot.error || messages.error || recentTurns.error) {
    throw new BotThreadReadError("Could not read the bot thread.");
  }
  if (!bot.data) return null;

  const rows = messages.data.slice(0, limit);
  if (!newer) rows.reverse();
  const known = new Set(recentTurns.data.map(({ id }) => id));
  // Turns the page's messages point at, and turns the reader asked to have
  // refreshed: one it still holds as running may have ended long ago.
  const wanted = [
    ...rows.flatMap(({ turn_id }) => (turn_id ? [turn_id] : [])),
    ...(window.direction === "after" ? (window.turnIds ?? []) : []),
  ];
  const missing = [...new Set(wanted.filter((id) => !known.has(id)))];
  let turns = recentTurns.data;
  if (missing.length) {
    const older = await supabase
      .from("bot_turns")
      .select(TURN_COLUMNS)
      .eq("bot_id", botId)
      .in("id", missing);
    if (older.error) throw new BotThreadReadError("Could not read the bot thread.");
    turns = [...turns, ...older.data];
  }

  return {
    bot: {
      id: bot.data.id,
      name: bot.data.name,
      status: bot.data.status,
      isDefault: bot.data.is_default,
      job: bot.data.job,
      // The column checks allow only known keys; a newer key reads as the default.
      look: isBotLook(bot.data.look) ? bot.data.look : DEFAULT_BOT_LOOK,
      color: isBotColor(bot.data.color) ? bot.data.color : DEFAULT_BOT_COLOR,
    },
    messages: rows.map(serializeBotMessage),
    turns: turns.map(serializeTurn),
    hasOlder: !newer && messages.data.length > limit,
    hasMoreNewer: newer && messages.data.length > limit,
  };
}

import "server-only";

import { z } from "zod";

import { BOT_NOTE_LIMITS, botNoteProblem } from "@/lib/bots/contracts";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import {
  BOT_MEMORY_ERROR_STATUS,
  type BotNoteDeleted,
  type BotMemoryErrorCode,
  type BotNotesPayload,
} from "./bot-memory-contracts";
import { serializeBotMessage, type BotMessageRow } from "./bot-thread.server";

type RlsClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export class BotMemoryReadError extends Error {}

/**
 * The viewer's bot's notes through RLS, newest first. Null when the viewer
 * cannot read the bot: `bot_notes` is readable only by the bot's owner, so an
 * empty list alone cannot tell a bot with no notes from someone else's bot.
 */
export async function readBotNotes(
  supabase: RlsClient,
  botId: string,
): Promise<BotNotesPayload | null> {
  const [bot, notes] = await Promise.all([
    supabase.from("bots").select("id").eq("id", botId).maybeSingle(),
    supabase
      .from("bot_notes")
      .select("id, body, created_at")
      .eq("bot_id", botId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(BOT_NOTE_LIMITS.perBot),
  ]);
  if (bot.error || notes.error) throw new BotMemoryReadError("Could not read the bot's notes.");
  if (!bot.data) return null;
  return {
    notes: notes.data
      // The table's check keeps every stored body valid; skip anything else.
      .filter(({ body }) => botNoteProblem(body) === null)
      .map(({ id, body, created_at }) => ({ id, text: body, savedAt: created_at })),
    limit: BOT_NOTE_LIMITS.perBot,
  };
}

const messageRowSchema = z
  .object({
    id: z.string().uuid(),
    sequence: z.number().int().positive(),
    request_id: z.string().uuid(),
    turn_id: z.string().uuid().nullable(),
    author: z.enum(["user", "bot", "system"]),
    kind: z.enum(["message", "tool_step", "card", "notice"]),
    body_md: z.string(),
    payload: z.unknown(),
    created_at: z.string(),
  })
  .passthrough();

const deletedSchema = z.union([
  z.object({ status: z.literal("not_found") }).passthrough(),
  z.object({ status: z.literal("forgotten"), message: messageRowSchema }).passthrough(),
]);

/** Reads `delete_bot_note`'s answer; null when it is not one of its shapes. */
export function parseBotNoteDeleted(data: unknown): BotNoteDeleted | null {
  const parsed = deletedSchema.safeParse(data);
  if (!parsed.success) return null;
  if (parsed.data.status === "not_found") return { status: "not_found", message: null };
  return {
    status: "forgotten",
    message: serializeBotMessage(parsed.data.message as BotMessageRow),
  };
}

const MESSAGES = {
  not_found: "Bot or note not found.",
  invalid_request: "Invalid request.",
  unauthenticated: "Unauthorized.",
  rate_limited: "Too many requests.",
  network: "Network error.",
  server: "Could not reach the bot's memory.",
} as const satisfies Record<BotMemoryErrorCode, string>;

export const BOT_NOTES_HEADERS = { "Cache-Control": "private, no-store" } as const;

export function botNotesFailure(code: BotMemoryErrorCode) {
  return Response.json(
    { code, error: MESSAGES[code] },
    { status: BOT_MEMORY_ERROR_STATUS[code] || 500, headers: BOT_NOTES_HEADERS },
  );
}

/** The signed-in viewer's RLS client, after the `botNotes` rate limit. */
export async function authorizeBotNotes() {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return { ok: false, response: botNotesFailure("unauthenticated") } as const;
  const gated = await enforceRateLimit("botNotes", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", BOT_NOTES_HEADERS["Cache-Control"]);
    return { ok: false, response: gated.response } as const;
  }
  return { ok: true, supabase } as const;
}

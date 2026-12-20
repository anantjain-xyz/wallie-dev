import "server-only";

import { z } from "zod";

import { botThreadSummaryProblem } from "@/lib/bots/contracts";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import {
  BOT_THREAD_SUMMARY_ERROR_STATUS,
  type BotThreadSummaryCleared,
  type BotThreadSummaryErrorCode,
  type BotThreadSummaryPayload,
} from "./bot-summary-contracts";

type RlsClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export class BotThreadSummaryReadError extends Error {}

/**
 * The viewer's bot's thread summary through RLS. Null when the viewer cannot
 * read the bot: `bot_thread_summaries` is readable only by the bot's owner,
 * so a missing row alone cannot tell a bot without a summary from someone
 * else's bot. Also reads when the newest covered message was posted.
 */
export async function readBotThreadSummary(
  supabase: RlsClient,
  botId: string,
): Promise<BotThreadSummaryPayload | null> {
  const [bot, stored] = await Promise.all([
    supabase.from("bots").select("id").eq("id", botId).maybeSingle(),
    supabase
      .from("bot_thread_summaries")
      .select("body, covers_through_sequence, written_at")
      .eq("bot_id", botId)
      .maybeSingle(),
  ]);
  if (bot.error || stored.error)
    throw new BotThreadSummaryReadError("Could not read the bot's summary.");
  if (!bot.data) return null;
  const row = stored.data;
  // The table's check keeps a stored summary valid; show nothing otherwise.
  if (!row?.body || !row.written_at || botThreadSummaryProblem(row.body) !== null)
    return { summary: null };
  const covered = await supabase
    .from("bot_messages")
    .select("created_at")
    .eq("bot_id", botId)
    .eq("sequence", row.covers_through_sequence)
    .maybeSingle();
  return {
    summary: {
      text: row.body,
      coversThroughSequence: row.covers_through_sequence,
      coversThroughAt: covered.error ? null : (covered.data?.created_at ?? null),
      writtenAt: row.written_at,
    },
  };
}

const clearedSchema = z.object({ status: z.enum(["cleared", "already_clear"]) }).passthrough();

/** Reads `clear_bot_thread_summary`'s answer; null when it is not one of its shapes. */
export function parseBotThreadSummaryCleared(data: unknown): BotThreadSummaryCleared | null {
  const parsed = clearedSchema.safeParse(data);
  return parsed.success ? { status: parsed.data.status } : null;
}

const MESSAGES = {
  not_found: "Bot not found.",
  invalid_request: "Invalid request.",
  unauthenticated: "Unauthorized.",
  rate_limited: "Too many requests.",
  network: "Network error.",
  server: "Could not reach the bot's summary.",
} as const satisfies Record<BotThreadSummaryErrorCode, string>;

export const BOT_THREAD_SUMMARY_HEADERS = { "Cache-Control": "private, no-store" } as const;

export function botThreadSummaryFailure(code: BotThreadSummaryErrorCode) {
  return Response.json(
    { code, error: MESSAGES[code] },
    { status: BOT_THREAD_SUMMARY_ERROR_STATUS[code] || 500, headers: BOT_THREAD_SUMMARY_HEADERS },
  );
}

/** The signed-in viewer's RLS client, after the `botSummary` rate limit. */
export async function authorizeBotThreadSummary() {
  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return { ok: false, response: botThreadSummaryFailure("unauthenticated") } as const;
  const gated = await enforceRateLimit("botSummary", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", BOT_THREAD_SUMMARY_HEADERS["Cache-Control"]);
    return { ok: false, response: gated.response } as const;
  }
  return { ok: true, supabase } as const;
}

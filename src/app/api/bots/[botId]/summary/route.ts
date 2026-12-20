import { z } from "zod";

import {
  authorizeBotThreadSummary,
  BOT_THREAD_SUMMARY_HEADERS,
  botThreadSummaryFailure,
  parseBotThreadSummaryCleared,
  readBotThreadSummary,
} from "@/features/bots/bot-summary.server";
import type { BotThreadSummaryErrorCode } from "@/features/bots/bot-summary-contracts";
import { readBoundedRequestBytes } from "@/lib/http/bounded-json-body";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string }> };

const paramsSchema = z.object({ botId: z.string().uuid() }).strict();

/** `clear_bot_thread_summary` SQLSTATEs. A bot the viewer does not own reads as missing. */
const DATABASE_CODES: Record<string, BotThreadSummaryErrorCode> = {
  "42501": "not_found",
  "22023": "invalid_request",
};

/**
 * The viewer's bot's thread summary, read through RLS:
 * `bot_thread_summaries` is readable only by the bot's owner, so another
 * member's bot reads as missing.
 */
export async function GET(_request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return botThreadSummaryFailure("not_found");
  const authorized = await authorizeBotThreadSummary();
  if (!authorized.ok) return authorized.response;
  try {
    const summary = await readBotThreadSummary(authorized.supabase, ids.data.botId);
    if (!summary) return botThreadSummaryFailure("not_found");
    return Response.json(summary, { headers: BOT_THREAD_SUMMARY_HEADERS });
  } catch {
    return botThreadSummaryFailure("server");
  }
}

/**
 * Clears the viewer's bot's thread summary. The RLS client calls
 * `clear_bot_thread_summary`, which checks that the viewer owns the bot and
 * removes the summary; the thread is not touched and no turn is queued. A
 * repeat answers `already_clear` with 200. The request takes no body.
 */
export async function DELETE(request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return botThreadSummaryFailure("not_found");
  if (request.body) {
    const raw = await readBoundedRequestBytes(request, 0);
    if (!raw.ok) return botThreadSummaryFailure("invalid_request");
  }
  const authorized = await authorizeBotThreadSummary();
  if (!authorized.ok) return authorized.response;

  const { data, error } = await authorized.supabase.rpc("clear_bot_thread_summary", {
    p_bot_id: ids.data.botId,
  });
  if (error) return botThreadSummaryFailure((error.code && DATABASE_CODES[error.code]) || "server");
  const cleared = parseBotThreadSummaryCleared(data);
  if (!cleared) return botThreadSummaryFailure("server");
  return Response.json(cleared, { headers: BOT_THREAD_SUMMARY_HEADERS });
}

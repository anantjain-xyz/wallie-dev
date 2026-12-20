import { z } from "zod";

import { serializeBotMessage } from "@/features/bots/bot-thread.server";
import { BOT_CARD_INPUT_LIMITS, BOT_CARD_OUTCOMES, botCardTextProblem } from "@/lib/bots/contracts";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string; messageId: string }> };

const headers = { "Cache-Control": "private, no-store" };
/**
 * The longest sent text (a prompt: 6,000 code points, at most 4 UTF-8 bytes
 * each; JSON escapes only newline, tab, quote and backslash here, 2 bytes for
 * a 1-byte character) plus the 1 KiB the rest of the body always had:
 * 25,024 bytes.
 */
const MAX_BODY_BYTES = 1024 + 4 * BOT_CARD_INPUT_LIMITS.prompt;
const paramsSchema = z.object({ botId: z.string().uuid(), messageId: z.string().uuid() });
const bodySchema = z
  .object({
    outcome: z.enum(BOT_CARD_OUTCOMES),
    resultCode: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/u)
      .nullable()
      .optional(),
    // The text the member's browser sent for a text card. The longest card
    // limit and the shared text rules here; `resolve_bot_card` applies the
    // card's own limit and which outcomes may carry it.
    sentText: z
      .string()
      .refine((text) => botCardTextProblem(text, BOT_CARD_INPUT_LIMITS.prompt) === null)
      .nullable()
      .optional(),
  })
  .strict();

type BotCardResolutionErrorCode =
  | "not_found"
  | "invalid_request"
  | "unauthenticated"
  | "already_resolved"
  | "archived"
  | "workspace_deleting"
  | "server";

const STATUS = {
  not_found: 404,
  invalid_request: 400,
  unauthenticated: 401,
  already_resolved: 409,
  archived: 409,
  workspace_deleting: 409,
  server: 500,
} as const satisfies Record<BotCardResolutionErrorCode, number>;

/** `resolve_bot_card` SQLSTATEs. An inaccessible bot and a missing card read alike. */
const DATABASE_CODES: Record<string, BotCardResolutionErrorCode> = {
  "42501": "not_found",
  P0002: "not_found",
  "22023": "invalid_request",
  P0005: "already_resolved",
  P0003: "archived",
  P0010: "workspace_deleting",
};

const MESSAGES = {
  not_found: "Card not found.",
  invalid_request: "Invalid request.",
  unauthenticated: "Unauthorized.",
  already_resolved: "This card was already resolved differently.",
  archived: "This bot is archived.",
  workspace_deleting: "This workspace is being deleted.",
  server: "Could not record the card's result.",
} as const satisfies Record<BotCardResolutionErrorCode, string>;

function failure(code: BotCardResolutionErrorCode) {
  return Response.json({ code, error: MESSAGES[code] }, { status: STATUS[code], headers });
}

/**
 * Records how the viewer resolved one of their bot's action cards: `confirmed`
 * or `failed` after the browser called the action's own route, or `dismissed`.
 * For a text card, `sentText` is the text the browser sent when the member
 * edited the draft. The RLS client calls `resolve_bot_card`, which checks that
 * the viewer owns the bot. Repeating the same outcome, code and text returns
 * the stored notice; it never performs the action and never queues a turn.
 */
export async function POST(request: Request, { params }: Params) {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return failure("not_found");
  const raw = await readBoundedJsonBody(request, MAX_BODY_BYTES);
  if (!raw.ok) return failure("invalid_request");
  const input = bodySchema.safeParse(raw.body);
  if (!input.success) return failure("invalid_request");

  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return failure("unauthenticated");
  const gated = await enforceRateLimit("botCards", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return gated.response;
  }

  const { data, error } = await supabase.rpc("resolve_bot_card", {
    p_bot_id: ids.data.botId,
    p_card_message_id: ids.data.messageId,
    p_outcome: input.data.outcome,
    ...(input.data.resultCode ? { p_result_code: input.data.resultCode } : {}),
    ...(input.data.sentText ? { p_sent_text: input.data.sentText } : {}),
  });
  if (error || !data) return failure((error?.code && DATABASE_CODES[error.code]) || "server");
  return Response.json({ message: serializeBotMessage(data) }, { headers });
}

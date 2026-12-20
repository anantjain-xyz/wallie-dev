import { z } from "zod";

import {
  BOT_STOP_ERROR_STATUS,
  type BotStopErrorCode,
} from "@/features/bots/bot-settings-contracts";
import { botStopResultSchema, serializeStoppedTurn } from "@/features/bots/bot-settings.server";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string; turnId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const MAX_BODY_BYTES = 256;
const paramsSchema = z.object({ botId: z.string().uuid(), turnId: z.string().uuid() });
// Stopping takes no input; an empty object keeps the body strict and bounded.
const bodySchema = z.object({}).strict();

/** `stop_bot_turn` SQLSTATEs. A bot the viewer does not own reads as unavailable. */
const DATABASE_CODES: Record<string, BotStopErrorCode> = {
  "42501": "unavailable",
  "22023": "invalid_request",
};

function failure(code: BotStopErrorCode, error: string) {
  return Response.json({ code, error }, { status: BOT_STOP_ERROR_STATUS[code], headers });
}

/**
 * Stop on the viewer's bot: `stop_bot_turn` cancels the turn and every queued
 * or running turn of the bot before it as `stopped_by_member`, and a running
 * attempt loses its lease at once. Idempotent: a turn that already ended is
 * answered as it ended (`status: "finished"`), never an error. Stopping costs
 * nothing, so it has its own rate limit and never uses up the message budget.
 * No worker wake: nothing new is queued.
 */
export async function POST(request: Request, { params }: Params) {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return failure("unavailable", "Turn not found.");
  const raw = await readBoundedJsonBody(request, MAX_BODY_BYTES);
  if (!raw.ok) return failure("invalid_request", "Invalid request.");
  const input = bodySchema.safeParse(raw.body);
  if (!input.success) return failure("invalid_request", "Invalid request.");

  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return failure("unauthenticated", "Unauthorized.");
  const gated = await enforceRateLimit("botStops", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return gated.response;
  }

  const { data, error } = await supabase.rpc("stop_bot_turn", {
    p_bot_id: ids.data.botId,
    p_turn_id: ids.data.turnId,
  });
  if (error) {
    const code = (error.code && DATABASE_CODES[error.code]) || "server";
    return failure(code, code === "server" ? "Could not stop the reply." : error.message);
  }
  const result = botStopResultSchema.safeParse(data);
  if (!result.success) return failure("server", "Could not stop the reply.");
  if (result.data.status === "refused") return failure("not_found", "Turn not found.");
  return Response.json(
    {
      status: result.data.status,
      turn: serializeStoppedTurn(result.data.turn),
      turns: result.data.turns.map(serializeStoppedTurn),
    },
    { headers },
  );
}

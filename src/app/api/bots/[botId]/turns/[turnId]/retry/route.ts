import { z } from "zod";

import {
  BOT_RETRY_ERROR_STATUS,
  type BotRetryErrorCode,
} from "@/features/bots/bot-settings-contracts";
import { botRetryResultSchema, serializeRetryTurn } from "@/features/bots/bot-settings.server";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { wakeWorker } from "@/lib/worker/wake";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string; turnId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const MAX_BODY_BYTES = 256;
const paramsSchema = z.object({ botId: z.string().uuid(), turnId: z.string().uuid() });
const bodySchema = z.object({ requestId: z.string().uuid() }).strict();

/** `retry_bot_turn` SQLSTATEs. A bot the viewer does not own reads as unavailable. */
const DATABASE_CODES: Record<string, BotRetryErrorCode> = {
  "42501": "unavailable",
  "22023": "invalid_request",
  P0003: "archived",
  P0005: "request_conflict",
  P0010: "workspace_deleting",
};

function failure(code: BotRetryErrorCode, error: string) {
  return Response.json({ code, error }, { status: BOT_RETRY_ERROR_STATUS[code], headers });
}

/**
 * Try again on the viewer's newest failed bot turn: `retry_bot_turn` queues a
 * new turn that answers the same member messages, linked by
 * `retry_of_turn_id`. Idempotent by `requestId`. A refusal (the turn is not the
 * newest failed one, was retried, the member wrote since, …) is 409 with the
 * reason as `code`. Each retry queues a model turn the workspace pays for, so
 * it counts against the same per-user budget as posting a message.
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
  const gated = await enforceRateLimit("botMessages", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return gated.response;
  }

  const { data, error } = await supabase.rpc("retry_bot_turn", {
    p_bot_id: ids.data.botId,
    p_turn_id: ids.data.turnId,
    p_request_id: input.data.requestId,
  });
  if (error) {
    const code = (error.code && DATABASE_CODES[error.code]) || "server";
    return failure(code, code === "server" ? "Could not try again." : error.message);
  }
  const result = botRetryResultSchema.safeParse(data);
  if (!result.success) return failure("server", "Could not try again.");
  if (result.data.status === "refused") {
    return failure(result.data.reason, "This reply can't be tried again.");
  }
  if (!result.data.replayed) {
    try {
      await wakeWorker();
    } catch {
      // wakeWorker already logs and swallows delivery failures; the poll picks the turn up.
    }
  }
  return Response.json(
    { turn: serializeRetryTurn(result.data.turn), replayed: result.data.replayed },
    { headers },
  );
}

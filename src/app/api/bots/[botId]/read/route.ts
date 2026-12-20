import { z } from "zod";

import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const MAX_BODY_BYTES = 256;
const paramsSchema = z.object({ botId: z.string().uuid() });
const bodySchema = z.object({ sequence: z.number().int().min(0).max(2_147_483_647) }).strict();
const resultSchema = z.object({
  last_read_sequence: z.number().int().nonnegative(),
  unread: z.number().int().nonnegative(),
});

type BotReadErrorCode = "not_found" | "invalid_request" | "unauthenticated" | "server";

const STATUS = {
  not_found: 404,
  invalid_request: 400,
  unauthenticated: 401,
  server: 500,
} as const satisfies Record<BotReadErrorCode, number>;

/** `mark_bot_read` SQLSTATEs. A bot the viewer does not own reads as missing. */
const DATABASE_CODES: Record<string, BotReadErrorCode> = {
  "42501": "not_found",
  "22023": "invalid_request",
};

const MESSAGES = {
  not_found: "Bot not found.",
  invalid_request: "Invalid request.",
  unauthenticated: "Unauthorized.",
  server: "Could not mark the conversation read.",
} as const satisfies Record<BotReadErrorCode, string>;

function failure(code: BotReadErrorCode) {
  return Response.json({ code, error: MESSAGES[code] }, { status: STATUS[code], headers });
}

/**
 * Moves the viewer's read marker on their own bot forward to `sequence`
 * (clamped to the newest message) and returns the marker and what is still
 * unread. The RLS client calls `mark_bot_read`, which checks ownership and
 * never moves the marker backwards, so a late or repeated request is harmless.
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
  const gated = await enforceRateLimit("botReads", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return gated.response;
  }

  const { data, error } = await supabase.rpc("mark_bot_read", {
    p_bot_id: ids.data.botId,
    p_sequence: input.data.sequence,
  });
  if (error) return failure((error.code && DATABASE_CODES[error.code]) || "server");
  const result = resultSchema.safeParse(data);
  if (!result.success) return failure("server");
  return Response.json(
    { lastReadSequence: result.data.last_read_sequence, unread: result.data.unread },
    { headers },
  );
}

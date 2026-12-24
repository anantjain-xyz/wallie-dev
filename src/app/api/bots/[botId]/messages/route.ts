import { z } from "zod";

import {
  BOT_SEND_ERROR_STATUS,
  botSendErrorFromDatabase,
  type BotSendErrorCode,
} from "@/features/bots/bot-send-errors";
import {
  BOT_MESSAGE_MAX_CHARACTERS,
  BOT_THREAD_MAX_REFRESHED_SESSIONS,
  BOT_THREAD_MAX_REFRESHED_TURNS,
  type BotThreadWindow,
} from "@/features/bots/bot-thread-contracts";
import { readBotThread, serializeBotMessage } from "@/features/bots/bot-thread.server";
import { BOT_MESSAGE_MAX_IMAGES } from "@/lib/bots/image-contracts";
import { readBoundedJsonBody } from "@/lib/http/bounded-json-body";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { wakeWorker } from "@/lib/worker/wake";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string }> };

const headers = { "Cache-Control": "private, no-store" };
const botIdSchema = z.string().uuid();
const sequenceSchema = z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const turnIdsSchema = z.array(z.string().uuid()).min(1).max(BOT_THREAD_MAX_REFRESHED_TURNS);
const sessionIdsSchema = z.array(z.string().uuid()).min(1).max(BOT_THREAD_MAX_REFRESHED_SESSIONS);
// A message is at most 16,000 code points; four UTF-8 bytes each, plus JSON escaping headroom.
const MAX_BODY_BYTES = BOT_MESSAGE_MAX_CHARACTERS * 6 + 1024;
const postSchema = z
  .object({
    body: z.string().refine((value) => Array.from(value).length <= BOT_MESSAGE_MAX_CHARACTERS),
    requestId: z.string().uuid(),
    imageIds: z.array(z.string().uuid()).max(BOT_MESSAGE_MAX_IMAGES).optional(),
  })
  .strict();

function failure(code: BotSendErrorCode | "not_found" | "invalid_cursor", error: string) {
  const status =
    code === "not_found" ? 404 : code === "invalid_cursor" ? 400 : BOT_SEND_ERROR_STATUS[code];
  return Response.json({ code, error }, { status, headers });
}

function readWindow(search: URLSearchParams): BotThreadWindow | null {
  const before = search.getAll("before");
  const after = search.getAll("after");
  const turns = search.getAll("turns");
  const sessions = search.getAll("sessions");
  // Only a catch-up read refreshes turns and sessions by id.
  if (turns.length > (after.length ? 1 : 0)) return null;
  if (sessions.length > (after.length ? 1 : 0)) return null;
  if (before.length + after.length === 0) return { direction: "latest" };
  if (before.length + after.length > 1) return null;
  const sequence = sequenceSchema.safeParse(before[0] ?? after[0]);
  if (!sequence.success) return null;
  if (before.length) return { direction: "before", sequence: sequence.data };
  const window: Extract<BotThreadWindow, { direction: "after" }> = {
    direction: "after",
    sequence: sequence.data,
  };
  if (turns.length) {
    const turnIds = turnIdsSchema.safeParse(turns[0].split(","));
    if (!turnIds.success) return null;
    window.turnIds = turnIds.data;
  }
  if (sessions.length) {
    const sessionIds = sessionIdsSchema.safeParse(sessions[0].split(","));
    if (!sessionIds.success) return null;
    window.sessionIds = sessionIds.data;
  }
  return window;
}

/**
 * A window of the viewer's own bot thread: latest, `?before=<sequence>`, or
 * `?after=<sequence>`, which may add `&turns=<id,…>` to refresh those turns
 * and `&sessions=<id,…>` to report those sessions' review state.
 */
export async function GET(request: Request, { params }: Params) {
  const botId = botIdSchema.safeParse((await params).botId);
  if (!botId.success) return failure("not_found", "Bot not found.");
  const window = readWindow(new URL(request.url).searchParams);
  if (!window) return failure("invalid_cursor", "Invalid message cursor.");

  try {
    const supabase = await createSupabaseServerClient();
    if (!(await getSupabaseUserOrNull(supabase))) {
      return failure("unauthenticated", "Unauthorized.");
    }
    const page = await readBotThread({ supabase, botId: botId.data, window });
    if (!page) return failure("not_found", "Bot not found.");
    return Response.json(page, { headers });
  } catch {
    return failure("server", "Could not load the conversation.");
  }
}

/**
 * Posts the viewer's message with up to four uploaded image ids; repeating a
 * request id with the same body and image ids returns the stored message.
 */
export async function POST(request: Request, { params }: Params) {
  const botId = botIdSchema.safeParse((await params).botId);
  if (!botId.success) return failure("unavailable", "Bot not found.");
  const raw = await readBoundedJsonBody(request, MAX_BODY_BYTES);
  if (!raw.ok) {
    return raw.code === "request_too_large"
      ? failure("invalid_body", "The message is too long.")
      : failure("invalid_request", "Invalid request.");
  }
  const input = postSchema.safeParse(raw.body);
  if (!input.success) {
    return input.error.issues.some(({ path }) => path[0] === "body")
      ? failure("invalid_body", "The message is too long.")
      : failure("invalid_request", "Invalid request.");
  }

  const supabase = await createSupabaseServerClient();
  const user = await getSupabaseUserOrNull(supabase);
  if (!user) return failure("unauthenticated", "Unauthorized.");
  // Every accepted message queues a model turn the workspace pays for.
  const gated = await enforceRateLimit("botMessages", user.id);
  if (gated.response) {
    gated.response.headers.set("Cache-Control", headers["Cache-Control"]);
    return gated.response;
  }
  const { data, error } = await supabase.rpc("post_bot_message", {
    p_bot_id: botId.data,
    p_body_md: input.data.body,
    p_request_id: input.data.requestId,
    p_image_ids: input.data.imageIds ?? [],
  });
  if (error || !data) {
    const code = botSendErrorFromDatabase(error?.code);
    return failure(code, code === "server" ? "Could not send the message." : error!.message);
  }
  // The turn is committed; the worker's scheduled poll picks it up if the wake does not arrive.
  try {
    await wakeWorker();
  } catch {
    // wakeWorker already logs and swallows delivery failures; never fail a posted message.
  }
  return Response.json({ message: serializeBotMessage(data) }, { headers });
}

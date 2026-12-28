import { z } from "zod";

import {
  authorizeBotNotes,
  BOT_NOTES_HEADERS,
  botNotesFailure,
  parseBotNoteDeleted,
} from "@/features/bots/bot-memory.server";
import type { BotMemoryErrorCode } from "@/features/bots/bot-memory-contracts";
import { readBoundedRequestBytes } from "@/lib/http/bounded-json-body";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string; noteId: string }> };

const paramsSchema = z.object({ botId: z.string().uuid(), noteId: z.string().uuid() }).strict();

/** `delete_bot_note` SQLSTATEs. A bot the viewer does not own reads as missing. */
const DATABASE_CODES: Record<string, BotMemoryErrorCode> = {
  "42501": "not_found",
  "22023": "invalid_request",
};

/**
 * Deletes one of the viewer's bot's notes. The RLS client calls
 * `delete_bot_note`, which checks that the viewer owns the bot, deletes the
 * note and appends a "forgotten" notice to the thread in one transaction.
 * A repeat answers the stored notice; a note that is already gone answers
 * `not_found` with 200, since the member's intent holds. It never queues a
 * turn. The request takes no body.
 */
export async function DELETE(request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return botNotesFailure("not_found");
  if (request.body) {
    const raw = await readBoundedRequestBytes(request, 0);
    if (!raw.ok) return botNotesFailure("invalid_request");
  }
  const authorized = await authorizeBotNotes();
  if (!authorized.ok) return authorized.response;

  const { data, error } = await authorized.supabase.rpc("delete_bot_note", {
    p_bot_id: ids.data.botId,
    p_note_id: ids.data.noteId,
  });
  if (error) return botNotesFailure((error.code && DATABASE_CODES[error.code]) || "server");
  const deleted = parseBotNoteDeleted(data);
  if (!deleted) return botNotesFailure("server");
  return Response.json(deleted, { headers: BOT_NOTES_HEADERS });
}

import { z } from "zod";

import {
  authorizeBotNotes,
  BOT_NOTES_HEADERS,
  botNotesFailure,
  readBotNotes,
} from "@/features/bots/bot-memory.server";

export const preferredRegion = "home";

type Params = { params: Promise<{ botId: string }> };

const paramsSchema = z.object({ botId: z.string().uuid() }).strict();

/**
 * The viewer's bot's notes, newest first, read through RLS: `bot_notes` is
 * readable only by the bot's owner, so another member's bot reads as missing.
 */
export async function GET(_request: Request, { params }: Params): Promise<Response> {
  const ids = paramsSchema.safeParse(await params);
  if (!ids.success) return botNotesFailure("not_found");
  const authorized = await authorizeBotNotes();
  if (!authorized.ok) return authorized.response;
  try {
    const notes = await readBotNotes(authorized.supabase, ids.data.botId);
    if (!notes) return botNotesFailure("not_found");
    return Response.json(notes, { headers: BOT_NOTES_HEADERS });
  } catch {
    return botNotesFailure("server");
  }
}

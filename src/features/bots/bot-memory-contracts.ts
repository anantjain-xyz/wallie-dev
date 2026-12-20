import { BOT_NOTE_LIMITS } from "@/lib/bots/contracts";

import type { BotThreadMessage } from "./bot-thread-contracts";

/**
 * The bot's memory as its owner sees it (docs/architecture/bots.md, Memory).
 * Client-safe: types, paths and the error mapping the thread's Forget control
 * and the settings dialog's Memory section share with the routes.
 */

export const BOT_NOTES_PER_BOT = BOT_NOTE_LIMITS.perBot;

/** One saved note. `text` is plain text: never render it as Markdown or HTML. */
export type BotNoteView = { id: string; text: string; savedAt: string };

/** `GET /api/bots/<botId>/notes`: newest first, at most `limit`. */
export type BotNotesPayload = { notes: BotNoteView[]; limit: number };

/**
 * `DELETE /api/bots/<botId>/notes/<noteId>`. `forgotten` carries the thread
 * notice `delete_bot_note` appended (the stored one again on a repeat);
 * `not_found` means the note was already gone, forgotten by Wallie or by
 * another tab, and nothing changed.
 */
export type BotNoteDeleted =
  | { status: "forgotten"; message: BotThreadMessage | null }
  | { status: "not_found"; message: null };

export type BotNotesErrorCode =
  | "not_found"
  | "invalid_request"
  | "unauthenticated"
  | "rate_limited"
  | "network"
  | "server";

export const BOT_NOTES_ERROR_STATUS = {
  not_found: 404,
  invalid_request: 400,
  unauthenticated: 401,
  rate_limited: 429,
  network: 0,
  server: 500,
} as const satisfies Record<BotNotesErrorCode, number>;

export function botNotesApiPath(botId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/notes`;
}

export function botNoteApiPath(botId: string, noteId: string) {
  return `${botNotesApiPath(botId)}/${encodeURIComponent(noteId)}`;
}

const KNOWN = new Set<string>(Object.keys(BOT_NOTES_ERROR_STATUS));

export function botNotesErrorFromResponse(status: number, body: unknown): BotNotesErrorCode {
  const code =
    body && typeof body === "object" && "code" in body && typeof body.code === "string"
      ? body.code
      : null;
  if (code && KNOWN.has(code) && code !== "network") return code as BotNotesErrorCode;
  if (status === 429) return "rate_limited";
  if (status === 401) return "unauthenticated";
  if (status === 404) return "not_found";
  if (status === 400) return "invalid_request";
  return "server";
}

/** Sends the delete and reads its answer; never throws. */
export async function deleteBotNote(
  botId: string,
  noteId: string,
): Promise<{ ok: true; result: BotNoteDeleted } | { ok: false; error: BotNotesErrorCode }> {
  try {
    const response = await fetch(botNoteApiPath(botId, noteId), {
      cache: "no-store",
      method: "DELETE",
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) return { ok: false, error: botNotesErrorFromResponse(response.status, body) };
    return { ok: true, result: body as BotNoteDeleted };
  } catch {
    return { ok: false, error: "network" };
  }
}

/** What a failed Forget or delete says. */
export function botNotesErrorCopy(error: BotNotesErrorCode) {
  switch (error) {
    case "not_found":
      return "This bot isn’t available anymore.";
    case "unauthenticated":
      return "Your sign-in expired. Reload the page and try again.";
    case "rate_limited":
      return "Too many requests. Wait a minute and try again.";
    case "network":
      return "Couldn’t reach Wallie. Check your connection and try again.";
    case "invalid_request":
    case "server":
      return "Something went wrong. Try again.";
  }
}

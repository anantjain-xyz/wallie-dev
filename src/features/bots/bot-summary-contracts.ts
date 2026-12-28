import { botMemoryErrorFromResponse, type BotMemoryErrorCode } from "./bot-memory-contracts";

/**
 * The bot's thread summary as its owner sees it (docs/architecture/bots.md,
 * "Thread summary"). Client-safe: types, paths and the clear request the settings
 * dialog's Summary section shares with the route. Its errors are in
 * `bot-memory-contracts.ts`.
 */

/** The summary; `text` is plain text: never render it as Markdown or HTML. */
export type BotThreadSummaryView = {
  text: string;
  /** When the newest message it covers was posted, or null when it could not be read. */
  coversThroughAt: string | null;
  writtenAt: string;
};

/** `GET /api/bots/<botId>/summary`: null when the bot has no summary. */
export type BotThreadSummaryPayload = { summary: BotThreadSummaryView | null };

/** `DELETE /api/bots/<botId>/summary`: `already_clear` changed nothing. */
export type BotThreadSummaryCleared = { status: "cleared" | "already_clear" };

export function botThreadSummaryApiPath(botId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/summary`;
}

/** Sends the clear and reads its answer; never throws. */
export async function clearBotThreadSummary(
  botId: string,
): Promise<
  { ok: true; result: BotThreadSummaryCleared } | { ok: false; error: BotMemoryErrorCode }
> {
  try {
    const response = await fetch(botThreadSummaryApiPath(botId), {
      cache: "no-store",
      method: "DELETE",
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok)
      return { ok: false, error: botMemoryErrorFromResponse(response.status, body) };
    return { ok: true, result: body as BotThreadSummaryCleared };
  } catch {
    return { ok: false, error: "network" };
  }
}

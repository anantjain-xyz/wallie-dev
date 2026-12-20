/**
 * The bot's thread summary as its owner sees it (docs/architecture/bots.md,
 * "Thread summary"). Client-safe: types, paths, the error mapping and copy the
 * settings dialog's Summary section shares with the route.
 */

/** The summary; `text` is plain text: never render it as Markdown or HTML. */
export type BotThreadSummaryView = {
  text: string;
  /** The newest message the summary covers. */
  coversThroughSequence: number;
  /** When that message was posted, or null when it could not be read. */
  coversThroughAt: string | null;
  writtenAt: string;
};

/** `GET /api/bots/<botId>/summary`: null when the bot has no summary. */
export type BotThreadSummaryPayload = { summary: BotThreadSummaryView | null };

/** `DELETE /api/bots/<botId>/summary`: `already_clear` changed nothing. */
export type BotThreadSummaryCleared = { status: "cleared" | "already_clear" };

export type BotThreadSummaryErrorCode =
  | "not_found"
  | "invalid_request"
  | "unauthenticated"
  | "rate_limited"
  | "network"
  | "server";

export const BOT_THREAD_SUMMARY_ERROR_STATUS = {
  not_found: 404,
  invalid_request: 400,
  unauthenticated: 401,
  rate_limited: 429,
  network: 0,
  server: 500,
} as const satisfies Record<BotThreadSummaryErrorCode, number>;

export function botThreadSummaryApiPath(botId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/summary`;
}

const KNOWN = new Set<string>(Object.keys(BOT_THREAD_SUMMARY_ERROR_STATUS));

export function botThreadSummaryErrorFromResponse(
  status: number,
  body: unknown,
): BotThreadSummaryErrorCode {
  const code =
    body && typeof body === "object" && "code" in body && typeof body.code === "string"
      ? body.code
      : null;
  if (code && KNOWN.has(code) && code !== "network") return code as BotThreadSummaryErrorCode;
  if (status === 429) return "rate_limited";
  if (status === 401) return "unauthenticated";
  if (status === 404) return "not_found";
  if (status === 400) return "invalid_request";
  return "server";
}

/** Sends the clear and reads its answer; never throws. */
export async function clearBotThreadSummary(
  botId: string,
): Promise<
  { ok: true; result: BotThreadSummaryCleared } | { ok: false; error: BotThreadSummaryErrorCode }
> {
  try {
    const response = await fetch(botThreadSummaryApiPath(botId), {
      cache: "no-store",
      method: "DELETE",
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok)
      return { ok: false, error: botThreadSummaryErrorFromResponse(response.status, body) };
    return { ok: true, result: body as BotThreadSummaryCleared };
  } catch {
    return { ok: false, error: "network" };
  }
}

/** What a failed read or clear says. */
export function botThreadSummaryErrorCopy(error: BotThreadSummaryErrorCode) {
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

import { BOT_BRIEF_LIMITS } from "@/lib/bots/brief-contracts";

/**
 * The Briefs switch of the default bot's settings (docs/architecture/bots.md,
 * "Briefs"): `GET`/`PUT /api/bots/<botId>/briefs`. Client-safe.
 */

export { BOT_BRIEF_LIMITS };

/** `GET` answers the switch, its revision and the briefs queued in the last 24 hours. */
export type BotBriefsPayload = {
  enabled: boolean;
  revision: number;
  /** Brief turns queued in the rolling 24 hours, against the cap. */
  lastDay: { queued: number; cap: number };
};

/** `PUT` answers the stored switch; turning briefs off cancels the queued ones. */
export type BotBriefsSaved = { enabled: boolean; revision: number; canceledTurns: number };

export type BotBriefsErrorCode =
  | "not_found"
  | "not_default_bot"
  | "stale"
  | "workspace_deleting"
  | "unauthenticated"
  | "invalid_request"
  | "rate_limited"
  | "network"
  | "server";

export const BOT_BRIEFS_ERROR_STATUS = {
  not_found: 404,
  not_default_bot: 409,
  stale: 409,
  workspace_deleting: 409,
  unauthenticated: 401,
  invalid_request: 400,
  rate_limited: 429,
  network: 503,
  server: 500,
} as const satisfies Record<BotBriefsErrorCode, number>;

export function botBriefsApiPath(botId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/briefs`;
}

/** Reads a failure on the client; anything unrecognised is a server error. */
export function botBriefsErrorFromResponse(status: number, body: unknown): BotBriefsErrorCode {
  const code =
    body && typeof body === "object" && "code" in body && typeof body.code === "string"
      ? body.code
      : null;
  if (code && code in BOT_BRIEFS_ERROR_STATUS) return code as BotBriefsErrorCode;
  if (status === 401) return "unauthenticated";
  // `enforceRateLimit` answers 429 without a code.
  if (status === 429) return "rate_limited";
  if (status === 404 || status === 403) return "not_found";
  return "server";
}

export function botBriefsErrorCopy(code: BotBriefsErrorCode) {
  switch (code) {
    case "not_found":
      return "This bot isn’t available.";
    case "not_default_bot":
      return "Only your default bot writes briefs.";
    case "stale":
      return "The setting changed in another tab. It now shows the saved value.";
    case "workspace_deleting":
      return "This workspace is being deleted.";
    case "unauthenticated":
      return "Sign in again to change this.";
    case "rate_limited":
      return "Too many changes. Wait a minute and try again.";
    case "network":
      return "Couldn’t reach Wallie. Check your connection and try again.";
    case "invalid_request":
    case "server":
      return "Something went wrong. Try again.";
  }
}

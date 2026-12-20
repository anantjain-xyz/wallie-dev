import { BOT_INSTRUCTIONS_MAX_CHARACTERS } from "@/lib/bots/contracts";
import type { BotMemberSpend, BotSpendAxis } from "@/lib/bots/spend-contracts";

import type { BotTurnView } from "./bot-thread-contracts";

/**
 * The settings surface of the Wallie tab: the owner's instructions and what
 * their bot used (docs/architecture/bots.md). Client-safe: types, paths, and
 * the pure rules the form and the usage block share with the routes.
 */

export { BOT_INSTRUCTIONS_MAX_CHARACTERS };

/**
 * One usage axis over a window, from the usage ledger: `sum` covers the model
 * calls that recorded it and is null when none did; a call that did not
 * record it is unknown, never zero.
 */
export type BotUsageAxis = BotSpendAxis;

export type BotUsageWindowName = "24h" | "7d" | "30d";

export type BotUsageWindow = {
  window: BotUsageWindowName;
  since: string;
  turns: { finished: number; succeeded: number; failed: number; canceled: number };
  /** Model calls begun in the window, by every attempt, including ones whose answer never arrived. */
  modelCalls: number;
  inputTokens: BotUsageAxis;
  outputTokens: BotUsageAxis;
  costUsd: BotUsageAxis;
};

export type BotUsageSummary = {
  asOf: string;
  windows: BotUsageWindow[];
  /** Turns queued or running now; their usage is not recorded yet. */
  activeTurns: number;
  /** The newest answer: when, and the model it names (`payload.model`). */
  latestAnswer: { at: string; model: string | null } | null;
};

/** `GET /api/bots/<botId>/settings`. */
export type BotSettingsPayload = {
  instructions: string;
  instructionsRevision: number;
  usage: BotUsageSummary;
  /** The owner's last 24 hours across all their bots in the workspace, against its limits. */
  spend: BotMemberSpend;
};

/** `PUT /api/bots/<botId>/settings` answers the stored instructions. */
export type BotInstructionsSaved = { instructions: string; instructionsRevision: number };

export function botSettingsApiPath(botId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/settings`;
}

export function botTurnRetryApiPath(botId: string, turnId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/turns/${encodeURIComponent(turnId)}/retry`;
}

/** `POST` stops the turn and every queued or running turn of the bot before it. */
export function botTurnStopApiPath(botId: string, turnId: string) {
  return `/api/bots/${encodeURIComponent(botId)}/turns/${encodeURIComponent(turnId)}/stop`;
}

/** Code points, as Postgres `length` counts them. */
export function botInstructionsLength(text: string) {
  return Array.from(text).length;
}

/**
 * What `set_bot_instructions` stores for this text: `\n` line endings, and
 * spaces, tabs and line breaks trimmed from both ends.
 */
export function normalizeBotInstructions(text: string) {
  return text.replace(/\r\n?/gu, "\n").replace(/^[ \t\n]+|[ \t\n]+$/gu, "");
}

// C0 controls except tab and newline, DEL and C1, as the RPC refuses them.
const REFUSED_CONTROL = /[\u0001-\u0008\u000b-\u001f\u007f-\u009f]/u;

export type BotInstructionsProblem = "too_long" | "control_characters";

/** Why the RPC would refuse this text, judged as it would store it; null when it is fine. */
export function botInstructionsProblem(text: string): BotInstructionsProblem | null {
  const normalized = normalizeBotInstructions(text);
  if (REFUSED_CONTROL.test(normalized)) return "control_characters";
  if (botInstructionsLength(normalized) > BOT_INSTRUCTIONS_MAX_CHARACTERS) return "too_long";
  return null;
}

/** Why the instructions were not saved, as the settings endpoint reports it. */
export type BotSettingsErrorCode =
  | "not_found"
  | "stale"
  | "invalid_instructions"
  | "archived"
  | "workspace_deleting"
  | "unauthenticated"
  | "invalid_request"
  | "rate_limited"
  | "network"
  | "server";

export const BOT_SETTINGS_ERROR_STATUS = {
  not_found: 404,
  stale: 409,
  invalid_instructions: 422,
  archived: 409,
  workspace_deleting: 409,
  unauthenticated: 401,
  invalid_request: 400,
  rate_limited: 429,
  network: 503,
  server: 500,
} as const satisfies Record<BotSettingsErrorCode, number>;

/** Why Try again did not queue a turn: a refusal of `retry_bot_turn`, as it names them. */
export const BOT_RETRY_REFUSALS = [
  "not_found",
  "not_failed",
  "not_retryable",
  "already_retried",
  "not_newest",
  "nothing_to_answer",
  "newer_message",
  "turn_active",
] as const;

export type BotRetryRefusal = (typeof BOT_RETRY_REFUSALS)[number];

export type BotRetryErrorCode =
  | BotRetryRefusal
  | "unavailable"
  | "archived"
  | "workspace_deleting"
  | "request_conflict"
  | "unauthenticated"
  | "invalid_request"
  | "rate_limited"
  | "network"
  | "server";

export const BOT_RETRY_ERROR_STATUS = {
  not_found: 409,
  not_failed: 409,
  not_retryable: 409,
  already_retried: 409,
  not_newest: 409,
  nothing_to_answer: 409,
  newer_message: 409,
  turn_active: 409,
  unavailable: 404,
  archived: 409,
  workspace_deleting: 409,
  request_conflict: 409,
  unauthenticated: 401,
  invalid_request: 400,
  rate_limited: 429,
  network: 503,
  server: 500,
} as const satisfies Record<BotRetryErrorCode, number>;

function responseCode(body: unknown) {
  return body && typeof body === "object" && "code" in body && typeof body.code === "string"
    ? body.code
    : null;
}

/** Reads a settings failure on the client; anything unrecognised is a server error. */
export function botSettingsErrorFromResponse(status: number, body: unknown): BotSettingsErrorCode {
  const code = responseCode(body);
  if (code && code in BOT_SETTINGS_ERROR_STATUS) return code as BotSettingsErrorCode;
  if (status === 401) return "unauthenticated";
  // `enforceRateLimit` answers 429 without a code.
  if (status === 429) return "rate_limited";
  if (status === 404 || status === 403) return "not_found";
  return "server";
}

/** Reads a Try again failure on the client; anything unrecognised is a server error. */
export function botRetryErrorFromResponse(status: number, body: unknown): BotRetryErrorCode {
  const code = responseCode(body);
  if (code && code in BOT_RETRY_ERROR_STATUS) return code as BotRetryErrorCode;
  if (status === 401) return "unauthenticated";
  if (status === 429) return "rate_limited";
  if (status === 404 || status === 403) return "unavailable";
  return "server";
}

/** Whether pressing Try again once more can work (with the same request id). */
export function botRetryErrorIsTransient(code: BotRetryErrorCode) {
  return code === "rate_limited" || code === "network" || code === "server";
}

export function botRetryErrorCopy(code: BotRetryErrorCode, botName: string): string {
  switch (code) {
    case "rate_limited":
      return "Not tried again: you’re sending quickly. Wait a moment, then try again.";
    case "network":
      return "Not tried again. Check your connection and try again.";
    case "server":
      return "Not tried again. Something went wrong on our side. Try again.";
    case "newer_message":
      return "You’ve sent a newer message, so this reply can’t be tried again.";
    case "turn_active":
      return `${botName} is already working on a reply. This one can’t be tried again now.`;
    case "already_retried":
      return "This reply was already tried again.";
    case "not_newest":
      return "A later reply failed, so only that one can be tried again.";
    case "not_retryable":
      return "Trying again won’t fix this. Follow the steps above, then send your message again.";
    case "archived":
      return `${botName} is archived, so it can’t try again.`;
    case "workspace_deleting":
      return "This workspace is being deleted, so nothing can be tried again.";
    case "unauthenticated":
      return "Your sign-in expired. Reload the page to sign in again.";
    case "unavailable":
      return "This conversation isn’t available anymore.";
    case "not_found":
    case "not_failed":
    case "nothing_to_answer":
    case "request_conflict":
    case "invalid_request":
      return "This reply can’t be tried again. Send your message again instead.";
  }
}

/**
 * Why Stop did not go through. `not_found`: no such turn on this bot;
 * `unavailable`: the viewer does not own the bot (or it is gone). A turn that
 * had already ended is not an error: the route answers it as it ended.
 */
export type BotStopErrorCode =
  | "not_found"
  | "unavailable"
  | "unauthenticated"
  | "invalid_request"
  | "rate_limited"
  | "network"
  | "server";

export const BOT_STOP_ERROR_STATUS = {
  not_found: 404,
  unavailable: 404,
  unauthenticated: 401,
  invalid_request: 400,
  rate_limited: 429,
  network: 503,
  server: 500,
} as const satisfies Record<BotStopErrorCode, number>;

/**
 * `POST /api/bots/<botId>/turns/<turnId>/stop` answers 200 with this.
 * `stopped`: `turns` are the turns this request stopped (the named one and any
 * queued or running before it), now `canceled` / `stopped_by_member`.
 * `finished`: the turn had already ended; nothing changed and `turn` says how
 * it ended (pressing Stop twice, or racing the reply's own finish).
 */
export type BotStopResult = {
  status: "stopped" | "finished";
  turn: BotTurnView;
  turns: BotTurnView[];
};

/** Reads a Stop failure on the client; anything unrecognised is a server error. */
export function botStopErrorFromResponse(status: number, body: unknown): BotStopErrorCode {
  const code = responseCode(body);
  if (code && code in BOT_STOP_ERROR_STATUS) return code as BotStopErrorCode;
  if (status === 401) return "unauthenticated";
  if (status === 429) return "rate_limited";
  if (status === 404 || status === 403) return "unavailable";
  return "server";
}

/** Whether pressing Stop once more can work. */
export function botStopErrorIsTransient(code: BotStopErrorCode) {
  return code === "rate_limited" || code === "network" || code === "server";
}

export function botStopErrorCopy(code: BotStopErrorCode, botName: string): string {
  switch (code) {
    case "rate_limited":
      return `Not stopped: you’re pressing Stop quickly. Wait a moment, then try again.`;
    case "network":
      return `${botName} wasn’t stopped. Check your connection and try again.`;
    case "server":
      return `${botName} wasn’t stopped. Something went wrong on our side. Try again.`;
    case "unauthenticated":
      return "Your sign-in expired. Reload the page to sign in again.";
    case "unavailable":
      return "This conversation isn’t available anymore.";
    case "not_found":
    case "invalid_request":
      return `${botName} has nothing to stop right now.`;
  }
}

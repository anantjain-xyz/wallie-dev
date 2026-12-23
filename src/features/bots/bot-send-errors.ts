import { BOT_MESSAGE_MAX_CHARACTERS } from "./bot-thread-contracts";

/** Why a message was not sent, as the messages endpoint reports it. */
export type BotSendErrorCode =
  | "unavailable"
  | "archived"
  | "invalid_body"
  | "request_conflict"
  | "images_unavailable"
  | "workspace_deleting"
  | "unauthenticated"
  | "invalid_request"
  | "rate_limited"
  | "network"
  | "server";

const DATABASE_CODES: Record<string, BotSendErrorCode> = {
  "42501": "unavailable",
  P0003: "archived",
  "22023": "invalid_body",
  P0005: "request_conflict",
  P0006: "images_unavailable",
  P0010: "workspace_deleting",
};

/** Maps a `post_bot_message` SQLSTATE to the endpoint's error code. */
export function botSendErrorFromDatabase(code: string | null | undefined): BotSendErrorCode {
  return (code && DATABASE_CODES[code]) || "server";
}

export const BOT_SEND_ERROR_STATUS = {
  unavailable: 404,
  archived: 409,
  invalid_body: 422,
  request_conflict: 409,
  images_unavailable: 409,
  workspace_deleting: 409,
  unauthenticated: 401,
  invalid_request: 400,
  rate_limited: 429,
  network: 503,
  server: 500,
} as const satisfies Record<BotSendErrorCode, number>;

const KNOWN = new Set<string>(Object.keys(BOT_SEND_ERROR_STATUS));

/** Reads an endpoint failure on the client; anything unrecognised is a server error. */
export function botSendErrorFromResponse(status: number, body: unknown): BotSendErrorCode {
  const code =
    body && typeof body === "object" && "code" in body && typeof body.code === "string"
      ? body.code
      : null;
  if (code && KNOWN.has(code)) return code as BotSendErrorCode;
  if (status === 401) return "unauthenticated";
  // `enforceRateLimit` answers 429 without a code.
  if (status === 429) return "rate_limited";
  if (status === 404 || status === 403) return "unavailable";
  return "server";
}

export type BotSendErrorCopy = {
  message: string;
  /** Sending again with the same request id can succeed. */
  retryable: boolean;
};

export function botSendErrorCopy(code: BotSendErrorCode): BotSendErrorCopy {
  switch (code) {
    case "unavailable":
      return { message: "You can’t send messages to this bot.", retryable: false };
    case "archived":
      return { message: "This bot is archived, so it can’t take new messages.", retryable: false };
    case "invalid_body":
      return {
        message: `A message needs between 1 and ${BOT_MESSAGE_MAX_CHARACTERS.toLocaleString("en-US")} characters.`,
        retryable: false,
      };
    case "request_conflict":
      return {
        message: "This message clashed with one already sent. Edit it and send it again.",
        retryable: false,
      };
    case "images_unavailable":
      return {
        message: "An image is no longer available. Remove it, attach it again, then send.",
        retryable: false,
      };
    case "workspace_deleting":
      return {
        message: "This workspace is being deleted, so it can’t take new messages.",
        retryable: false,
      };
    case "unauthenticated":
      return {
        message: "Your sign-in expired. Reload the page to sign in again.",
        retryable: false,
      };
    case "invalid_request":
      return { message: "That message couldn’t be sent. Edit it and try again.", retryable: false };
    case "rate_limited":
      return {
        message: "Not sent. You’re sending messages quickly; wait a moment, then retry.",
        retryable: true,
      };
    case "network":
      return { message: "Not sent. Check your connection and retry.", retryable: true };
    case "server":
      return { message: "Not sent. Something went wrong on our side. Retry.", retryable: true };
  }
}

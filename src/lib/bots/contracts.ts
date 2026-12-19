import { z } from "zod";

/**
 * Bounds for one bot turn (docs/architecture/bots.md). A turn's attempt has a
 * 90-second lease renewed by heartbeat up to a 15-minute deadline; the runner
 * stays well inside both.
 */
export const BOT_TURN_LIMITS = {
  /** Tool calls per turn, counted across attempts of the same turn. */
  maxToolSteps: 8,
  /** `max_tokens` for every model call. */
  maxOutputTokens: 2_048,
  /** Characters of one tool result sent back to the model. */
  maxToolResultChars: 12_000,
  /** Log messages read into context, newest first. */
  maxContextMessages: 40,
  /** Characters of log message bodies read into context. */
  maxContextChars: 60_000,
  /** Wall-clock budget for one attempt, from claim to finish. */
  maxTurnMs: 4 * 60_000,
  /** One model call. */
  requestTimeoutMs: 90_000,
  /** Kept free before the attempt deadline and the lease expiry. */
  safetyMarginMs: 15_000,
  /** Heartbeat cadence; the lease is 90 seconds. */
  heartbeatIntervalMs: 30_000,
  /** One database RPC. */
  rpcTimeoutMs: 8_000,
  /** One provider response body. */
  maxResponseBytes: 256 * 1024,
  /** Characters of the final answer; the log allows 16,000. */
  maxAnswerChars: 15_000,
} as const;

/** The workspace secret that holds the workspace's OpenRouter key. */
export const BOT_OPENROUTER_SECRET_NAME = "OPENROUTER_API_KEY";

/** `bot_turns.error_code` values the runner writes. */
export const BOT_TURN_ERROR_CODES = [
  "openrouter_key_missing",
  "openrouter_key_unreadable",
  "openrouter_key_rejected",
  "openrouter_payment_required",
  "provider_unavailable",
  "provider_invalid_response",
  "turn_timeout",
  "max_steps_exhausted",
  "message_conflict",
  "internal_error",
] as const;
export type BotTurnErrorCode = (typeof BOT_TURN_ERROR_CODES)[number];

/**
 * `payload.code` of the system notice a failed turn appends. The UI renders
 * `openrouter_key_required` as a call to action for workspace managers.
 */
export type BotNoticeCode =
  | "openrouter_key_required"
  | "openrouter_payment_required"
  | "bot_turn_failed";

/** Shown to the owner; fixed text only, so it can never carry key material. */
export const BOT_TURN_ERROR_DETAILS: Record<BotTurnErrorCode, string> = {
  openrouter_key_missing:
    "This workspace has no OpenRouter API key. A workspace owner or admin can add one as the OPENROUTER_API_KEY secret in Workspace → Integrations.",
  openrouter_key_unreadable:
    "Wallie could not read this workspace's OpenRouter API key. A workspace owner or admin can save it again in Workspace → Integrations.",
  openrouter_key_rejected:
    "OpenRouter rejected this workspace's API key. A workspace owner or admin can replace the OPENROUTER_API_KEY secret in Workspace → Integrations.",
  openrouter_payment_required:
    "OpenRouter declined the request for lack of credits on this workspace's key.",
  provider_unavailable: "The model provider did not answer. Try again in a moment.",
  provider_invalid_response: "The model provider returned a response Wallie could not use.",
  turn_timeout: "The reply took too long and was stopped.",
  max_steps_exhausted: "The reply needed more tool steps than one turn allows.",
  message_conflict: "The reply could not be recorded consistently.",
  internal_error: "Something went wrong while preparing the reply.",
};

export function botNoticeCode(code: BotTurnErrorCode): BotNoticeCode {
  if (
    code === "openrouter_key_missing" ||
    code === "openrouter_key_unreadable" ||
    code === "openrouter_key_rejected"
  )
    return "openrouter_key_required";
  if (code === "openrouter_payment_required") return "openrouter_payment_required";
  return "bot_turn_failed";
}

const id = z.string().uuid();
const instant = z.string().datetime({ offset: true });

export const botTurnClaimSchema = z.object({
  turn_id: id,
  bot_id: id,
  workspace_id: id,
  owner_member_id: id,
  wake_reason: z.enum(["user_message", "session_event"]),
  attempt_count: z.number().int().min(1).max(3),
  attempt_id: id,
  lease_id: id,
  lease_expires_at: instant,
  deadline_at: instant,
});
export type BotTurnClaim = z.infer<typeof botTurnClaimSchema>;

export const botTurnContextSchema = z.object({
  bot_id: id,
  bot_name: z.string().min(1).max(80),
  instructions_md: z.string().max(20_000),
  workspace_id: id,
  workspace_slug: z.string().min(1).max(200),
  workspace_name: z.string().max(200),
  owner_member_id: id,
  owner_name: z.string().max(200).nullable(),
  owner_role: z.string().max(40),
  factories: z
    .array(
      z.object({ slug: z.string().max(60), name: z.string().max(120), status: z.string().max(20) }),
    )
    .max(50),
  encrypted_openrouter_api_key: z.string().min(1).max(65_536).nullable(),
  lease_expires_at: instant,
  deadline_at: instant,
});
export type BotTurnContext = z.infer<typeof botTurnContextSchema>;

export const botLogMessageSchema = z.object({
  sequence: z.number().int().positive(),
  author: z.enum(["user", "bot", "system"]),
  kind: z.enum(["message", "tool_step", "card", "notice"]),
  body_md: z.string(),
  payload: z.record(z.unknown()),
  turn_id: id.nullable(),
});
export type BotLogMessage = z.infer<typeof botLogMessageSchema>;

/** Usage the finishing attempt measured. Null means unavailable, never zero. */
export type BotUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
};

import { z } from "zod";

import { BOT_JOB_MAX_CHARACTERS } from "./appearance";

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
  /** Starting a session from a new-session card; longer than a read RPC. */
  sessionStartTimeoutMs: 20_000,
  /** One provider response body. */
  maxResponseBytes: 256 * 1024,
  /**
   * One streamed provider response, as raw event-stream bytes. Every chunk
   * repeats the response's ids and metadata (a few hundred bytes for a few
   * characters), so `maxOutputTokens` chunks need far more than
   * `maxResponseBytes`; the assembled answer is still held to that.
   */
  maxStreamBytes: 4 * 1024 * 1024,
  /** Characters of the final answer; the log allows 16,000. */
  maxAnswerChars: 15_000,
  /** At most one reply-stream broadcast this often while the answer is written. */
  replyStreamIntervalMs: 200,
  /** One reply-stream broadcast; a slower one is given up and its step stops streaming. */
  replyStreamSendTimeoutMs: 2_000,
} as const;

/**
 * Bounds for the cards and notices of earlier turns that ride along in a
 * turn's context as thread records (docs/architecture/bots.md, "What the
 * model sees"). Records share `BOT_TURN_LIMITS.maxContextChars` with the
 * messages; the newest member message is always kept. contracts.test.ts pins
 * the numbers and that a full set of records can never crowd out the longest
 * member message.
 */
export const BOT_CONTEXT_RECORD_LIMITS = {
  /** Records in one turn's context, newest first. */
  maxRecords: 20,
  /** Card and notice rows read for them (resolutions and skipped rows included). */
  maxRowsRead: 60,
  /** Code points of a card's drafted text before "… (N more characters)". */
  maxDraftedTextChars: 280,
  /** Code points of a card sentence or a notice. */
  maxSentenceChars: 300,
  /** Code points of a session title or factory name. */
  maxTitleChars: 120,
  /** Characters of one record as JSON; a longer record loses its optional text. */
  maxRecordChars: 1_200,
} as const;

/**
 * Bounds for the bot's notes (docs/architecture/bots.md, "Memory"). Mirrors
 * `internal.bot_note_limits()`; supabase/tests/bot_memory.sql and
 * contracts.test.ts pin both. A note is one line of at most `maxChars` code
 * points; a bot keeps at most `perBot` notes; a turn saves at most
 * `savesPerTurn`. The whole set stays near 10,000 characters of prompt.
 */
export const BOT_NOTE_LIMITS = {
  maxChars: 300,
  perBot: 30,
  savesPerTurn: 3,
} as const;

/**
 * Why a text cannot be a note, or null: `internal.bot_note_problem`, which is
 * `internal.bot_card_input_problem` on one line. Empty (only whitespace),
 * too long in code points, untrimmed, a control character (a line break
 * included), or an invisible or bidirectional formatting character.
 */
export type BotNoteProblem =
  | "empty"
  | "too_long"
  | "untrimmed"
  | "control_characters"
  | "invisible_characters";

/** The whitespace `bot_card_input_problem` treats as blank or untrimmed. */
const NOTE_SPACE = "\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff";
const NOTE_BLANK = new RegExp(`^[${NOTE_SPACE}]*$`, "u");
const NOTE_EDGE_SPACE = new RegExp(`^[${NOTE_SPACE}]|[${NOTE_SPACE}]$`, "u");

/**
 * Why a text cannot be a card's drafted (or sent) text, or null: mirrors
 * `internal.bot_card_input_problem(text, limit, single_line)`. A single line
 * also refuses newline and tab.
 */
export function botCardTextProblem(
  text: string,
  limit: number,
  singleLine = false,
): BotNoteProblem | null {
  if (NOTE_BLANK.test(text)) return "empty";
  if (codePointLength(text) > limit) return "too_long";
  if (NOTE_EDGE_SPACE.test(text)) return "untrimmed";
  if (
    (singleLine
      ? /[\u0000-\u001f\u007f-\u009f]/u
      : /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u
    ).test(text)
  )
    return "control_characters";
  if (/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/u.test(text))
    return "invisible_characters";
  return null;
}

export function botNoteProblem(text: string): BotNoteProblem | null {
  return botCardTextProblem(text, BOT_NOTE_LIMITS.maxChars, true);
}

/**
 * Bounds for the bot's rolling thread summary (docs/architecture/bots.md,
 * "Thread summary"). `maxChars` mirrors `internal.bot_thread_summary_limits()`;
 * supabase/tests/bot_thread_summary.sql and contracts.test.ts pin both. The
 * rest is the runner's: when a turn summarizes, how much one summary call
 * reads, and how long it may take.
 */
export const BOT_THREAD_SUMMARY_LIMITS = {
  /** Code points of the stored summary. */
  maxChars: 2_000,
  /** Messages older than the window and not yet covered before a turn summarizes. */
  minUncoveredMessages: 10,
  /** Oldest uncovered messages one summary call reads. */
  maxInputMessages: 40,
  /** Characters of message text one summary call reads (each message is clipped first). */
  maxInputChars: 24_000,
  /** Code points kept of one message before "… (N more characters)". */
  maxMessageChars: 2_000,
  /** Thread records of the summarized range one summary call reads. */
  maxRecords: 20,
  /** `max_tokens` for the summary call. */
  maxOutputTokens: 800,
  /** The summary call, inside the attempt's remaining budget. */
  requestTimeoutMs: 20_000,
  /** Less attempt budget than this left after the answer, and the summary waits for a later turn. */
  minRemainingMs: 8_000,
} as const;

/**
 * Why a text cannot be a summary, or null: `internal.bot_thread_summary_problem`,
 * the card-text rules with newlines and tabs allowed.
 */
export function botThreadSummaryProblem(text: string): BotNoteProblem | null {
  return botCardTextProblem(text, BOT_THREAD_SUMMARY_LIMITS.maxChars);
}

/** `get_bot_thread_summary`: the bot's summary as a turn reads it. */
export const botThreadSummaryStateSchema = z.object({
  summary: z.string().nullable(),
  covers_through_sequence: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  written_at: z.string().datetime({ offset: true }).nullable(),
});
export type BotThreadSummaryState = z.infer<typeof botThreadSummaryStateSchema>;

/** Why `save_bot_thread_summary` stored nothing. */
export const BOT_THREAD_SUMMARY_REFUSAL_CODES = [
  "invalid_summary",
  "stale",
  "not_forward",
] as const;

export const botThreadSummarySavedSchema = z.union([
  z.object({
    status: z.literal("saved"),
    replayed: z.boolean(),
    revision: z.number().int().positive(),
    covers_through_sequence: z.number().int().positive(),
  }),
  z.object({ status: z.literal("refused"), code: z.enum(BOT_THREAD_SUMMARY_REFUSAL_CODES) }),
]);

/** Why `save_bot_note` or `forget_bot_note` changed nothing. */
export const BOT_NOTE_REFUSAL_CODES = [
  "not_allowed_on_this_turn",
  "invalid_arguments",
  "duplicate",
  "limit_reached",
  "memory_full",
  "not_found",
] as const;
export type BotNoteRefusalCode = (typeof BOT_NOTE_REFUSAL_CODES)[number];

/** The workspace secret that holds the workspace's OpenRouter key. */
export const BOT_OPENROUTER_SECRET_NAME = "OPENROUTER_API_KEY";

/**
 * The longest `bots.instructions_md`, in code points: the column's own check,
 * which `set_bot_instructions` relies on. pgTAP and contracts.test.ts pin it.
 */
export const BOT_INSTRUCTIONS_MAX_CHARACTERS = 20_000;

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
  "bot_spend_limit_reached",
  "bot_call_limit_reached",
] as const;
export type BotTurnErrorCode = (typeof BOT_TURN_ERROR_CODES)[number];

/**
 * Failed turns the owner may retry with Try again: the failure may not happen
 * again. Missing, unreadable or rejected keys and missing credit need someone
 * to act first, and the notice says who; a canceled turn did not fail.
 * `bot_spend_limit_reached` and `bot_call_limit_reached` are not retryable
 * either: Try again would meet the same check until the member's oldest
 * spend ages out or an owner or admin changes the limit, so the notice says
 * when and who, and the member sends the message again.
 * `lease_expired` is written by lease recovery, not the runner. Mirrors
 * `internal.bot_turn_retryable_error_codes()`; pgTAP pins both lists.
 */
export const BOT_TURN_RETRYABLE_ERROR_CODES = [
  "provider_unavailable",
  "provider_invalid_response",
  "turn_timeout",
  "max_steps_exhausted",
  "message_conflict",
  "internal_error",
  "lease_expired",
] as const;
const retryableErrorCodes: ReadonlySet<string> = new Set(BOT_TURN_RETRYABLE_ERROR_CODES);

/** Whether a failed turn with this `error_code` offers Try again. */
export function botTurnErrorIsRetryable(code: string | null | undefined) {
  return typeof code === "string" && retryableErrorCodes.has(code);
}

/**
 * `bot_turns.error_code` of a turn its owner stopped (`stop_bot_turn`). The
 * turn is `canceled`, not `failed`: it offers no Try again and shows no error,
 * only that it was stopped. Paired with the fixed detail below; pgTAP
 * (`bot_turn_stop.sql`) and contracts.test.ts pin both.
 */
export const BOT_TURN_STOPPED_ERROR_CODE = "stopped_by_member";
export const BOT_TURN_STOPPED_ERROR_DETAIL = "You stopped this reply.";

/** Whether a turn ended because its owner stopped it. */
export function botTurnWasStopped(turn: { status: string; errorCode: string | null | undefined }) {
  return turn.status === "canceled" && turn.errorCode === BOT_TURN_STOPPED_ERROR_CODE;
}

/**
 * `payload.code` of the system notice a failed turn appends. The UI renders
 * `openrouter_key_required` as a call to action for workspace managers.
 */
export type BotNoticeCode =
  | "openrouter_key_required"
  | "openrouter_payment_required"
  | "bot_spend_limit"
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
  bot_spend_limit_reached:
    "Your bots reached this workspace's spending limit for the last 24 hours. A workspace owner or admin can change the limit in Workspace → Usage & retention.",
  bot_call_limit_reached:
    "Your bots reached this workspace's limit on model calls for the last 24 hours. A workspace owner or admin can change the limit in Workspace → Usage & retention.",
};

export function botNoticeCode(code: BotTurnErrorCode): BotNoticeCode {
  if (
    code === "openrouter_key_missing" ||
    code === "openrouter_key_unreadable" ||
    code === "openrouter_key_rejected"
  )
    return "openrouter_key_required";
  if (code === "openrouter_payment_required") return "openrouter_payment_required";
  if (code === "bot_spend_limit_reached" || code === "bot_call_limit_reached")
    return "bot_spend_limit";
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

/** One note as `begin_bot_turn` returns it. */
export const botTurnNoteSchema = z.object({
  id,
  note: z.string().refine((text) => botNoteProblem(text) === null),
  saved_at: instant,
});

/**
 * An exact OpenRouter model id, `<author>/<model>`, as `bots.model` stores it
 * (`bots_model_check`) and bot requests send it. The agent model catalog names
 * the same model `openrouter/<author>/<model>`.
 */
export const BOT_MODEL_ID_PATTERN =
  /^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?\/[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$/;
export const BOT_MODEL_ID_MAX_LENGTH = 160;

export const botTurnContextSchema = z.object({
  bot_id: id,
  /** Code points, as `bots_name_check` counts them. */
  bot_name: z
    .string()
    .min(1)
    .refine((text) => codePointLength(text) <= 80),
  /**
   * What the owner set the bot up for; empty when they said nothing. Absent
   * from a database before the profile migration. Code points, as the column.
   */
  bot_job: z
    .string()
    .refine((text) => Array.from(text).length <= BOT_JOB_MAX_CHARACTERS)
    .default(""),
  /**
   * The OpenRouter model the owner chose for the bot (`set_bot_model`); null
   * or absent (a database before the model migration) means the worker's
   * default.
   */
  model: z.string().max(BOT_MODEL_ID_MAX_LENGTH).regex(BOT_MODEL_ID_PATTERN).nullable().optional(),
  /**
   * The workspace's default bot model (`set_workspace_bot_model`), used when
   * the owner chose none; null or absent (a database before the workspace
   * model migration) means the worker's default.
   */
  workspace_model: z
    .string()
    .max(BOT_MODEL_ID_MAX_LENGTH)
    .regex(BOT_MODEL_ID_PATTERN)
    .nullable()
    .optional(),
  // Code points, as the column's check and the settings form count them:
  // `.max()` counts UTF-16 units and would refuse text the database accepted.
  instructions_md: z
    .string()
    .refine((text) => Array.from(text).length <= BOT_INSTRUCTIONS_MAX_CHARACTERS),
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
  /** The turn answers a member message, so it may propose actions. Absent means no. */
  writes_allowed: z.boolean().default(false),
  /**
   * The newest member message the turn answers, following retries; null when
   * it answers none. Absent from a database before the settings migration.
   */
  member_message_sequence: z.number().int().positive().nullable().optional(),
  /**
   * The bot's notes, oldest first. Absent from a database before the memory
   * migration. A note that breaks the bounds is dropped rather than failing
   * the turn: notes are data, never needed to answer.
   */
  notes: z
    .array(z.unknown())
    .max(BOT_NOTE_LIMITS.perBot)
    .default([])
    .transform((notes) =>
      notes.flatMap((note) => {
        const parsed = botTurnNoteSchema.safeParse(note);
        return parsed.success ? [parsed.data] : [];
      }),
    ),
});
export type BotTurnContext = z.infer<typeof botTurnContextSchema>;

export const botLogMessageSchema = z.object({
  /** Selected where a card must be joined with its `card_resolved` notice. */
  id: id.optional(),
  sequence: z.number().int().positive(),
  author: z.enum(["user", "bot", "system"]),
  kind: z.enum(["message", "tool_step", "card", "notice"]),
  body_md: z.string(),
  payload: z.record(z.unknown()),
  turn_id: id.nullable(),
  created_at: z.string().optional(),
});
export type BotLogMessage = z.infer<typeof botLogMessageSchema>;

/** Usage the finishing attempt measured. Null means unavailable, never zero. */
export type BotUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
};

/**
 * Actions the bot may propose on an existing session. The bot never performs
 * one: it appends a card, and the member's own route runs it on Confirm.
 */
export const BOT_SESSION_ACTIONS = ["approve", "retry", "cancel", "archive", "unarchive"] as const;
export type BotSessionAction = (typeof BOT_SESSION_ACTIONS)[number];

/**
 * Session actions whose card carries text the bot drafted (`payload.input`):
 * request_changes sends `input.feedback`, answer_clarification `input.answer`.
 */
export const BOT_SESSION_TEXT_ACTIONS = ["request_changes", "answer_clarification"] as const;
export type BotSessionTextAction = (typeof BOT_SESSION_TEXT_ACTIONS)[number];

/** Every action a `session_action` card may name. */
export type BotSessionCardAction = BotSessionAction | BotSessionTextAction;

/**
 * The longest drafted text a card carries, in Unicode code points (as the
 * routes count). Mirrors `internal.bot_card_input_limits()`: feedback and
 * answers are what the phase-action and specification routes accept; a title
 * is at most 200; a prompt at most 6,000, so the card fits its 32 KiB payload.
 */
export const BOT_CARD_INPUT_LIMITS = {
  feedback: 4_000,
  answer: 2_000,
  prompt: 6_000,
  title: 200,
} as const;
export type BotCardInputField = keyof typeof BOT_CARD_INPUT_LIMITS;

/** The longest clarification question a card shows (the column's own bound). */
export const BOT_CARD_QUESTION_MAX_CHARS = 800;

/** Code points, as the routes and `char_length` count them. */
export function codePointLength(text: string) {
  return Array.from(text).length;
}

/** Why `propose_bot_session_action` appended no card. */
export const BOT_CARD_REFUSAL_CODES = [
  "not_found",
  "invalid_state",
  "not_allowed",
  "budget_exhausted",
  "limit_reached",
  "not_allowed_on_this_turn",
  "invalid_arguments",
] as const;
export type BotCardRefusalCode = (typeof BOT_CARD_REFUSAL_CODES)[number];

/** How the member resolved a card (`resolve_bot_card`). */
export const BOT_CARD_OUTCOMES = ["confirmed", "dismissed", "failed"] as const;
export type BotCardOutcome = (typeof BOT_CARD_OUTCOMES)[number];

/**
 * `payload` of a `session_action` card message (author bot) as
 * `propose_bot_session_action` writes it, version 1. `body_md` is one plain sentence built in SQL from
 * database values. `request_id` is the command idempotency key for routes that
 * take one; `resolution_request_id` keys the card's single `card_resolved`
 * notice. Both derive from (turn, step). `expected` holds only the fields the
 * action uses: approve has the stage, artifact, version and review revision;
 * retry the failed run; cancel the active run and `cancel_via` (`session` for a
 * generating session, `run` for a re-run queued after a rejection); archive
 * `archived_at: null` and the active run it would stop, if any; unarchive the
 * exact `archived_at`; request_changes the same fields as approve;
 * answer_clarification those plus `clarification_id` and the whole `question`.
 * The text actions carry the drafted text in `input`, exactly as Confirm sends
 * it. Readers ignore fields they do not know and show a card whose action they
 * do not know as plain text.
 */
export type BotSessionActionCardPayload = {
  card: "session_action";
  version: 1;
  action: BotSessionCardAction;
  step: number;
  request_id: string;
  resolution_request_id: string;
  expires_at: string;
  session: {
    id: string;
    number: number;
    title: string;
    path: string;
    workspace_id: string;
    factory_id: string;
  };
  expected: {
    stage_id?: string;
    stage_slug?: string | null;
    stage_name?: string | null;
    artifact_id?: string;
    artifact_version?: number;
    review_revision?: number;
    run_id?: string | null;
    run_status?: string;
    cancel_via?: "session" | "run";
    archived_at?: string | null;
    clarification_id?: string;
    question?: string;
  };
  input?: { feedback: string } | { answer: string };
};

/**
 * `payload` of a `new_session` card (action create_session), version 1: a
 * session the member may start in `factory` with the drafted `input`. The card
 * names no session. `expected.scope` is `factory` when the factory has a
 * published definition (Confirm sends its id and `definition_digest`, which
 * POST /api/sessions checks) and `workspace_default` for the workspace's
 * default factory without one (Confirm sends neither, as the New session
 * dialog does). `input.title` is null when the bot drafted none.
 */
export type BotNewSessionCardPayload = {
  card: "new_session";
  version: 1;
  action: "create_session";
  step: number;
  request_id: string;
  resolution_request_id: string;
  expires_at: string;
  workspace: { id: string; slug: string };
  factory: { id: string; slug: string; name: string; is_default: boolean };
  expected: { scope: "factory" | "workspace_default"; definition_digest: string | null };
  input: { title: string | null; prompt: string };
};

/** `payload` of the system notice `resolve_bot_card` appends (turn_id null). */
export type BotCardResolutionPayload = {
  code: "card_resolved";
  card_message_id: string;
  outcome: BotCardOutcome;
  result_code: string | null;
  /**
   * The text the member's browser sent for a confirmed or failed text card
   * (feedback, answer or prompt), present only when it differs from the
   * drafted text: the member edited it. Absent on every older notice.
   */
  sent_text?: string;
  /** Present when the worker started the new-session card. */
  session_number?: number;
  session_path?: string;
};

/**
 * `payload.event` of a session-event notice (`payload.code = "session_event"`),
 * written by `internal.deliver_bot_session_event` (docs/architecture/bots.md).
 */
export const BOT_SESSION_EVENTS = [
  "review_ready",
  "clarification_asked",
  "run_failed",
  "session_done",
] as const;
export type BotSessionEvent = (typeof BOT_SESSION_EVENTS)[number];

/** `payload.reason` of a `run_failed` notice. */
export const BOT_RUN_FAILURE_REASONS = ["run_error", "budget_exhausted"] as const;
export type BotRunFailureReason = (typeof BOT_RUN_FAILURE_REASONS)[number];

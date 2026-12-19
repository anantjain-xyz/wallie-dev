import { z } from "zod";

import {
  BOT_OPENROUTER_SECRET_NAME,
  BOT_TURN_ERROR_CODES,
  botNoticeCode,
  type BotNoticeCode,
  type BotTurnErrorCode,
} from "@/lib/bots/contracts";

/**
 * The one place the chat reads `bot_messages.payload`. The turn runner
 * (`src/lib/bots/worker.ts`) writes the shapes and `@/lib/bots/contracts` owns
 * their codes. Parsing stays tolerant: unknown fields are ignored and an
 * unrecognised shape becomes a generic view, never an error, so an older or
 * newer runner cannot break the thread.
 *
 * - `tool_step` (author bot): `body_md` is the step's summary ("Read session #12");
 *   payload `{ tool, arguments: { [name]: string | number | boolean }, status:
 *   "succeeded" | "failed", error_code?, step }`.
 * - `notice` (author system, the turn's final message when it fails): `body_md` is
 *   `BOT_TURN_ERROR_DETAILS[error_code]`; payload `{ code: BotNoticeCode,
 *   error_code: BotTurnErrorCode, final: true, step }`, plus `secret_name` and
 *   `settings` for `openrouter_key_required`.
 */

const TEXT_LIMIT = 300;
const ARGUMENT_LIMIT = 6;

function clip(value: string, limit = TEXT_LIMIT) {
  const collapsed = value.replace(/\s+/gu, " ").trim();
  const points = Array.from(collapsed);
  return points.length > limit ? `${points.slice(0, limit - 1).join("")}…` : collapsed;
}

const text = z
  .string()
  .transform((value) => clip(value))
  .pipe(z.string().min(1))
  .optional()
  .catch(undefined);

const codeSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_.-]{0,63}$/u)
  .optional()
  .catch(undefined);

const secretNameSchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{0,63}$/u)
  .optional()
  .catch(undefined);

const looseObject = z.record(z.string(), z.unknown()).catch({});

export type BotToolStepStatus = "succeeded" | "failed" | "unknown";

export type BotToolStep = {
  tool: string | null;
  status: BotToolStepStatus;
  /** The runner's summary (`body_md`), e.g. "Read session #12". */
  summary: string | null;
  /** Compact `name: value` rendering of the logged arguments, or null when there are none. */
  arguments: string | null;
  /** Why a failed step failed (`invalid_arguments`, `not_found`, …), when the runner said. */
  errorCode: string | null;
};

/**
 * How the chat presents a notice or a failed turn: the two credential cases get
 * their own call to action, every other runner code is a plain failure, and a
 * notice this build cannot classify is `generic`.
 */
export type BotNoticeKind = BotNoticeCode | "generic";

export type BotNotice = {
  kind: BotNoticeKind;
  /** The runner's `BotTurnErrorCode`, or the raw notice code for an unknown notice. */
  errorCode: string | null;
  /** The workspace secret to add, for `openrouter_key_required`. */
  secretName: string | null;
};

const NOTICE_KINDS: ReadonlySet<string> = new Set<BotNoticeCode>([
  "openrouter_key_required",
  "openrouter_payment_required",
  "bot_turn_failed",
]);
const TURN_ERROR_CODES: ReadonlySet<string> = new Set(BOT_TURN_ERROR_CODES);

function isTurnErrorCode(code: string): code is BotTurnErrorCode {
  return TURN_ERROR_CODES.has(code);
}

function argumentValue(value: unknown) {
  if (typeof value === "string") return clip(value, 60);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return null;
}

function formatArguments(value: unknown) {
  const entries = Object.entries(looseObject.parse(value)).flatMap(([name, raw]) => {
    const key = codeSchema.parse(name);
    const rendered = argumentValue(raw);
    return key && rendered !== null ? [`${key}: ${rendered}`] : [];
  });
  if (!entries.length) return null;
  const shown = entries.slice(0, ARGUMENT_LIMIT).join(", ");
  return entries.length > ARGUMENT_LIMIT ? `${shown}, …` : shown;
}

export function parseBotToolStep(payload: unknown, bodyMd?: string | null): BotToolStep {
  const raw = looseObject.parse(payload);
  const status = text.parse(raw.status);
  return {
    tool: codeSchema.parse(raw.tool) ?? null,
    status: status === "succeeded" || status === "failed" ? status : "unknown",
    summary: text.parse(bodyMd) ?? null,
    arguments: formatArguments(raw.arguments),
    errorCode: codeSchema.parse(raw.error_code) ?? null,
  };
}

/** The notice kind for a turn's `error_code`, so a turn outcome and a notice read alike. */
export function botNoticeKindForError(errorCode: string | null | undefined): BotNoticeKind {
  if (!errorCode) return "generic";
  return isTurnErrorCode(errorCode) ? botNoticeCode(errorCode) : "bot_turn_failed";
}

export function parseBotNotice(payload: unknown): BotNotice {
  const raw = looseObject.parse(payload);
  const code = codeSchema.parse(raw.code);
  const errorCode = codeSchema.parse(raw.error_code) ?? null;
  const kind: BotNoticeKind =
    code && NOTICE_KINDS.has(code)
      ? (code as BotNoticeCode)
      : errorCode
        ? botNoticeKindForError(errorCode)
        : "generic";
  return {
    kind,
    errorCode: errorCode ?? code ?? null,
    secretName:
      kind === "openrouter_key_required"
        ? (secretNameSchema.parse(raw.secret_name) ?? BOT_OPENROUTER_SECRET_NAME)
        : null,
  };
}

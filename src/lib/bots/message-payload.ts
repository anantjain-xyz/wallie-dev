import { z } from "zod";

import {
  BOT_CARD_INPUT_LIMITS,
  BOT_CARD_OUTCOMES,
  BOT_CARD_QUESTION_MAX_CHARS,
  BOT_OPENROUTER_SECRET_NAME,
  BOT_RUN_FAILURE_REASONS,
  BOT_SESSION_ACTIONS,
  BOT_SESSION_EVENTS,
  BOT_SESSION_TEXT_ACTIONS,
  BOT_TURN_ERROR_CODES,
  botCardTextProblem,
  botNoteProblem,
  botNoticeCode,
  codePointLength,
  type BotCardOutcome,
  type BotNoticeCode,
  type BotRunFailureReason,
  type BotSessionCardAction,
  type BotSessionEvent,
  type BotTurnErrorCode,
} from "./contracts";

/**
 * The one place `bot_messages.payload` is read: the chat renders it and the
 * turn runner turns earlier cards and notices into context records
 * (`./records.ts`). The runner (`./worker.ts`) and the SQL RPCs write the
 * shapes and `./contracts` owns their codes. Parsing stays tolerant: unknown fields are ignored and an
 * unrecognised shape becomes a generic view, never an error, so an older or
 * newer runner cannot break the thread.
 *
 * - `tool_step` (author bot): `body_md` is the step's summary ("Read session #12");
 *   payload `{ tool, arguments: { [name]: string | number | boolean }, status:
 *   "succeeded" | "failed", error_code?, step }`.
 * - `notice` (author system, the turn's final message when it fails): `body_md` is
 *   `BOT_TURN_ERROR_DETAILS[error_code]`; payload `{ code: BotNoticeCode,
 *   error_code: BotTurnErrorCode, final: true, step }`, plus `secret_name` and
 *   `settings` for `openrouter_key_required`, and `retry_at` (when the member's
 *   oldest counted spend ages out; null if unknown) and `settings` for
 *   `bot_spend_limit`.
 * - `card` (author bot, written by `propose_bot_session_action`): see `parseBotCard`.
 * - `notice` (author system, turn null, written by `resolve_bot_card`, and by
 *   the workers that started sessions from cards): payload
 *   `{ code: "card_resolved", card_message_id, outcome, result_code, sent_text?,
 *   session_number?, session_path? }`; see `parseBotCardResolution`.
 * - `notice` (author system, turn null, written by the session-event drain): payload
 *   `{ code: "session_event", event, session: { id, number, title, path }, ... }`;
 *   see `parseBotSessionEventNotice`.
 * - `notice` (author system, written by the memory RPCs): payload `{ code:
 *   "memory_saved" | "memory_forgotten", note_id, note, by?, step? }`; see
 *   `parseBotMemoryNotice`.
 * - `notice` (author system, written by `start_bot_session`): payload `{ code:
 *   "session_started", step, session: { id, number, title, path }, factory: {
 *   slug, name }, input: { title, prompt } }`; see `parseBotSessionStart`.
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

const instantSchema = z.string().datetime({ offset: true }).optional().catch(undefined);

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
  /**
   * For `bot_spend_limit`: when enough of the member's last 24 hours of spend
   * ages out to allow a model call again, if nothing more is spent. Null when
   * the runner did not say. Absent for every other kind.
   */
  retryAt?: string | null;
};

const NOTICE_KINDS: ReadonlySet<string> = new Set<BotNoticeCode>([
  "openrouter_key_required",
  "openrouter_payment_required",
  "bot_spend_limit",
  "bot_turn_failed",
]);
const TURN_ERROR_CODES: ReadonlySet<string> = new Set(BOT_TURN_ERROR_CODES);

export function isTurnErrorCode(code: string): code is BotTurnErrorCode {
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
    ...(kind === "bot_spend_limit" ? { retryAt: instantSchema.parse(raw.retry_at) ?? null } : {}),
  };
}

/**
 * A `card` message (author bot), version 1 of two kinds: `session_action`
 * (`BotSessionActionCardPayload`), an action on an existing session, and
 * `new_session` (`BotNewSessionCardPayload`), a session the member may start.
 * The member confirms or dismisses either. A card this build cannot act on (a
 * newer kind, version or action, or a payload missing what its action needs,
 * or drafted text that is not exactly sendable) parses as `unknown` and shows
 * its sentence without buttons, so it can never call a route with guessed
 * identities or altered text.
 */
export type BotSessionCard = {
  kind: "session_action";
  action: BotSessionCardAction;
  /** The proposal as one sentence (`body_md`), written in SQL from database values. */
  sentence: string;
  /** Command idempotency key for routes that take one (session cancel). */
  requestId: string;
  /** After this the card only offers to open the session. */
  expiresAt: string;
  session: {
    id: string;
    number: number;
    title: string;
    /** Same-origin path to the session page. */
    path: string;
    workspaceId: string;
  };
  expected: BotSessionCardExpected;
  /**
   * The text the bot drafted, exactly as Confirm sends it: the feedback of
   * request_changes or the answer of answer_clarification; null otherwise.
   */
  text: string | null;
};

/** A new session the bot proposed (`new_session`, action create_session). */
export type BotNewSessionCard = {
  kind: "new_session";
  action: "create_session";
  sentence: string;
  /** The session-creation request id: a second Confirm returns the same session. */
  requestId: string;
  expiresAt: string;
  workspace: { id: string; slug: string };
  factory: { id: string; slug: string; name: string; isDefault: boolean };
  expected: { scope: "factory" | "workspace_default"; definitionDigest: string | null };
  /** Exactly what Confirm sends: `title` null when the bot drafted none. */
  input: { title: string | null; prompt: string };
};

export type BotSessionCardExpected = {
  stageId: string | null;
  stageName: string | null;
  artifactId: string | null;
  artifactVersion: number | null;
  reviewRevision: number | null;
  runId: string | null;
  runStatus: string | null;
  cancelVia: "session" | "run" | null;
  archivedAt: string | null;
  clarificationId: string | null;
  /** The whole clarification question, unshortened (at most 800 characters). */
  question: string | null;
};

export type BotCard =
  | BotSessionCard
  | BotNewSessionCard
  | { kind: "unknown"; sentence: string | null };

/** The `card_resolved` notice `resolve_bot_card` appends; it resolves a card and is not a row. */
export type BotCardResolution = {
  cardMessageId: string;
  outcome: BotCardOutcome;
  resultCode: string | null;
  /**
   * What the member sent for a text card when they edited the drafted text
   * before confirming; null when the drafted text was sent unchanged, nothing
   * was sent, or the notice predates edits.
   */
  sentText: string | null;
  /** Path of the session a new-session card started, when the notice stored it. */
  sessionPath: string | null;
  sessionNumber: number | null;
};

const uuidSchema = z.string().uuid().optional().catch(undefined);
const integerSchema = z.number().int().safe().optional().catch(undefined);
const timestampSchema = z
  .string()
  .refine((value) => Number.isFinite(Date.parse(value)))
  .optional()
  .catch(undefined);
const SESSION_PATH = /^\/w\/[A-Za-z0-9][A-Za-z0-9_-]*\/sessions\/-?[0-9]+$/u;
const SESSION_ACTIONS: ReadonlySet<string> = new Set([
  ...BOT_SESSION_ACTIONS,
  ...BOT_SESSION_TEXT_ACTIONS,
]);
const WORKSPACE_SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]*$/u;
const FACTORY_SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/u;
const DIGEST = /^[0-9a-f]{64}$/u;

/**
 * Text shown exactly as stored and sent, or undefined when it is not text the
 * card may send: empty, over the limit, with untrimmed ends, a carriage return,
 * other control characters or (for a single line) a newline or tab, or
 * invisible formatting characters. Mirrors `internal.bot_card_input_problem`;
 * a card with such text loses its buttons instead of being repaired.
 */
function exactText(value: unknown, limit: number, singleLine = false): string | undefined {
  return typeof value === "string" && botCardTextProblem(value, limit, singleLine) === null
    ? value
    : undefined;
}
const CARD_OUTCOMES: ReadonlySet<string> = new Set(BOT_CARD_OUTCOMES);

function parseExpected(value: unknown): BotSessionCardExpected {
  const raw = looseObject.parse(value);
  const cancelVia =
    raw.cancel_via === "session" || raw.cancel_via === "run" ? raw.cancel_via : null;
  return {
    stageId: uuidSchema.parse(raw.stage_id) ?? null,
    stageName: text.parse(raw.stage_name) ?? text.parse(raw.stage_slug) ?? null,
    artifactId: uuidSchema.parse(raw.artifact_id) ?? null,
    artifactVersion: integerSchema.parse(raw.artifact_version) ?? null,
    reviewRevision: integerSchema.parse(raw.review_revision) ?? null,
    runId: uuidSchema.parse(raw.run_id) ?? null,
    runStatus: codeSchema.parse(raw.run_status) ?? null,
    cancelVia,
    archivedAt: timestampSchema.parse(raw.archived_at) ?? null,
    clarificationId: uuidSchema.parse(raw.clarification_id) ?? null,
    question: exactQuestion(raw.question) ?? null,
  };
}

/** A question is shown whole; only its length is checked (it is not sent). */
function exactQuestion(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  return codePointLength(value) <= BOT_CARD_QUESTION_MAX_CHARS ? value : undefined;
}

/** Whether `expected` holds every identity the action's route needs. */
function actionable(action: BotSessionCardAction, expected: BotSessionCardExpected) {
  switch (action) {
    case "approve":
    case "request_changes":
      return Boolean(
        expected.stageId &&
        expected.artifactId &&
        expected.artifactVersion !== null &&
        expected.reviewRevision !== null,
      );
    case "retry":
      return Boolean(expected.runId);
    case "cancel":
      return Boolean(expected.runId && expected.cancelVia);
    case "archive":
      return true;
    case "unarchive":
      return Boolean(expected.archivedAt);
    case "answer_clarification":
      return Boolean(
        expected.clarificationId &&
        expected.question &&
        expected.artifactId &&
        expected.artifactVersion !== null &&
        expected.reviewRevision !== null,
      );
  }
}

/** The drafted text of a text action, null for the others, undefined when unusable. */
function cardText(action: BotSessionCardAction, value: unknown): string | null | undefined {
  const input = looseObject.parse(value);
  if (action === "request_changes")
    return exactText(input.feedback, BOT_CARD_INPUT_LIMITS.feedback);
  if (action === "answer_clarification")
    return exactText(input.answer, BOT_CARD_INPUT_LIMITS.answer);
  return null;
}

function parseNewSessionCard(raw: Record<string, unknown>, sentence: string | null): BotCard {
  const unknown: BotCard = { kind: "unknown", sentence };
  const requestId = uuidSchema.parse(raw.request_id);
  const expiresAt = timestampSchema.parse(raw.expires_at);
  const workspace = looseObject.parse(raw.workspace);
  const factory = looseObject.parse(raw.factory);
  const expected = looseObject.parse(raw.expected);
  const input = looseObject.parse(raw.input);
  const workspaceId = uuidSchema.parse(workspace.id);
  const workspaceSlug =
    typeof workspace.slug === "string" && WORKSPACE_SLUG.test(workspace.slug)
      ? workspace.slug
      : null;
  const factoryId = uuidSchema.parse(factory.id);
  const factorySlug =
    typeof factory.slug === "string" && FACTORY_SLUG.test(factory.slug) ? factory.slug : null;
  const scope =
    expected.scope === "factory" || expected.scope === "workspace_default" ? expected.scope : null;
  const digest =
    typeof expected.definition_digest === "string" && DIGEST.test(expected.definition_digest)
      ? expected.definition_digest
      : null;
  const prompt = exactText(input.prompt, BOT_CARD_INPUT_LIMITS.prompt);
  const title =
    input.title === null || input.title === undefined
      ? null
      : exactText(input.title, BOT_CARD_INPUT_LIMITS.title, true);
  if (
    raw.action !== "create_session" ||
    !sentence ||
    !requestId ||
    !uuidSchema.parse(raw.resolution_request_id) ||
    !expiresAt ||
    !workspaceId ||
    !workspaceSlug ||
    !factoryId ||
    !factorySlug ||
    !scope ||
    (scope === "factory") !== (digest !== null) ||
    (scope === "workspace_default" && factory.is_default !== true) ||
    prompt === undefined ||
    title === undefined
  )
    return unknown;
  return {
    kind: "new_session",
    action: "create_session",
    sentence,
    requestId,
    expiresAt,
    workspace: { id: workspaceId, slug: workspaceSlug },
    factory: {
      id: factoryId,
      slug: factorySlug,
      name: text.parse(factory.name) ?? factorySlug,
      isDefault: factory.is_default === true,
    },
    expected: { scope, definitionDigest: digest },
    input: { title, prompt },
  };
}

/** The session a card, notice or brief links to; null when any part of the link is missing. */
function sessionReference(value: unknown) {
  const session = looseObject.parse(value);
  const id = uuidSchema.parse(session.id);
  const number = integerSchema.parse(session.number);
  const path =
    typeof session.path === "string" && SESSION_PATH.test(session.path) ? session.path : null;
  if (!id || number === undefined || !path) return null;
  return { id, number, title: text.parse(session.title) ?? `Session #${number}`, path };
}

export function parseBotCard(payload: unknown, bodyMd?: string | null): BotCard {
  const raw = looseObject.parse(payload);
  const sentence = text.parse(bodyMd) ?? null;
  const unknown: BotCard = { kind: "unknown", sentence };
  if (raw.version !== 1) return unknown;
  if (raw.card === "new_session") return parseNewSessionCard(raw, sentence);
  if (raw.card !== "session_action") return unknown;
  const action =
    typeof raw.action === "string" && SESSION_ACTIONS.has(raw.action) ? raw.action : null;
  const session = sessionReference(raw.session);
  const requestId = uuidSchema.parse(raw.request_id);
  const expiresAt = timestampSchema.parse(raw.expires_at);
  const workspaceId = uuidSchema.parse(looseObject.parse(raw.session).workspace_id);
  if (
    !action ||
    !sentence ||
    !requestId ||
    !uuidSchema.parse(raw.resolution_request_id) ||
    !expiresAt ||
    !session ||
    !workspaceId
  ) {
    return unknown;
  }
  const expected = parseExpected(raw.expected);
  const typedAction = action as BotSessionCardAction;
  if (!actionable(typedAction, expected)) return unknown;
  const draftedText = cardText(typedAction, raw.input);
  if (draftedText === undefined) return unknown;
  return {
    kind: "session_action",
    action: typedAction,
    sentence,
    requestId,
    expiresAt,
    session: { ...session, workspaceId },
    expected,
    text: draftedText,
  };
}

/** The resolution a system notice records, or null when the notice is anything else. */
export function parseBotCardResolution(payload: unknown): BotCardResolution | null {
  const raw = looseObject.parse(payload);
  if (raw.code !== "card_resolved") return null;
  const cardMessageId = uuidSchema.parse(raw.card_message_id);
  const outcome =
    typeof raw.outcome === "string" && CARD_OUTCOMES.has(raw.outcome) ? raw.outcome : null;
  if (!cardMessageId || !outcome) return null;
  return {
    cardMessageId,
    outcome: outcome as BotCardOutcome,
    resultCode: codeSchema.parse(raw.result_code) ?? null,
    // `resolve_bot_card` checked it against the card's own limit; the longest is the prompt's.
    sentText: exactText(raw.sent_text, BOT_CARD_INPUT_LIMITS.prompt) ?? null,
    sessionPath:
      typeof raw.session_path === "string" && SESSION_PATH.test(raw.session_path)
        ? raw.session_path
        : null,
    sessionNumber:
      typeof raw.session_number === "number" && Number.isSafeInteger(raw.session_number)
        ? raw.session_number
        : null,
  };
}

/**
 * A session-event notice: Wallie telling the owner that a session they can act
 * on changed (docs/architecture/bots.md, "Session events"). The sentence is
 * `body_md`, written in SQL from database values; the payload only adds the
 * session link. A notice this build cannot read (an unknown event, a missing
 * or foreign path) parses as null and shows as plain text.
 */
export type BotSessionEventNotice = {
  event: BotSessionEvent;
  /** The notice as one sentence (`body_md`). */
  sentence: string;
  session: {
    id: string;
    number: number;
    title: string;
    /** Same-origin path to the session page. */
    path: string;
  };
  stageName: string | null;
  /** Why a `run_failed` notice was sent. */
  reason: BotRunFailureReason | null;
  /**
   * The artifact a `review_ready` or `clarification_asked` notice is about;
   * null for other events and for notices that did not name one.
   */
  artifactId: string | null;
  /** The question a `clarification_asked` notice is about; null otherwise. */
  clarificationId: string | null;
};

const SESSION_EVENTS: ReadonlySet<string> = new Set(BOT_SESSION_EVENTS);
const RUN_FAILURE_REASONS: ReadonlySet<string> = new Set(BOT_RUN_FAILURE_REASONS);

export function parseBotSessionEventNotice(
  payload: unknown,
  bodyMd?: string | null,
): BotSessionEventNotice | null {
  const raw = looseObject.parse(payload);
  if (raw.code !== "session_event") return null;
  const event =
    typeof raw.event === "string" && SESSION_EVENTS.has(raw.event)
      ? (raw.event as BotSessionEvent)
      : null;
  const sentence = text.parse(bodyMd);
  const session = sessionReference(raw.session);
  if (!event || !sentence || !session) return null;
  const stage = looseObject.parse(raw.stage);
  const reason =
    event === "run_failed" && typeof raw.reason === "string" && RUN_FAILURE_REASONS.has(raw.reason)
      ? (raw.reason as BotRunFailureReason)
      : null;
  return {
    event,
    sentence,
    session,
    stageName: text.parse(stage.name) ?? text.parse(stage.slug) ?? null,
    reason,
    artifactId: uuidSchema.parse(looseObject.parse(raw.artifact).id) ?? null,
    clarificationId:
      event === "clarification_asked" ? (uuidSchema.parse(raw.clarification_id) ?? null) : null,
  };
}

/**
 * A memory notice (docs/architecture/bots.md, "Memory"): a note saved by the
 * bot (`memory_saved`) or forgotten by the bot or the member
 * (`memory_forgotten`). `note` is the text as it was saved; a notice whose
 * text breaks the note rules (`botNoteProblem`) shows that text clipped to one
 * line instead, never as Markdown. Null for any other notice.
 */
export type BotMemoryNotice = {
  change: "saved" | "forgotten";
  noteId: string;
  note: string;
  /** Who forgot it; null for a saved note. */
  by: "wallie" | "member" | null;
};

export function parseBotMemoryNotice(payload: unknown): BotMemoryNotice | null {
  const raw = looseObject.parse(payload);
  const change =
    raw.code === "memory_saved" ? "saved" : raw.code === "memory_forgotten" ? "forgotten" : null;
  const noteId = uuidSchema.parse(raw.note_id);
  if (!change || !noteId || typeof raw.note !== "string") return null;
  const note = botNoteProblem(raw.note) === null ? raw.note : text.parse(raw.note);
  if (!note) return null;
  const by =
    change === "forgotten"
      ? raw.by === "member"
        ? "member"
        : raw.by === "wallie"
          ? "wallie"
          : null
      : null;
  return { change, noteId: noteId.toLowerCase(), note, by };
}

/**
 * A session the bot started because the member asked for it
 * (docs/architecture/bots.md, "Starting a session"). It says what happened:
 * nothing in it waits for the member. Null for any other notice, and for one
 * this build cannot read, which then shows its sentence.
 */
export type BotSessionStart = {
  session: { id: string; number: number; title: string; path: string };
  factory: { slug: string; name: string };
  /** The prompt the bot drafted and the session started with. */
  prompt: string;
};

export function parseBotSessionStart(payload: unknown): BotSessionStart | null {
  const raw = looseObject.parse(payload);
  if (raw.code !== "session_started") return null;
  const session = sessionReference(raw.session);
  const factory = looseObject.parse(raw.factory);
  const slug =
    typeof factory.slug === "string" && FACTORY_SLUG.test(factory.slug) ? factory.slug : null;
  const prompt = exactText(looseObject.parse(raw.input).prompt, BOT_CARD_INPUT_LIMITS.prompt);
  if (!session || !slug || prompt === undefined) return null;
  return { session, factory: { slug, name: text.parse(factory.name) ?? slug }, prompt };
}

/**
 * The mark of a brief (docs/architecture/bots.md, "Briefs"): a bot `message`
 * written on a session-event turn carries `payload.brief = {notice_message_id,
 * event, session}`. The chat labels it with the session link; later turns see
 * it as a `brief` thread record. Null for every other message, and for a mark
 * this build cannot read (an unknown event, a missing or foreign path), which
 * then shows as an ordinary answer.
 */
export type BotBrief = {
  event: BotSessionEvent;
  session: { id: string; number: number; title: string; path: string };
};

export function parseBotBrief(payload: unknown): BotBrief | null {
  const raw = looseObject.parse(looseObject.parse(payload).brief);
  const event =
    typeof raw.event === "string" && SESSION_EVENTS.has(raw.event)
      ? (raw.event as BotSessionEvent)
      : null;
  const session = sessionReference(raw.session);
  if (!event || !session) return null;
  return {
    event,
    session,
  };
}

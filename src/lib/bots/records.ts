import { BOT_CONTEXT_RECORD_LIMITS, type BotLogMessage } from "./contracts";
import {
  isTurnErrorCode,
  parseBotBrief,
  parseBotCard,
  parseBotCardResolution,
  parseBotMemoryNotice,
  parseBotSessionEventNotice,
  parseBotSessionStart,
  type BotCardResolution,
} from "./message-payload";

/**
 * Thread records: the cards and notices of earlier turns, as the member saw
 * them, compacted for the model's context (docs/architecture/bots.md, "What
 * the model sees"). A record is plain data built from a stored row with the
 * chat's own parsers; prompt.ts classifies it as untrusted and lists it in
 * the system message in thread order, grouped after the member message it
 * followed, never in a user or assistant turn.
 *
 * - A card says what it proposes (action, session number and title or the
 *   factory, the start of any drafted text) and its current outcome, joined
 *   from its `card_resolved` notice. When the member edited the drafted text
 *   before confirming, it says so (`edited_by_member`) and how the text they
 *   actually sent starts (`sent_text_start`), so the model never takes its
 *   own draft for what was sent.
 * - A session-event notice says its event, session and sentence.
 * - A started session says its number, title, path and factory, and how the
 *   prompt it started with begins.
 * - A failed reply says its error code and the runner's fixed text.
 * - A `card_resolved` notice is the card's outcome, and also a short
 *   `card_outcome` record where it happened. Tool steps are not records.
 * - A memory notice says a note was saved or forgotten, by its id, and never
 *   its text: the notes block has the text of every note still kept, and a
 *   forgotten note's text must not come back.
 * - A brief (a bot message written on a session-event turn) says its event,
 *   session and how it starts. It is a record, not an assistant turn: it
 *   answered no member message, and it was written from session data.
 */

/**
 * How a card ended, as the chat shows it: `waiting` can still be confirmed;
 * every other outcome is final. `unconfirmed` is a failure whose answer never
 * proved whether the action happened; `expired` passed `expires_at` without a
 * resolution; `not_confirmable` is a card this build cannot act on.
 */
export type BotRecordCardOutcome =
  | "waiting"
  | "confirmed"
  | "dismissed"
  | "failed"
  | "unconfirmed"
  | "expired"
  | "not_confirmable";

export type BotContextRecord = {
  sequence: number;
  /** One record, compact JSON, at most `maxRecordChars`. */
  json: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const CODE = /^[a-z0-9][a-z0-9_.-]{0,63}$/u;

/**
 * The first `limit` code points of `value`, and when it is longer an explicit
 * marker of how much was cut: the model only needs to know what was proposed.
 */
export function clipRecordText(value: string, limit: number) {
  const points = Array.from(value);
  if (points.length <= limit) return value;
  const more = points.length - limit;
  return `${points.slice(0, limit).join("").trimEnd()}… (${more} more ${more === 1 ? "character" : "characters"})`;
}

function clipLine(value: string, limit: number) {
  return clipRecordText(value.replace(/\s+/gu, " ").trim(), limit);
}

function minute(createdAt: string | undefined) {
  if (!createdAt) return undefined;
  const at = Date.parse(createdAt);
  return Number.isFinite(at) ? `${new Date(at).toISOString().slice(0, 16)}Z` : undefined;
}

/** The `resolution_request_id` of a card row, which keys its `card_resolved` notice. */
export function cardResolutionRequestId(row: BotLogMessage) {
  const value = row.payload.resolution_request_id;
  return row.kind === "card" && typeof value === "string" && UUID.test(value) ? value : null;
}

/**
 * The resolutions among `rows`, by card message id. A notice counts only when
 * it is a system `card_resolved` notice.
 */
export function cardResolutionsById(rows: readonly BotLogMessage[]) {
  const resolutions = new Map<string, BotCardResolution>();
  for (const row of rows) {
    if (row.author !== "system" || row.kind !== "notice") continue;
    const resolution = parseBotCardResolution(row.payload);
    if (resolution) resolutions.set(resolution.cardMessageId.toLowerCase(), resolution);
  }
  return resolutions;
}

function cardOutcome(
  resolution: BotCardResolution | undefined,
  expiresAt: string | null,
  now: Date,
): { outcome: BotRecordCardOutcome; reason?: string } {
  if (resolution) {
    if (resolution.outcome === "failed" && resolution.resultCode === "unconfirmed")
      return { outcome: "unconfirmed" };
    return {
      outcome: resolution.outcome,
      // A confirmed card has a code only when its action fell short, e.g. feedback without a rerun.
      ...(resolution.resultCode ? { reason: resolution.resultCode } : {}),
    };
  }
  if (expiresAt === null) return { outcome: "not_confirmable" };
  return Date.parse(expiresAt) <= now.getTime() ? { outcome: "expired" } : { outcome: "waiting" };
}

/** What a record says about an edited text card: the text the member sent, not the draft. */
function sentTextFields(resolution: BotCardResolution | undefined, withText: boolean) {
  if (!resolution?.sentText) return {};
  return {
    edited_by_member: true,
    ...(withText
      ? {
          sent_text_start: clipRecordText(
            resolution.sentText,
            BOT_CONTEXT_RECORD_LIMITS.maxDraftedTextChars,
          ),
        }
      : {}),
  };
}

function cardRecord(row: BotLogMessage, resolution: BotCardResolution | undefined, now: Date) {
  const limits = BOT_CONTEXT_RECORD_LIMITS;
  const card = parseBotCard(row.payload, row.body_md);
  const sentence = card.sentence ? clipLine(card.sentence, limits.maxSentenceChars) : undefined;
  if (card.kind === "session_action") {
    return {
      type: "card",
      action: card.action,
      session: {
        number: card.session.number,
        title: clipLine(card.session.title, limits.maxTitleChars),
      },
      proposed: sentence,
      ...(card.text === null
        ? {}
        : { text_start: clipRecordText(card.text, limits.maxDraftedTextChars) }),
      ...cardOutcome(resolution, card.expiresAt, now),
      ...(card.text === null ? {} : sentTextFields(resolution, true)),
    };
  }
  if (card.kind === "new_session") {
    return {
      type: "card",
      action: card.action,
      factory: card.factory.slug,
      proposed: sentence,
      ...(card.input.title === null
        ? {}
        : { title: clipLine(card.input.title, limits.maxTitleChars) }),
      text_start: clipRecordText(card.input.prompt, limits.maxDraftedTextChars),
      ...cardOutcome(resolution, card.expiresAt, now),
      ...sentTextFields(resolution, true),
      ...(resolution?.sessionNumber != null
        ? {
            session: {
              number: resolution.sessionNumber,
              ...(resolution.sessionPath ? { path: resolution.sessionPath } : {}),
            },
          }
        : {}),
    };
  }
  const action = row.payload.action;
  const session = row.payload.session;
  const number =
    session && typeof session === "object" && "number" in session
      ? (session as { number: unknown }).number
      : null;
  return {
    type: "card",
    ...(typeof action === "string" && CODE.test(action) ? { action } : {}),
    ...(Number.isSafeInteger(number) ? { session: { number } } : {}),
    proposed: sentence,
    ...cardOutcome(resolution, null, now),
  };
}

function briefRecord(row: BotLogMessage) {
  const brief = parseBotBrief(row.payload);
  if (!brief) return null;
  const limits = BOT_CONTEXT_RECORD_LIMITS;
  return {
    type: "brief",
    event: brief.event,
    session: {
      number: brief.session.number,
      title: clipLine(brief.session.title, limits.maxTitleChars),
    },
    text_start: clipRecordText(row.body_md.trim(), limits.maxDraftedTextChars),
  };
}

function memoryRecord(row: BotLogMessage, currentNoteIds: ReadonlySet<string>) {
  const memory = parseBotMemoryNotice(row.payload);
  if (!memory) return null;
  return memory.change === "saved"
    ? {
        type: "memory",
        change: "saved",
        note_id: memory.noteId,
        still_remembered: currentNoteIds.has(memory.noteId),
      }
    : {
        type: "memory",
        change: "forgotten",
        note_id: memory.noteId,
        ...(memory.by ? { by: memory.by === "member" ? "member" : "you" } : {}),
      };
}

const MEMORY_CODES: ReadonlySet<unknown> = new Set(["memory_saved", "memory_forgotten"]);

function noticeRecord(row: BotLogMessage) {
  const limits = BOT_CONTEXT_RECORD_LIMITS;
  const event = parseBotSessionEventNotice(row.payload, row.body_md);
  if (event)
    return {
      type: "session_event",
      event: event.event,
      session: {
        number: event.session.number,
        title: clipLine(event.session.title, limits.maxTitleChars),
      },
      notice: clipLine(event.sentence, limits.maxSentenceChars),
    };
  const start = parseBotSessionStart(row.payload);
  if (start)
    return {
      type: "session_started",
      session: {
        number: start.session.number,
        title: clipLine(start.session.title, limits.maxTitleChars),
        path: start.session.path,
      },
      factory: start.factory.slug,
      text_start: clipRecordText(start.prompt, limits.maxDraftedTextChars),
    };
  const errorCode = row.payload.error_code;
  if (row.payload.final === true && typeof errorCode === "string" && isTurnErrorCode(errorCode))
    return {
      type: "reply_failed",
      error_code: errorCode,
      notice: clipLine(row.body_md, limits.maxSentenceChars),
    };
  const body = row.body_md.trim();
  return body ? { type: "notice", notice: clipLine(body, limits.maxSentenceChars) } : null;
}

/**
 * Fields dropped, in order, from a record that is still too long. The sent
 * text goes last: the draft matters less than what the member really sent,
 * and `edited_by_member` always stays.
 */
const OPTIONAL_FIELDS = ["text_start", "title", "proposed", "notice", "sent_text_start"] as const;

function bounded(record: Record<string, unknown>) {
  let json = JSON.stringify(record);
  for (const field of OPTIONAL_FIELDS) {
    if (json.length <= BOT_CONTEXT_RECORD_LIMITS.maxRecordChars) break;
    if (field in record) {
      record = { ...record, [field]: undefined, cut: true };
      json = JSON.stringify(record);
    }
  }
  return json.length <= BOT_CONTEXT_RECORD_LIMITS.maxRecordChars ? json : null;
}

/** What a `card_outcome` record repeats of its card, so it reads on its own. */
function cardTarget(record: Record<string, unknown>) {
  const session = record.session as { number?: unknown } | undefined;
  return {
    ...(typeof record.action === "string" ? { action: record.action } : {}),
    ...(session && typeof session.number === "number"
      ? { session: { number: session.number } }
      : {}),
    ...(typeof record.factory === "string" ? { factory: record.factory } : {}),
  };
}

/**
 * The thread records of `rows` (cards and notices of the log), oldest first.
 * `resolutions` holds the `card_resolved` notices by card message id, read
 * without the turn's sequence cutoff: a card record's `outcome` is the card's
 * current state. A `card_resolved` notice among `rows` also becomes a short
 * `card_outcome` record where it happened, after the answer that proposed the
 * card, so the newest thing the model reads about a card is how it ended
 * (seen in a live run: a small model otherwise trusted its own earlier "waiting
 * for you to confirm"). Cards of `turnId` are left out: `turnProposals`
 * already lists this turn's own cards, and so are resolutions of cards not
 * among `rows`. A bot message becomes a record only when it is a brief.
 * Anything that is neither a bot card, a brief nor a system notice is
 * ignored. `currentNoteIds` are the bot's notes now (lowercase ids), so a
 * memory record can say whether a saved note is still kept.
 */
export function buildBotContextRecords(
  rows: readonly BotLogMessage[],
  resolutions: ReadonlyMap<string, BotCardResolution>,
  turnId: string,
  now: Date,
  currentNoteIds: ReadonlySet<string> = new Set(),
): BotContextRecord[] {
  const records: BotContextRecord[] = [];
  const cards = new Map<string, Record<string, unknown>>();
  for (const row of [...rows].sort((left, right) => left.sequence - right.sequence)) {
    let record: Record<string, unknown> | null = null;
    if (row.kind === "card" && row.author === "bot") {
      if (row.turn_id === turnId) continue;
      record = cardRecord(row, row.id ? resolutions.get(row.id.toLowerCase()) : undefined, now);
      if (row.id) cards.set(row.id.toLowerCase(), record);
    } else if (row.kind === "message" && row.author === "bot") {
      record = briefRecord(row);
    } else if (row.kind === "notice" && row.author === "system") {
      const resolution = parseBotCardResolution(row.payload);
      if (resolution) {
        const card = cards.get(resolution.cardMessageId.toLowerCase());
        record = card
          ? {
              type: "card_outcome",
              ...cardTarget(card),
              ...cardOutcome(resolution, null, now),
              ...("text_start" in card ? sentTextFields(resolution, false) : {}),
            }
          : null;
      } else if (MEMORY_CODES.has(row.payload.code)) {
        // Never the generic notice: its sentence carries the note's text.
        record = memoryRecord(row, currentNoteIds);
      } else {
        record = noticeRecord(row);
      }
    }
    if (!record) continue;
    const at = minute(row.created_at);
    const json = bounded(at ? { ...record, at } : record);
    if (json) records.push({ sequence: row.sequence, json });
  }
  return records;
}

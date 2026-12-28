import type { BotBrief, BotSessionEventNotice } from "@/lib/bots/message-payload";

import { botCardActionName, botCardChipLabel } from "./bot-card-copy";
import type { BotSessionReviewState } from "./bot-thread-contracts";
import { botCardStatus, type BotCardLocalState, type BotThreadRow } from "./bot-thread-state";

type BotToolStep = Extract<BotThreadRow, { type: "tools" }>["steps"][number];

/**
 * How the conversation is laid out on screen, from the thread's rows: a day
 * line where the day changes, the member's messages on their own, and the
 * bot's rows of one turn gathered under one avatar, name and time (its
 * activity, answer, cards, started sessions and outcome). Session events and memory notices
 * stand on their own in the same column. Pure, so the grouping is tested
 * without rendering.
 */
export type BotThreadItem =
  | { kind: "day"; key: string; at: string }
  | { kind: "member"; key: string; row: BotThreadRow }
  | {
      kind: "bot";
      /** `bot-<turn>-<n>`: stable while a turn's rows arrive, so its avatar keeps its motion. */
      key: string;
      turnId: string | null;
      /** When the group started, or null for a working row no read has timed yet. */
      at: string | null;
      rows: BotThreadRow[];
      /** The turn is working: the group ends in the live status line. */
      live: boolean;
      /**
       * The reply this turn is writing streams here (`botReplyStreamView`):
       * the group ends in that text, where the stored answer will go.
       */
      streaming: boolean;
      /**
       * The working turn's latest step when it sits in an earlier group (a
       * session event or memory notice arrived after it): the live line below
       * that row still says what the bot is doing.
       */
      liveStep: BotToolStep | null;
      /** The member stopped this turn: a quiet "Stopped" beside the time. */
      stopped: boolean;
      brief: BotBrief | null;
    }
  | { kind: "event"; key: string; row: BotThreadRow };

/** When a row happened, for its day; null for a message still being sent. */
export function botThreadRowTime(row: BotThreadRow): string | null {
  switch (row.type) {
    case "message":
    case "card":
      return row.message.createdAt;
    case "tools":
      return row.steps[0]?.createdAt ?? null;
    case "turn-outcome":
      return row.turn.updatedAt;
    case "pending":
      return null;
  }
}

function rowTurnId(row: BotThreadRow): string | null {
  switch (row.type) {
    case "message":
    case "card":
      return row.message.turnId;
    case "tools":
      return row.turnId;
    case "turn-outcome":
      return row.turn.id;
    case "pending":
      return null;
  }
}

/** Rows the bot wrote as part of a turn: they gather under its avatar. */
function isBotRow(row: BotThreadRow) {
  switch (row.type) {
    case "tools":
    case "card":
    case "turn-outcome":
      return true;
    case "message":
      return (
        row.message.view === "bot" ||
        row.message.view === "tool_step" ||
        row.message.view === "session_started" ||
        (row.message.view === "notice" && row.message.turnId !== null)
      );
    case "pending":
      return false;
  }
}

export type BotThreadLayoutInput = {
  rows: readonly BotThreadRow[];
  /** The turn the thread shows as working (`botActiveTurnId`), or null. */
  liveTurnId: string | null;
  /** When the live turn was queued, if a read returned it. */
  liveAt: string | null;
  /** The turn whose streamed reply is shown (`botReplyStreamView`), or null. */
  streamTurnId?: string | null;
  /** When that turn was queued, if a read returned it. */
  streamAt?: string | null;
  /** The calendar day of a timestamp, in the zone the page shows times in. */
  dayOf: (iso: string) => string;
};

export function buildBotThreadLayout({
  rows,
  liveTurnId,
  liveAt,
  streamTurnId = null,
  streamAt = null,
  dayOf,
}: BotThreadLayoutInput): BotThreadItem[] {
  const items: BotThreadItem[] = [];
  const groupsByTurn = new Map<string, number>();
  let day: string | null = null;
  let open: Extract<BotThreadItem, { kind: "bot" }> | null = null;

  function groupKey(turnId: string | null, fallback: string) {
    if (!turnId) return `bot-${fallback}`;
    const count = groupsByTurn.get(turnId) ?? 0;
    groupsByTurn.set(turnId, count + 1);
    return `bot-${turnId}-${count}`;
  }

  function startDay(at: string | null, key: string) {
    if (!at) return;
    const next = dayOf(at);
    if (next === day) return;
    day = next;
    open = null;
    items.push({ kind: "day", key: `day-${key}`, at });
  }

  const pending: BotThreadRow[] = [];
  for (const row of rows) {
    if (row.type === "pending") {
      pending.push(row);
      continue;
    }
    const at = botThreadRowTime(row);
    // An outcome belongs with its turn's rows, whenever the turn ended.
    if (row.type !== "turn-outcome") startDay(at, row.key);
    if (!isBotRow(row)) {
      open = null;
      const member = row.type === "message" && row.message.view === "user";
      items.push({ kind: member ? "member" : "event", key: row.key, row });
      continue;
    }
    const turnId = rowTurnId(row);
    if (!open || !turnId || open.turnId !== turnId) {
      open = {
        kind: "bot",
        key: groupKey(turnId, row.key),
        turnId,
        at,
        rows: [],
        live: false,
        streaming: false,
        liveStep: null,
        stopped: false,
        brief: null,
      };
      items.push(open);
    }
    open.rows.push(row);
    if (row.type === "turn-outcome" && row.outcome === "stopped") open.stopped = true;
    if (row.type === "message" && row.message.view === "bot" && row.message.brief) {
      open.brief = row.message.brief;
    }
  }

  // A streaming turn that is not the live one (a newer message queued behind
  // it) writes at the end of the thread, above the live line.
  if (streamTurnId && streamTurnId !== liveTurnId) {
    const last = items.at(-1);
    if (last?.kind === "bot" && last.turnId === streamTurnId) {
      last.streaming = true;
    } else {
      startDay(streamAt, `stream-${streamTurnId}`);
      items.push({
        kind: "bot",
        key: groupKey(streamTurnId, streamTurnId),
        turnId: streamTurnId,
        at: streamAt,
        rows: [],
        live: false,
        streaming: true,
        liveStep: null,
        stopped: false,
        brief: null,
      });
    }
  }

  if (liveTurnId) {
    const last = items.at(-1);
    if (last?.kind === "bot" && last.turnId === liveTurnId) {
      last.live = true;
      last.streaming = streamTurnId === liveTurnId;
    } else {
      // The turn's rows so far end above something else (an event, a notice,
      // a later message). Its live line goes last all the same, and keeps
      // saying the step the turn is on rather than starting over.
      const earlier = items.findLast(
        (item): item is Extract<BotThreadItem, { kind: "bot" }> =>
          item.kind === "bot" && item.turnId === liveTurnId,
      );
      const latest = earlier?.rows.at(-1);
      startDay(liveAt, `live-${liveTurnId}`);
      items.push({
        kind: "bot",
        key: groupKey(liveTurnId, liveTurnId),
        turnId: liveTurnId,
        at: liveAt,
        rows: [],
        live: true,
        streaming: streamTurnId === liveTurnId,
        liveStep: latest?.type === "tools" ? (latest.steps.at(-1) ?? null) : null,
        stopped: false,
        brief: null,
      });
    }
  }

  for (const row of pending) items.push({ kind: "member", key: row.key, row });
  return items;
}

/**
 * Whether two pieces of plain thread data (an item, a row, a bot) hold the
 * same values. Rows and items are rebuilt whenever a message or turn arrives,
 * but the messages in them keep their identity, so this rarely looks deeper
 * than the item itself. Anything that is not a plain object or array, such as
 * a handler, is compared by identity.
 */
export function sameBotThreadData(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const prototype = Object.getPrototypeOf(left);
  if (prototype !== Object.getPrototypeOf(right)) return false;
  if (prototype !== Object.prototype && prototype !== Array.prototype) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        sameBotThreadData(left[key as keyof typeof left], right[key as keyof typeof right]),
    )
  );
}

/**
 * Messages that arrived below the reader since they were last at the bottom:
 * what the jump button counts. Settling notices are not messages of their own.
 */
export function botNewBelowCount(
  messages: readonly { sequence: number; view: string }[],
  seenThrough: number,
) {
  let count = 0;
  for (const message of messages) {
    if (message.sequence <= seenThrough) continue;
    if (message.view === "card_resolution" || message.view === "tool_step") continue;
    count += 1;
  }
  return count;
}

/** The label a session-event notice shows: "Ready for review", "Run failed", … */
export function botSessionEventLabel(event: Pick<BotSessionEventNotice, "event" | "reason">) {
  switch (event.event) {
    case "review_ready":
      return "Ready for review";
    case "clarification_asked":
      return "Question waiting";
    case "run_failed":
      return event.reason === "budget_exhausted" ? "Budget exhausted" : "Run failed";
    case "session_done":
      return "Done";
  }
}

/** Events that ask something of the member; `session_done` only tells them. */
const EVENTS_NEEDING_THE_MEMBER: ReadonlySet<BotSessionEventNotice["event"]> = new Set([
  "review_ready",
  "clarification_asked",
  "run_failed",
]);

/**
 * How long a session event keeps waiting in the thread, the same lifetime as a
 * card. A review or question also stops waiting as soon as the session's live
 * state (`BotWaitingInput.sessions`) says it was answered elsewhere; this
 * limit covers what that state cannot see, such as a failed run retried.
 */
export const BOT_EVENT_WAITING_MS = 24 * 60 * 60 * 1000;

export type BotWaitingItem = {
  /** The row's key: the card or event the tray scrolls to. */
  key: string;
  kind: "card" | "event";
  /** The chip's text: "Approve · #142", "Run failed · #131". */
  label: string;
  /** What the chip names for assistive technology: "Approve Plan v2 of #142". */
  name: string;
  tone: "accent" | "danger";
};

export type BotWaitingInput = {
  rows: readonly BotThreadRow[];
  /** This tab's card states, by card message id. */
  cards: Readonly<Record<string, BotCardLocalState>>;
  /** The bot is archived or unreachable: no card can be confirmed. */
  closed: boolean;
  now: number;
  /**
   * The live review state of the sessions the notices are about, by session
   * id. A notice whose session is missing here is judged by the rows alone.
   */
  sessions?: Readonly<Record<string, BotSessionReviewState>>;
};

type CardRow = Extract<BotThreadRow, { type: "card" }>;
type EventRow = Extract<BotThreadRow, { type: "message" }> & {
  message: { view: "session_event"; event: BotSessionEventNotice };
};

function actionCardOf(row: CardRow) {
  const { card } = row.message;
  return card.kind === "session_action" || card.kind === "new_session" ? card : null;
}

function isEventRow(row: BotThreadRow): row is EventRow {
  return row.type === "message" && row.message.view === "session_event";
}

type CardState = {
  state: ReturnType<typeof botCardStatus>["state"];
  /**
   * The newest message the card's resolution came after. The notice's place in
   * the thread says so, unless this tab noted where the thread stood when its
   * action finished: a notice saved late must not answer events from in
   * between. With neither, the card itself (it was resolved after it was
   * proposed, at least).
   */
  resolvedAfter: number;
};
type CardStates = ReadonlyMap<CardRow, CardState>;

function resolvedAfter(row: CardRow) {
  const acted = Math.max(row.actedAfter ?? 0, row.message.sequence);
  if (row.resolvedSequence === null) return acted;
  return row.actedAfter === null
    ? row.resolvedSequence - 1
    : Math.min(row.resolvedSequence - 1, acted);
}

function cardStatesOf({ rows, cards, closed, now }: BotWaitingInput): CardStates {
  const states = new Map<CardRow, CardState>();
  for (const row of rows) {
    if (row.type !== "card") continue;
    const card = actionCardOf(row);
    if (!card) continue;
    const local = cards[row.message.id];
    states.set(row, {
      state: botCardStatus({ card, closed, local, now, resolution: row.resolution }).state,
      resolvedAfter: resolvedAfter(row),
    });
  }
  return states;
}

/** The session-action card on this row, when it is about this session. */
function cardAbout(row: BotThreadRow, sessionId: string) {
  if (row.type !== "card") return null;
  const card = actionCardOf(row);
  return card?.kind === "session_action" && card.session.id === sessionId ? row : null;
}

/** A card about this session that is waiting or being answered, anywhere in the thread. */
function hasWaitingCardFor(
  rows: readonly BotThreadRow[],
  cardStates: CardStates,
  sessionId: string,
) {
  return rows.some((row) => {
    const card = cardAbout(row, sessionId);
    const state = card ? cardStates.get(card)?.state : undefined;
    return state === "pending" || state === "confirming" || state === "dismissing";
  });
}

/**
 * A card about this session confirmed after the message at `sequence`. When
 * the card was proposed does not matter: one proposed before a failed run and
 * confirmed after it answered that run. A confirmation this tab made and the
 * server recorded late or not yet answers only what the thread already
 * showed when its action finished, never an event that arrived later.
 */
function hasCardConfirmedSince(
  rows: readonly BotThreadRow[],
  cardStates: CardStates,
  sessionId: string,
  sequence: number,
) {
  return rows.some((row) => {
    const card = cardAbout(row, sessionId);
    const status = card ? cardStates.get(card) : undefined;
    return status?.state === "confirmed" && status.resolvedAfter >= sequence;
  });
}

/**
 * Whether the session, as last read, still waits on what this notice asks: the
 * artifact it names is still the one awaiting review (any artifact, for a
 * notice that names none), and its question is still pending. True when the
 * session's state is unknown, and for events the state does not cover.
 */
function sessionStillWaits(event: BotSessionEventNotice, sessions: BotWaitingInput["sessions"]) {
  if (event.event !== "review_ready" && event.event !== "clarification_asked") return true;
  const state = sessions?.[event.session.id];
  if (!state) return true;
  if (state.reviewArtifactId === null) return false;
  if (event.artifactId !== null && event.artifactId !== state.reviewArtifactId) return false;
  if (event.event === "clarification_asked") {
    return (
      event.clarificationId === null ||
      state.pendingClarificationIds.includes(event.clarificationId)
    );
  }
  return true;
}

/**
 * Whether a session-event row still asks something of the member: it is a
 * review, a question or a failed run, from the last day
 * (`BOT_EVENT_WAITING_MS`), the session still waits on it (`sessionStillWaits`),
 * and nothing later in the thread answered it: no later event about the same
 * session, and no card about it confirmed since.
 */
function eventIsOpen(
  rows: readonly BotThreadRow[],
  index: number,
  cardStates: CardStates,
  now: number,
  sessions: BotWaitingInput["sessions"],
) {
  const row = rows[index];
  if (!row || !isEventRow(row)) return false;
  const { event } = row.message;
  if (!EVENTS_NEEDING_THE_MEMBER.has(event.event)) return false;
  if (!(now - Date.parse(row.message.createdAt) < BOT_EVENT_WAITING_MS)) return false;
  if (!sessionStillWaits(event, sessions)) return false;
  const sessionId = event.session.id;
  const later = rows.some(
    (other, otherIndex) =>
      otherIndex > index && isEventRow(other) && other.message.event.session.id === sessionId,
  );
  return !later && !hasCardConfirmedSince(rows, cardStates, sessionId, row.message.sequence);
}

/** Session-event rows that still ask something of the member: they keep their questions. */
export function botOpenEventKeys(input: BotWaitingInput): Set<string> {
  const cardStates = cardStatesOf(input);
  const keys = new Set<string>();
  input.rows.forEach((row, index) => {
    if (eventIsOpen(input.rows, index, cardStates, input.now, input.sessions)) keys.add(row.key);
  });
  return keys;
}

/**
 * The sessions of the thread's open reviews and questions (`botOpenEventKeys`): a
 * catch-up read asks for their live review state, so an event answered on the
 * session page stops waiting here too.
 */
export function botOpenEventSessionIds(input: BotWaitingInput): string[] {
  const cardStates = cardStatesOf(input);
  const ids = new Set<string>();
  input.rows.forEach((row, index) => {
    if (!isEventRow(row) || row.message.event.event === "run_failed") return;
    if (eventIsOpen(input.rows, index, cardStates, input.now, input.sessions)) {
      ids.add(row.message.event.session.id);
    }
  });
  return [...ids];
}

/**
 * What is still waiting for the member in this thread, in thread order: the
 * cards they can still confirm or dismiss, and the open session events
 * (`botOpenEventKeys`) that no waiting card stands for. A card about the
 * event's session, waiting or being confirmed, is listed instead of it. Pure,
 * so the tray is tested without rendering.
 */
export function botWaitingItems(input: BotWaitingInput): BotWaitingItem[] {
  const { rows, now, sessions } = input;
  const cardStates = cardStatesOf(input);
  const items: BotWaitingItem[] = [];
  rows.forEach((row, index) => {
    if (row.type === "card") {
      const card = actionCardOf(row);
      if (!card || cardStates.get(row)?.state !== "pending") return;
      items.push({
        key: row.key,
        kind: "card",
        label: botCardChipLabel(card),
        name: botCardActionName(card),
        tone: "accent",
      });
      return;
    }
    if (!isEventRow(row) || !eventIsOpen(rows, index, cardStates, now, sessions)) return;
    const { event } = row.message;
    if (hasWaitingCardFor(rows, cardStates, event.session.id)) return;
    const label = botSessionEventLabel(event);
    items.push({
      key: row.key,
      kind: "event",
      label: `${label} · #${event.session.number}`,
      name: `${label}: #${event.session.number} ${event.session.title}`,
      tone: event.event === "run_failed" ? "danger" : "accent",
    });
  });
  return items;
}

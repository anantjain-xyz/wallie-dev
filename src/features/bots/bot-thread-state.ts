import {
  botTurnErrorIsRetryable,
  botTurnWasStopped,
  type BotCardOutcome,
} from "@/lib/bots/contracts";

import type { BotCardResolution } from "@/lib/bots/message-payload";
import type { BotReplyDelta, BotReplyReset } from "@/lib/bots/reply-stream";
import {
  botReplyStreamDelta,
  botReplyStreamReset,
  type BotReplyStreamState,
} from "./bot-reply-stream";
import { BOT_MESSAGE_MAX_CHARACTERS } from "./bot-thread-contracts";
import type {
  BotSessionReviewState,
  BotSummary,
  BotThreadMessage,
  BotThreadPage,
  BotTurnView,
} from "./bot-thread-contracts";
import type { BotNotesErrorCode } from "./bot-memory-contracts";
import type { BotSentImage } from "./bot-image-drafts";
import type { BotSendErrorCode } from "./bot-send-errors";
import type { BotRetryErrorCode, BotStopErrorCode } from "./bot-settings-contracts";

/** A message the viewer sent that the server has not confirmed yet. */
export type PendingBotMessage = {
  requestId: string;
  text: string;
  /** Uploaded images sent with it, with this tab's previews. */
  images?: BotSentImage[];
  status: "sending" | "failed";
  error: BotSendErrorCode | null;
};

/**
 * What this tab knows about a card the server has not recorded a resolution
 * for yet. Once the action ran, its outcome is kept here (and in
 * `localStorage`, see `bot-card-actions.ts`) so only the recording is retried,
 * never the action.
 */
export type BotCardLocalState =
  | { phase: "confirming" }
  | { phase: "dismissing" }
  | {
      phase: "recording" | "record_failed";
      outcome: BotCardOutcome;
      resultCode: string | null;
      /** A confirmed new-session card: the page of the session the route created. */
      sessionPath?: string;
      /**
       * The member's edited text that the route was sent, kept until it is
       * recorded so a retried recording records what really went out.
       */
      sentText?: string;
      /** The newest message in the thread when the action finished (see `BotCardStoredOutcome`). */
      afterSequence?: number;
    };

/**
 * Try again on a failed turn, while this tab asks for it or after it failed.
 * The request id is kept so pressing Try again after a lost answer repeats
 * the same request, which `retry_bot_turn` answers idempotently.
 */
export type BotTurnRetryLocal =
  | { phase: "pending"; requestId: string }
  | { phase: "failed"; requestId: string; error: BotRetryErrorCode };

/**
 * Stop on a working turn, while this tab asks for it or after it failed. Once
 * the route answers, the stopped turns replace this (see `stop-succeeded`).
 */
export type BotTurnStopLocal = { phase: "pending" } | { phase: "failed"; error: BotStopErrorCode };

/**
 * Forget on a saved-note notice, while this tab asks for it, after it failed,
 * or once the route said the note was already gone and no notice of that is
 * loaded.
 */
export type BotNoteLocal =
  | { phase: "forgetting" }
  | { phase: "failed"; error: BotNotesErrorCode }
  | { phase: "gone" };

export type BotThreadState = {
  bot: BotSummary;
  /**
   * Counts the changes this page made to `bot`. A read carries the count from
   * when it began, and the summary of one begun before a change is dropped.
   */
  botRevision: number;
  /** Confirmed messages, unique and ascending by `sequence`. */
  messages: BotThreadMessage[];
  turns: Record<string, BotTurnView>;
  pending: PendingBotMessage[];
  /**
   * The sequence just before the first message of the opening read; 0 for a
   * thread that opened empty. Catch-up reads count gaplessness from here, so a
   * send confirmation can never stand in for messages no read has returned.
   */
  syncFloor: number;
  hasOlder: boolean;
  /** The viewer lost access (or the bot is gone); the thread stops updating. */
  unavailable: boolean;
  /** Cards this tab is resolving, by card message id. */
  cards: Record<string, BotCardLocalState>;
  /**
   * Sessions this tab started from new-session cards, by card message id. Only
   * the route's answer names the new session, and the card's recorded
   * resolution does not keep it, so after a reload the card links to the
   * sessions list instead.
   */
  createdSessions: Record<string, string>;
  /**
   * The newest message the thread showed when this tab's action on a card
   * finished, by card message id. Kept after the outcome is recorded: the
   * notice can land much later, and it must not answer events from in between.
   */
  cardBoundaries: Record<string, number>;
  /** Try again requests this tab made, by the failed turn's id. */
  retries: Record<string, BotTurnRetryLocal>;
  /** Forget requests this tab made from saved-note notices, by note id. */
  notes: Record<string, BotNoteLocal>;
  /** Stop requests this tab made, by the turn Stop was pressed on. */
  stops: Record<string, BotTurnStopLocal>;
  /**
   * The reply being written, as the bot's reply stream delivered it; shown
   * only through `botReplyStreamView`, which drops it once its turn stops
   * running, is answered or is being stopped.
   */
  replyStream: BotReplyStreamState | null;
  /**
   * The live review state of sessions the thread's notices are about, by
   * session id, from the newest read that reported each. A session missing
   * here is judged by the thread's rows alone.
   */
  sessionStates: Record<string, BotSessionReviewState>;
};

export type BotThreadAction =
  /** `botRevision`: the state's when the read began; without it the page's summary is taken. */
  | { type: "older-loaded" | "newer-loaded"; page: BotThreadPage; botRevision?: number }
  | { type: "send-started"; requestId: string; text: string; images?: BotSentImage[] }
  | { type: "send-succeeded"; message: BotThreadMessage }
  | { type: "send-failed"; requestId: string; error: BotSendErrorCode }
  | { type: "pending-dismissed"; requestId: string }
  | { type: "card-local"; messageId: string; local: BotCardLocalState | null }
  | { type: "card-recorded"; messageId: string; message: BotThreadMessage }
  | { type: "retry-started"; turnId: string; requestId: string }
  | { type: "retry-succeeded"; turnId: string; turn: BotTurnView }
  | { type: "retry-failed"; turnId: string; requestId: string; error: BotRetryErrorCode }
  | { type: "stop-started"; turnId: string }
  /**
   * The stop route answered: the turns it stopped (or, when the turn had
   * already ended, that turn as it ended). Merged at once, so the thread stops
   * showing the bot as working without waiting for Realtime.
   */
  | { type: "stop-succeeded"; turnId: string; turns: BotTurnView[] }
  | { type: "stop-failed"; turnId: string; error: BotStopErrorCode }
  | { type: "note-local"; noteId: string; local: BotNoteLocal | null }
  /** The delete route answered: its notice, or null when the note was already gone. */
  | { type: "note-forgotten"; noteId: string; message: BotThreadMessage | null }
  | { type: "unavailable" }
  /** A `reply_delta` from the bot's reply stream, already validated. */
  | { type: "reply-delta"; delta: BotReplyDelta }
  /** A `reply_reset` from the bot's reply stream, already validated. */
  | { type: "reply-reset"; reset: BotReplyReset }
  /** The owner renamed, archived or unarchived the bot; the next read confirms it. */
  | {
      type: "bot-updated";
      /** A change stored from this page; a read begun after it replaces the whole summary. */
      bot: Partial<Pick<BotSummary, "name" | "status" | "job" | "look" | "color">>;
    };

function createdSessionsFrom(messages: readonly BotThreadMessage[]): Record<string, string> {
  const created: Record<string, string> = {};
  for (const message of messages) {
    if (message.view === "card_resolution" && message.resolution.sessionPath) {
      created[message.resolution.cardMessageId] = message.resolution.sessionPath;
    }
  }
  return created;
}

export function initialBotThreadState(page: BotThreadPage): BotThreadState {
  const messages = mergeMessages([], page.messages);
  return {
    bot: page.bot,
    botRevision: 0,
    messages,
    turns: mergeTurns({}, page.turns),
    pending: [],
    syncFloor: Math.max(0, (page.messages[0]?.sequence ?? 1) - 1),
    hasOlder: page.hasOlder,
    unavailable: false,
    cards: {},
    createdSessions: createdSessionsFrom(messages),
    cardBoundaries: {},
    retries: {},
    notes: {},
    stops: {},
    replyStream: null,
    sessionStates: mergeSessionStates({}, page.sessionStates),
  };
}

/** The newest read wins for every session it reported. */
function mergeSessionStates(
  current: Record<string, BotSessionReviewState>,
  incoming: readonly BotSessionReviewState[] | undefined,
) {
  if (!incoming?.length) return current;
  const next = { ...current };
  for (const state of incoming) next[state.sessionId] = state;
  return next;
}

function mergeMessages(
  current: readonly BotThreadMessage[],
  incoming: readonly BotThreadMessage[],
) {
  if (!incoming.length) return current as BotThreadMessage[];
  const bySequence = new Map(current.map((message) => [message.sequence, message]));
  for (const message of incoming) bySequence.set(message.sequence, message);
  return [...bySequence.values()].sort((left, right) => left.sequence - right.sequence);
}

/** Keeps the most recently updated copy of each turn, whatever order reads land in. */
function mergeTurns(current: Record<string, BotTurnView>, incoming: readonly BotTurnView[]) {
  if (!incoming.length) return current;
  const next = { ...current };
  for (const turn of incoming) {
    const known = next[turn.id];
    if (!known || Date.parse(turn.updatedAt) >= Date.parse(known.updatedAt)) next[turn.id] = turn;
  }
  return next;
}

/** Drops optimistic rows the server has confirmed, matched by request id. */
function settlePending(
  pending: readonly PendingBotMessage[],
  messages: readonly BotThreadMessage[],
) {
  if (!pending.length) return pending as PendingBotMessage[];
  const confirmed = new Set(messages.map((message) => message.requestId));
  const next = pending.filter((entry) => !confirmed.has(entry.requestId));
  return next.length === pending.length ? (pending as PendingBotMessage[]) : next;
}

/** A change this page made to the bot, which outlives the reads already in flight. */
function changeBot(state: BotThreadState, change: Partial<BotSummary>) {
  return { bot: { ...state.bot, ...change }, botRevision: state.botRevision + 1 };
}

function applyPage(
  state: BotThreadState,
  { page, botRevision = state.botRevision }: { page: BotThreadPage; botRevision?: number },
  older: boolean,
): BotThreadState {
  const messages = mergeMessages(state.messages, page.messages);
  return {
    ...state,
    bot: botRevision === state.botRevision ? page.bot : state.bot,
    messages,
    turns: mergeTurns(state.turns, page.turns),
    pending: settlePending(state.pending, page.messages),
    hasOlder: older ? page.hasOlder : state.hasOlder,
    sessionStates: mergeSessionStates(state.sessionStates, page.sessionStates),
    createdSessions: { ...createdSessionsFrom(messages), ...state.createdSessions },
  };
}

export function botThreadReducer(state: BotThreadState, action: BotThreadAction): BotThreadState {
  switch (action.type) {
    case "older-loaded":
      return applyPage(state, action, true);
    case "newer-loaded":
      return applyPage(state, action, false);
    case "send-started": {
      const retry = state.pending.some(({ requestId }) => requestId === action.requestId);
      const entry: PendingBotMessage = {
        requestId: action.requestId,
        text: action.text,
        ...(action.images?.length ? { images: action.images } : {}),
        status: "sending",
        error: null,
      };
      return {
        ...state,
        pending: retry
          ? state.pending.map((pending) =>
              pending.requestId === action.requestId ? entry : pending,
            )
          : [...state.pending, entry],
        // Sending something new ends every Try again that did not go through.
        retries: Object.fromEntries(
          Object.entries(state.retries).filter(([, local]) => local.phase === "pending"),
        ),
      };
    }
    case "send-succeeded":
      return {
        ...state,
        messages: mergeMessages(state.messages, [action.message]),
        pending: settlePending(state.pending, [action.message]),
      };
    case "send-failed":
      return {
        ...state,
        ...(action.error === "archived" ? changeBot(state, { status: "archived" }) : {}),
        pending: state.pending.map((pending) =>
          pending.requestId === action.requestId
            ? { ...pending, status: "failed", error: action.error }
            : pending,
        ),
      };
    case "pending-dismissed":
      return {
        ...state,
        pending: state.pending.filter(({ requestId }) => requestId !== action.requestId),
      };
    case "card-local": {
      const cards = { ...state.cards };
      if (action.local) cards[action.messageId] = action.local;
      else delete cards[action.messageId];
      const sessionPath =
        action.local && "sessionPath" in action.local ? action.local.sessionPath : undefined;
      const boundary =
        action.local && "afterSequence" in action.local ? action.local.afterSequence : undefined;
      const cardBoundaries =
        boundary === undefined || state.cardBoundaries[action.messageId] === boundary
          ? state.cardBoundaries
          : { ...state.cardBoundaries, [action.messageId]: boundary };
      return sessionPath && state.createdSessions[action.messageId] !== sessionPath
        ? {
            ...state,
            cards,
            cardBoundaries,
            createdSessions: { ...state.createdSessions, [action.messageId]: sessionPath },
          }
        : { ...state, cards, cardBoundaries };
    }
    case "card-recorded": {
      const cards = { ...state.cards };
      delete cards[action.messageId];
      const messages = mergeMessages(state.messages, [action.message]);
      return {
        ...state,
        cards,
        messages,
        createdSessions: { ...createdSessionsFrom(messages), ...state.createdSessions },
      };
    }
    case "retry-started":
      return {
        ...state,
        retries: {
          ...state.retries,
          [action.turnId]: { phase: "pending", requestId: action.requestId },
        },
      };
    case "retry-succeeded": {
      const retries = { ...state.retries };
      delete retries[action.turnId];
      return { ...state, retries, turns: mergeTurns(state.turns, [action.turn]) };
    }
    case "retry-failed":
      return {
        ...state,
        ...(action.error === "archived" ? changeBot(state, { status: "archived" }) : {}),
        retries: {
          ...state.retries,
          [action.turnId]: { phase: "failed", requestId: action.requestId, error: action.error },
        },
      };
    case "stop-started":
      return { ...state, stops: { ...state.stops, [action.turnId]: { phase: "pending" } } };
    case "stop-succeeded": {
      const stops = { ...state.stops };
      delete stops[action.turnId];
      return { ...state, stops, turns: mergeTurns(state.turns, action.turns) };
    }
    case "stop-failed":
      return {
        ...state,
        stops: { ...state.stops, [action.turnId]: { phase: "failed", error: action.error } },
      };
    case "note-local": {
      const notes = { ...state.notes };
      if (action.local) notes[action.noteId] = action.local;
      else delete notes[action.noteId];
      return { ...state, notes };
    }
    case "note-forgotten": {
      const notes = { ...state.notes };
      if (action.message) delete notes[action.noteId];
      else notes[action.noteId] = { phase: "gone" };
      return action.message
        ? { ...state, notes, messages: mergeMessages(state.messages, [action.message]) }
        : { ...state, notes };
    }
    case "unavailable":
      return { ...state, unavailable: true };
    case "reply-delta": {
      // Only the turn the thread runs streams here; a late delta of a turn
      // that ended or was answered, or of any other turn, is ignored.
      if (state.unavailable || action.delta.turnId !== botReplyStreamTurnId(state)) return state;
      const replyStream = botReplyStreamDelta(state.replyStream, action.delta);
      return replyStream === state.replyStream ? state : { ...state, replyStream };
    }
    case "reply-reset": {
      const replyStream = botReplyStreamReset(state.replyStream, action.reset);
      return replyStream === state.replyStream ? state : { ...state, replyStream };
    }
    case "bot-updated":
      return { ...state, ...changeBot(state, action.bot) };
  }
}

/** A turn that writes a brief about a session event, not an answer to the member. */
export function botTurnIsBrief(turn: BotTurnView | undefined) {
  return Boolean(turn?.briefOfMessageId);
}

/**
 * The microseconds of an instant below its millisecond. PostgreSQL keeps six
 * fractional digits and prints them without trailing zeros; `Date.parse`
 * keeps three.
 */
function microsecondsBelowMillisecond(instant: string) {
  const fraction = /\.(\d+)/.exec(instant)?.[1] ?? "";
  return Number(fraction.slice(3, 6).padEnd(3, "0"));
}

/**
 * The order turns run in, as SQL orders them: `(queued_at, id)` at the
 * database's microsecond precision, so two turns queued in one millisecond
 * sort here as `stop_bot_turn` and `retry_bot_turn` see them.
 */
function turnOrder(left: BotTurnView, right: BotTurnView) {
  const byTime =
    Date.parse(left.queuedAt) - Date.parse(right.queuedAt) ||
    microsecondsBelowMillisecond(left.queuedAt) - microsecondsBelowMillisecond(right.queuedAt);
  return byTime || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
}

/**
 * The failed turn this tab may offer Try again on, or null. The same rules as
 * `retry_bot_turn`, judged on what the tab holds: the newest failed turn, with
 * a failure retrying can fix, not retried yet, nothing queued or running, the
 * member's newest message is one it answers (directly or through the turns it
 * retried), nothing is being sent, and the bot can still take work. Brief
 * turns are left out (they answer no message), except that a running one
 * blocks, as in SQL. The server decides; this only keeps the button off where
 * it would be refused.
 */
export function botRetryableTurnId(
  state: Pick<BotThreadState, "bot" | "messages" | "turns" | "pending" | "unavailable">,
): string | null {
  if (state.unavailable || state.bot.status !== "active") return null;
  if (state.pending.some(({ status }) => status === "sending")) return null;
  const all = Object.values(state.turns);
  if (all.some(({ status }) => status === "running")) return null;
  const turns = all.filter((turn) => !botTurnIsBrief(turn));
  if (
    botWorkingState({
      messages: state.messages,
      turns: Object.fromEntries(turns.map((turn) => [turn.id, turn])),
    })
  )
    return null;
  const newestFailed = turns
    .filter(({ status }) => status === "failed")
    .sort(turnOrder)
    .at(-1);
  if (!newestFailed || !botTurnErrorIsRetryable(newestFailed.errorCode)) return null;
  if (turns.some(({ retryOfTurnId }) => retryOfTurnId === newestFailed.id)) return null;

  const answers = new Set<string>();
  for (
    let turn: BotTurnView | undefined = newestFailed;
    turn && !answers.has(turn.id);
    turn = turn.retryOfTurnId ? state.turns[turn.retryOfTurnId] : undefined
  ) {
    answers.add(turn.id);
  }
  const newestUser = state.messages.findLast((message) => message.view === "user");
  return newestUser?.turnId && answers.has(newestUser.turnId) ? newestFailed.id : null;
}

/**
 * The turn Stop applies to right now, or null: the newest queued or running
 * turn of the bot (brief and retry turns included), by the order turns run.
 * `stop_bot_turn` stops it and every queued or running turn before it, so one
 * press ends whatever the bot is doing in the thread; a message sent after the
 * press queues a newer turn, which it leaves alone. A turn whose answer is
 * already here is only finishing up (`botWorkingState`) and is not offered;
 * nor is anything while a stop of this tab is in flight, or once the thread
 * is unavailable. The turn of the member's newest message counts before any
 * read returned it, as `botWorkingState` counts it: posting always queues one.
 */
export function botStoppableTurnId(
  state: Pick<BotThreadState, "messages" | "turns" | "unavailable" | "stops">,
): string | null {
  if (state.unavailable || botStopPending(state)) return null;
  return botActiveTurnId(state);
}

/**
 * The turn the thread shows as working, or null: the newest queued or running
 * turn whose answer is not here yet (or the newest message's turn before a read
 * returned it). The same turn Stop applies to, whether or not a stop is in
 * flight, so the working row keeps its place while one is.
 */
export function botActiveTurnId(state: Pick<BotThreadState, "messages" | "turns">): string | null {
  const newestUser = state.messages.findLast((message) => message.view === "user");
  if (newestUser?.turnId && !state.turns[newestUser.turnId]) return newestUser.turnId;
  const answered = answeredTurnIds(state.messages);
  const active = Object.values(state.turns)
    .filter(({ id, status }) => status === "queued" || (status === "running" && !answered.has(id)))
    .sort(turnOrder);
  return active.at(-1)?.id ?? null;
}

/**
 * The turn whose reply may stream into the thread now, or null: the running
 * turn whose answer (or failure notice) is not here yet. Before a read shows
 * it running, the turn that runs next counts too (the oldest queued one, or
 * the member's newest message's turn no read has returned yet), so the first
 * deltas are not lost to a read that is still on its way.
 */
export function botReplyStreamTurnId(
  state: Pick<BotThreadState, "messages" | "turns">,
): string | null {
  const answered = answeredTurnIds(state.messages);
  const open = Object.values(state.turns)
    .filter(({ id }) => !answered.has(id))
    .sort(turnOrder);
  const running = open.filter(({ status }) => status === "running").at(-1);
  if (running) return running.id;
  const queued = open.find(({ status }) => status === "queued");
  if (queued) return queued.id;
  const newestUser = state.messages.findLast((message) => message.view === "user");
  return newestUser?.turnId && !state.turns[newestUser.turnId] ? newestUser.turnId : null;
}

/**
 * The streamed reply to show, or null. Only while its turn is the one
 * running (`botReplyStreamTurnId`), so the turn ending, failing, being
 * stopped or its stored answer arriving drops it without any event from the
 * server; and never while this tab's Stop is on its way (a stopped reply
 * keeps no partial text).
 */
export function botReplyStreamView(
  state: Pick<BotThreadState, "messages" | "turns" | "stops" | "unavailable" | "replyStream">,
): { turnId: string; text: string } | null {
  const stream = state.replyStream;
  if (!stream?.current?.text || state.unavailable || botStopPending(state)) return null;
  if (stream.turnId !== botReplyStreamTurnId(state)) return null;
  return { turnId: stream.turnId, text: stream.current.text };
}

/** Whether this tab is waiting for a stop it asked for. */
export function botStopPending(state: Pick<BotThreadState, "stops">) {
  return Object.values(state.stops).some(({ phase }) => phase === "pending");
}

/**
 * How a finished turn's outcome row reads: `stopped` when the owner stopped
 * it (a quiet marker: not a failure, no error code, no Try again), `failed`,
 * or `canceled` for any other cancel the thread explains (archived, revoked,
 * workspace deleting).
 */
export type BotTurnOutcomeKind = "stopped" | "failed" | "canceled";

export function botTurnOutcomeKind(
  turn: Pick<BotTurnView, "status" | "errorCode">,
): BotTurnOutcomeKind {
  if (botTurnWasStopped(turn)) return "stopped";
  return turn.status === "failed" ? "failed" : "canceled";
}

/**
 * The highest sequence up to which the thread has no gaps, counted from where
 * the opening read began. Sequences are gapless per bot, so a catch-up read
 * after this point misses nothing, even when a send confirmation landed a newer
 * message before the ones between, or was the first message this tab held.
 */
export function botThreadSyncedThrough({
  messages,
  syncFloor,
}: Pick<BotThreadState, "messages" | "syncFloor">) {
  let through = syncFloor;
  for (const message of messages) {
    if (message.sequence <= through) continue;
    if (message.sequence !== through + 1) break;
    through = message.sequence;
  }
  return through;
}

export type BotWorkingState = "queued" | "running" | "briefing" | null;

/** Turns whose answer or failure notice is loaded: the reply is done. */
function answeredTurnIds(messages: readonly BotThreadMessage[]) {
  return new Set(
    messages.flatMap((message) =>
      message.turnId && (message.view === "bot" || message.view === "notice")
        ? [message.turnId]
        : [],
    ),
  );
}

/**
 * Whether Wallie is answering. A turn the viewer's newest message points at but
 * no read has returned yet counts as queued: posting always enqueues one.
 * `briefing`: only brief turns are queued or running, so nobody waits for an
 * answer.
 */
export function botWorkingState(
  state: Pick<BotThreadState, "messages" | "turns">,
): BotWorkingState {
  const all = Object.values(state.turns);
  const turns = all.filter((turn) => !botTurnIsBrief(turn));
  // A running turn whose answer (or failure notice) is already here is only
  // finishing up, such as updating its thread summary: the reply is done.
  const answered = answeredTurnIds(state.messages);
  if (turns.some(({ id, status }) => status === "running" && !answered.has(id))) return "running";
  if (turns.some(({ status }) => status === "queued")) return "queued";
  const newestUser = state.messages.findLast((message) => message.view === "user");
  if (newestUser?.turnId && !state.turns[newestUser.turnId]) return "queued";
  return all.some(
    (turn) => botTurnIsBrief(turn) && (turn.status === "running" || turn.status === "queued"),
  )
    ? "briefing"
    : null;
}

export type BotThreadRow =
  | { type: "message"; key: string; message: BotThreadMessage }
  | {
      type: "tools";
      key: string;
      turnId: string | null;
      /** The turn is still running and nothing has followed these steps yet. */
      active: boolean;
      steps: Extract<BotThreadMessage, { view: "tool_step" }>[];
    }
  | {
      type: "card";
      key: string;
      message: Extract<BotThreadMessage, { view: "card" }>;
      /** The `card_resolved` notice for this card, once one is loaded. */
      resolution: BotCardResolution | null;
      /** That notice's sequence: the card was resolved after every message below it. */
      resolvedSequence: number | null;
      /** This tab's action on the card finished after this message (`cardBoundaries`). */
      actedAfter: number | null;
    }
  | {
      type: "turn-outcome";
      key: string;
      turn: BotTurnView;
      /** `stopped` should read as a quiet "Stopped" marker, not an error (`botTurnOutcomeKind`). */
      outcome: BotTurnOutcomeKind;
    }
  | { type: "pending"; key: string; pending: PendingBotMessage };

/**
 * Canceled turns that need no explanation: a superseded turn's messages are
 * answered by the queued turn that replaced it.
 */
const SILENT_CANCEL_CODES = new Set(["superseded"]);

/**
 * A brief turn's failure or cancellation is never shown: nobody asked for it,
 * its session-event notice is already in the thread, and Try again does not
 * apply (docs/architecture/bots.md, "Briefs").
 */
function outcomeShown(turn: BotTurnView | undefined): turn is BotTurnView {
  if (!turn || botTurnIsBrief(turn)) return false;
  if (turn.status === "failed") return true;
  return turn.status === "canceled" && !SILENT_CANCEL_CODES.has(turn.errorCode ?? "");
}

/**
 * Notes a loaded notice says were forgotten, by Wallie or by the member. A
 * forgotten notice is always newer than the saved one, so once the thread has
 * caught up, every loaded saved-note notice whose note is gone is covered.
 */
export function botForgottenNoteIds(messages: readonly BotThreadMessage[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.view === "memory" && message.memory.change === "forgotten") {
      ids.add(message.memory.noteId);
    }
  }
  return ids;
}

/**
 * The thread as rows, oldest first: consecutive tool steps of one turn fold
 * into one activity row, and a failed or canceled turn's outcome follows its
 * last loaded message unless the turn already posted a notice explaining it.
 * A retry that ended with no message of its own is reported after the turn it
 * retried. Unconfirmed sends come last.
 */
export function buildBotThreadRows(
  state: Pick<BotThreadState, "messages" | "turns" | "pending"> &
    Partial<Pick<BotThreadState, "cardBoundaries">>,
): BotThreadRow[] {
  const lastIndexByTurn = new Map<string, number>();
  const turnsWithNotice = new Set<string>();
  const resolutions = new Map<string, { resolution: BotCardResolution; sequence: number }>();
  state.messages.forEach((message, index) => {
    if (message.view === "card_resolution") {
      // The first notice wins; `resolve_bot_card` stores at most one per card.
      if (!resolutions.has(message.resolution.cardMessageId)) {
        resolutions.set(message.resolution.cardMessageId, {
          resolution: message.resolution,
          sequence: message.sequence,
        });
      }
      return;
    }
    if (!message.turnId) return;
    lastIndexByTurn.set(message.turnId, index);
    if (message.view === "notice") turnsWithNotice.add(message.turnId);
  });

  // A retry answers the failed turn's messages and can end with none of its
  // own (lease recovery writes no notice). Its outcome then follows the last
  // message of the nearest turn it retries that has one.
  const outcomesAfter = new Map<number, BotTurnView[]>();
  for (const turn of Object.values(state.turns).sort(turnOrder)) {
    if (lastIndexByTurn.has(turn.id) || !outcomeShown(turn)) continue;
    const walked = new Set([turn.id]);
    let anchor = turn.retryOfTurnId;
    while (anchor && !lastIndexByTurn.has(anchor) && !walked.has(anchor)) {
      walked.add(anchor);
      anchor = state.turns[anchor]?.retryOfTurnId ?? null;
    }
    const index = anchor ? lastIndexByTurn.get(anchor) : undefined;
    if (index === undefined) continue;
    outcomesAfter.set(index, [...(outcomesAfter.get(index) ?? []), turn]);
  }

  const rows: BotThreadRow[] = [];
  state.messages.forEach((message, index) => {
    if (message.view === "card_resolution") return;
    const previous = rows.at(-1);
    const turn = message.turnId ? state.turns[message.turnId] : undefined;
    const lastOfTurn = Boolean(message.turnId && lastIndexByTurn.get(message.turnId) === index);
    if (message.view === "tool_step") {
      const active = lastOfTurn && turn?.status === "running";
      if (previous?.type === "tools" && previous.turnId === message.turnId) {
        previous.steps.push(message);
        previous.active = active;
      } else {
        rows.push({
          type: "tools",
          key: `tools-${message.sequence}`,
          turnId: message.turnId,
          active,
          steps: [message],
        });
      }
    } else if (message.view === "card") {
      rows.push({
        type: "card",
        key: `card-${message.sequence}`,
        message,
        resolution: resolutions.get(message.id)?.resolution ?? null,
        resolvedSequence: resolutions.get(message.id)?.sequence ?? null,
        actedAfter: state.cardBoundaries?.[message.id] ?? null,
      });
    } else {
      rows.push({ type: "message", key: `message-${message.sequence}`, message });
    }
    if (
      message.turnId &&
      lastOfTurn &&
      !turnsWithNotice.has(message.turnId) &&
      outcomeShown(turn)
    ) {
      rows.push({
        type: "turn-outcome",
        key: `turn-${turn.id}`,
        turn,
        outcome: botTurnOutcomeKind(turn),
      });
    }
    for (const retry of outcomesAfter.get(index) ?? []) {
      rows.push({
        type: "turn-outcome",
        key: `turn-${retry.id}`,
        turn: retry,
        outcome: botTurnOutcomeKind(retry),
      });
    }
  });
  for (const pending of state.pending) {
    rows.push({ type: "pending", key: `pending-${pending.requestId}`, pending });
  }
  return rows;
}

const BLANK = /^[ \t\r\n]*$/u;

/** Characters as `post_bot_message` counts them (code points). */
export function botMessageLength(text: string) {
  return Array.from(text).length;
}

/** Nothing to send, by the server's test for blank input (a no-break space is text). */
export function blankBotMessage(text: string) {
  return BLANK.test(text);
}

/** The text to send, trimmed the way the server tests for blank input; null when unsendable. */
export function sendableBotMessage(text: string): string | null {
  if (blankBotMessage(text)) return null;
  const trimmed = text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/gu, "");
  return botMessageLength(trimmed) <= BOT_MESSAGE_MAX_CHARACTERS ? trimmed : null;
}

export type BotCardStatus =
  | { state: "pending" }
  | { state: "confirming" | "dismissing" }
  | {
      state: "confirmed" | "dismissed" | "failed";
      resultCode: string | null;
      /** The member's edited text that was sent instead of the draft; null when unedited. */
      sentText: string | null;
      /** The action ran here but the outcome is not recorded yet. */
      saving: "recording" | "record_failed" | null;
    }
  | { state: "expired" }
  /** The bot is archived or unreachable: the card can no longer be resolved. */
  | { state: "closed" };

const OUTCOME_STATE = {
  confirmed: "confirmed",
  dismissed: "dismissed",
  failed: "failed",
} as const satisfies Record<BotCardOutcome, string>;

/**
 * How a card shows now. A recorded resolution always wins; then what this tab
 * did; then expiry, judged on the card's own `expires_at`.
 */
export function botCardStatus({
  card,
  closed,
  local,
  now,
  resolution,
}: {
  card: { expiresAt: string };
  closed: boolean;
  local: BotCardLocalState | undefined;
  now: number;
  resolution: BotCardResolution | null;
}): BotCardStatus {
  if (resolution) {
    return {
      state: OUTCOME_STATE[resolution.outcome],
      resultCode: resolution.resultCode,
      sentText: resolution.sentText,
      saving: null,
    };
  }
  if (local?.phase === "confirming" || local?.phase === "dismissing") return { state: local.phase };
  if (local) {
    return {
      state: OUTCOME_STATE[local.outcome],
      resultCode: local.resultCode,
      sentText: local.sentText ?? null,
      saving: local.phase,
    };
  }
  if (Date.parse(card.expiresAt) <= now) return { state: "expired" };
  if (closed) return { state: "closed" };
  return { state: "pending" };
}

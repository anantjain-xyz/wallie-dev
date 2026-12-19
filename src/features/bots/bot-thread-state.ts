import { BOT_MESSAGE_MAX_CHARACTERS } from "./bot-thread-contracts";
import type {
  BotSummary,
  BotThreadMessage,
  BotThreadPage,
  BotTurnView,
} from "./bot-thread-contracts";
import type { BotSendErrorCode } from "./bot-send-errors";

/** A message the viewer sent that the server has not confirmed yet. */
export type PendingBotMessage = {
  requestId: string;
  text: string;
  status: "sending" | "failed";
  error: BotSendErrorCode | null;
};

export type BotThreadState = {
  bot: BotSummary;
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
};

export type BotThreadAction =
  | { type: "older-loaded"; page: BotThreadPage }
  | { type: "newer-loaded"; page: BotThreadPage }
  | { type: "send-started"; requestId: string; text: string }
  | { type: "send-succeeded"; message: BotThreadMessage }
  | { type: "send-failed"; requestId: string; error: BotSendErrorCode }
  | { type: "pending-dismissed"; requestId: string }
  | { type: "unavailable" };

export function initialBotThreadState(page: BotThreadPage): BotThreadState {
  return {
    bot: page.bot,
    messages: mergeMessages([], page.messages),
    turns: mergeTurns({}, page.turns),
    pending: [],
    syncFloor: Math.max(0, (page.messages[0]?.sequence ?? 1) - 1),
    hasOlder: page.hasOlder,
    unavailable: false,
  };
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

function applyPage(state: BotThreadState, page: BotThreadPage, older: boolean): BotThreadState {
  const messages = mergeMessages(state.messages, page.messages);
  return {
    ...state,
    bot: page.bot,
    messages,
    turns: mergeTurns(state.turns, page.turns),
    pending: settlePending(state.pending, page.messages),
    hasOlder: older ? page.hasOlder : state.hasOlder,
  };
}

export function botThreadReducer(state: BotThreadState, action: BotThreadAction): BotThreadState {
  switch (action.type) {
    case "older-loaded":
      return applyPage(state, action.page, true);
    case "newer-loaded":
      return applyPage(state, action.page, false);
    case "send-started": {
      const retry = state.pending.some(({ requestId }) => requestId === action.requestId);
      const entry: PendingBotMessage = {
        requestId: action.requestId,
        text: action.text,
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
        bot: action.error === "archived" ? { ...state.bot, status: "archived" } : state.bot,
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
    case "unavailable":
      return { ...state, unavailable: true };
  }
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

export type BotWorkingState = "queued" | "running" | null;

/**
 * Whether Wallie is answering. A turn the viewer's newest message points at but
 * no read has returned yet counts as queued: posting always enqueues one.
 */
export function botWorkingState(
  state: Pick<BotThreadState, "messages" | "turns">,
): BotWorkingState {
  const turns = Object.values(state.turns);
  if (turns.some(({ status }) => status === "running")) return "running";
  if (turns.some(({ status }) => status === "queued")) return "queued";
  const newestUser = state.messages.findLast((message) => message.view === "user");
  return newestUser?.turnId && !state.turns[newestUser.turnId] ? "queued" : null;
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
  | { type: "turn-outcome"; key: string; turn: BotTurnView }
  | { type: "pending"; key: string; pending: PendingBotMessage };

/**
 * Canceled turns that need no explanation: a superseded turn's messages are
 * answered by the queued turn that replaced it.
 */
const SILENT_CANCEL_CODES = new Set(["superseded"]);

function outcomeShown(turn: BotTurnView | undefined): turn is BotTurnView {
  if (!turn) return false;
  if (turn.status === "failed") return true;
  return turn.status === "canceled" && !SILENT_CANCEL_CODES.has(turn.errorCode ?? "");
}

/**
 * The thread as rows, oldest first: consecutive tool steps of one turn fold
 * into one activity row, and a failed or canceled turn's outcome follows its
 * last loaded message unless the turn already posted a notice explaining it.
 * Unconfirmed sends come last.
 */
export function buildBotThreadRows(
  state: Pick<BotThreadState, "messages" | "turns" | "pending">,
): BotThreadRow[] {
  const lastIndexByTurn = new Map<string, number>();
  const turnsWithNotice = new Set<string>();
  state.messages.forEach((message, index) => {
    if (!message.turnId) return;
    lastIndexByTurn.set(message.turnId, index);
    if (message.view === "notice") turnsWithNotice.add(message.turnId);
  });

  const rows: BotThreadRow[] = [];
  state.messages.forEach((message, index) => {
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
    } else {
      rows.push({ type: "message", key: `message-${message.sequence}`, message });
    }
    if (
      message.turnId &&
      lastOfTurn &&
      !turnsWithNotice.has(message.turnId) &&
      outcomeShown(turn)
    ) {
      rows.push({ type: "turn-outcome", key: `turn-${turn.id}`, turn });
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

/** The text to send, trimmed the way the server tests for blank input; null when unsendable. */
export function sendableBotMessage(text: string): string | null {
  if (BLANK.test(text)) return null;
  const trimmed = text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/gu, "");
  return botMessageLength(trimmed) <= BOT_MESSAGE_MAX_CHARACTERS ? trimmed : null;
}

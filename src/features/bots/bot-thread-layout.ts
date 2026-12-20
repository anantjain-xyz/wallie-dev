import type { BotBrief } from "@/lib/bots/message-payload";

import type { BotThreadRow } from "./bot-thread-state";

type BotToolStep = Extract<BotThreadRow, { type: "tools" }>["steps"][number];

/**
 * How the conversation is laid out on screen, from the thread's rows: a day
 * line where the day changes, the member's messages on their own, and the
 * bot's rows of one turn gathered under one avatar, name and time (its
 * activity, answer, cards and outcome). Session events and memory notices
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
  /** The calendar day of a timestamp, in the zone the page shows times in. */
  dayOf: (iso: string) => string;
};

export function buildBotThreadLayout({
  rows,
  liveTurnId,
  liveAt,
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

  if (liveTurnId) {
    const last = items.at(-1);
    if (last?.kind === "bot" && last.turnId === liveTurnId) {
      last.live = true;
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

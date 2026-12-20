import { describe, expect, it } from "vitest";

import type { BotThreadMessage, BotTurnView } from "./bot-thread-contracts";
import { botNewBelowCount, buildBotThreadLayout } from "./bot-thread-layout";
import { buildBotThreadRows, type PendingBotMessage } from "./bot-thread-state";
import { botClockTime, botDayLabel, botDayOf } from "./bot-thread-time";

const at = (day: number, hour: number) =>
  `2026-12-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
let sequence = 0;
const base = (turnId: string | null, createdAt: string) => {
  sequence += 1;
  return { id: `m${sequence}`, sequence, requestId: `r${sequence}`, turnId, createdAt };
};
const user = (turnId: string, createdAt: string): BotThreadMessage => ({
  ...base(turnId, createdAt),
  view: "user",
  text: "hi",
});
const reply = (turnId: string, createdAt: string): BotThreadMessage => ({
  ...base(turnId, createdAt),
  view: "bot",
  html: "<p>ok</p>" as Extract<BotThreadMessage, { view: "bot" }>["html"],
});
const step = (turnId: string, createdAt: string): BotThreadMessage =>
  ({
    ...base(turnId, createdAt),
    view: "tool_step",
    step: {
      tool: "list_runs",
      arguments: null,
      status: "succeeded",
      summary: "Listed runs",
      errorCode: null,
    },
  }) as BotThreadMessage;
const event = (createdAt: string): BotThreadMessage =>
  ({
    ...base(null, createdAt),
    view: "memory",
    memory: { change: "saved", noteId: "n1", note: "Short answers.", by: "wallie" },
  }) as BotThreadMessage;
const turn = (id: string, status: BotTurnView["status"], extra: Partial<BotTurnView> = {}) => ({
  id,
  status,
  errorCode: null,
  errorDetail: null,
  queuedAt: at(19, 10),
  retryOfTurnId: null,
  updatedAt: at(19, 10),
  ...extra,
});

function layout(
  messages: BotThreadMessage[],
  turns: BotTurnView[],
  live: string | null = null,
  pending: PendingBotMessage[] = [],
) {
  const rows = buildBotThreadRows({
    messages,
    turns: Object.fromEntries(turns.map((item) => [item.id, item])),
    pending,
  });
  return buildBotThreadLayout({
    rows,
    liveTurnId: live,
    liveAt: live ? at(20, 9) : null,
    dayOf: (iso) => botDayOf(iso, false),
  });
}

describe("buildBotThreadLayout", () => {
  it("puts a day line where the day changes and gathers each turn's rows", () => {
    const items = layout(
      [
        user("t1", at(19, 10)),
        step("t1", at(19, 10)),
        reply("t1", at(19, 10)),
        user("t2", at(20, 9)),
        reply("t2", at(20, 9)),
      ],
      [turn("t1", "succeeded"), turn("t2", "succeeded")],
    );
    expect(items.map((item) => item.kind)).toEqual([
      "day",
      "member",
      "bot",
      "day",
      "member",
      "bot",
    ]);
    const first = items[2] as Extract<(typeof items)[number], { kind: "bot" }>;
    expect(first.rows.map((row) => row.type)).toEqual(["tools", "message"]);
    expect(first.key).toBe("bot-t1-0");
  });

  it("ends the working turn's group in a live line, or adds one with the same key", () => {
    const working = layout(
      [user("t1", at(20, 9)), step("t1", at(20, 9))],
      [turn("t1", "running")],
      "t1",
    );
    expect(working.at(-1)).toMatchObject({ kind: "bot", key: "bot-t1-0", live: true });
    const thinking = layout([user("t2", at(20, 9))], [], "t2");
    expect(thinking.at(-1)).toMatchObject({ kind: "bot", key: "bot-t2-0", live: true, rows: [] });
  });

  it("keeps the working turn's latest step on its live line when an event follows it", () => {
    const items = layout(
      [user("t1", at(20, 9)), step("t1", at(20, 9)), event(at(20, 9))],
      [turn("t1", "running")],
      "t1",
    );
    expect(items.map((item) => item.kind)).toEqual(["day", "member", "bot", "event", "bot"]);
    // The steps stay where they happened; the live line below the event names the latest.
    expect(items[2]).toMatchObject({ key: "bot-t1-0", live: false, liveStep: null });
    expect(items.at(-1)).toMatchObject({
      key: "bot-t1-1",
      live: true,
      rows: [],
      liveStep: { step: { summary: "Listed runs" } },
    });
    // An answer after the steps is not a step in progress.
    const answered = layout(
      [user("t2", at(20, 9)), step("t2", at(20, 9)), reply("t2", at(20, 9)), event(at(20, 9))],
      [turn("t2", "running")],
      "t2",
    );
    expect(answered.at(-1)).toMatchObject({ live: true, liveStep: null });
  });

  it("keeps unsent messages last, after the working line", () => {
    const items = layout([user("t1", at(20, 9))], [], "t1", [
      { requestId: "p1", text: "and?", status: "sending", error: null },
    ]);
    expect(items.slice(-2).map((item) => item.kind)).toEqual(["bot", "member"]);
  });

  it("marks a stopped turn and leaves memory notices on their own", () => {
    const items = layout(
      [user("t1", at(20, 9)), step("t1", at(20, 9)), event(at(20, 9))],
      [turn("t1", "canceled", { errorCode: "stopped_by_member" })],
    );
    const group = items.find((item) => item.kind === "bot");
    expect(group).toMatchObject({ stopped: true });
    expect(items.at(-1)?.kind).toBe("event");
  });

  it("counts the messages that arrived below, not settling notices or steps", () => {
    expect(
      botNewBelowCount(
        [
          { sequence: 1, view: "user" },
          { sequence: 2, view: "tool_step" },
          { sequence: 3, view: "bot" },
          { sequence: 4, view: "card_resolution" },
        ],
        1,
      ),
    ).toBe(1);
  });
});

describe("thread times", () => {
  it("labels today and yesterday and shows UTC times before hydration", () => {
    const now = Date.parse(at(20, 12));
    expect(botDayLabel(at(20, 1), now, false)).toBe("Today");
    expect(botDayLabel(at(19, 23), now, false)).toBe("Yesterday");
    expect(botDayLabel(at(1, 12), now, false)).toBe("Tuesday, Dec 1");
    expect(botClockTime("2026-12-20T15:30:00.000Z", false)).toBe("3:30 PM");
  });
});

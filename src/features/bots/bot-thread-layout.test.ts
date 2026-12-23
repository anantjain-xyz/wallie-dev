import { describe, expect, it } from "vitest";

import { testCard, testCardMessage, testNewSessionCard, testResolution } from "./bot-card.fixtures";
import type { BotThreadMessage, BotTurnView } from "./bot-thread-contracts";
import {
  BOT_EVENT_WAITING_MS,
  botNewBelowCount,
  botOpenEventKeys,
  botOpenEventSessionIds,
  botWaitingItems,
  buildBotThreadLayout,
} from "./bot-thread-layout";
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

describe("botWaitingItems", () => {
  const CARD_SESSION = testCard("approve").session;
  const now = Date.parse(at(20, 12));
  const sessionEvent = (
    kind: "review_ready" | "clarification_asked" | "run_failed" | "session_done",
    createdAt: string,
    session: { id: string; number: number } = CARD_SESSION,
    reason: "run_error" | "budget_exhausted" | null = null,
  ): BotThreadMessage =>
    ({
      ...base(null, createdAt),
      view: "session_event",
      event: {
        event: kind,
        sentence: "Something changed.",
        session: {
          ...session,
          title: "Fix the flaky test",
          path: `/w/acme/sessions/${session.number}`,
        },
        stageName: "Plan",
        reason,
        artifactId: null,
        clarificationId: null,
      },
    }) as BotThreadMessage;
  const other = { id: "b0730000-0000-4000-8000-0000000000e1", number: 31 };
  const cardAt = (card: Parameters<typeof testCardMessage>[0], seq: number) => ({
    ...testCardMessage(card, seq),
    id: `card-message-${seq}`,
  });
  function waiting(
    messages: BotThreadMessage[],
    options: {
      closed?: boolean;
      cards?: Parameters<typeof botWaitingItems>[0]["cards"];
      cardBoundaries?: Record<string, number>;
      sessions?: Parameters<typeof botWaitingItems>[0]["sessions"];
    } = {},
  ) {
    const rows = buildBotThreadRows({
      messages,
      turns: {},
      pending: [],
      cardBoundaries: options.cardBoundaries,
    });
    return botWaitingItems({
      rows,
      cards: options.cards ?? {},
      closed: options.closed ?? false,
      now,
      sessions: options.sessions,
    });
  }

  it("lists pending cards and events that ask something, in thread order", () => {
    const approve = cardAt(testCard("approve"), 900);
    const start = cardAt(testNewSessionCard(), 901);
    const items = waiting([
      sessionEvent("run_failed", at(20, 9), other, "run_error"),
      approve,
      start,
      sessionEvent("session_done", at(20, 10), { id: "s-done", number: 40 }),
    ]);
    expect(items.map(({ kind, label, name, tone }) => ({ kind, label, name, tone }))).toEqual([
      {
        kind: "event",
        label: "Run failed · #31",
        name: "Run failed: #31 Fix the flaky test",
        tone: "danger",
      },
      { kind: "card", label: "Approve · #12", name: "Approve Plan v2 of #12", tone: "accent" },
      {
        kind: "card",
        label: "Start session · Platform",
        name: "Start a session in Platform",
        tone: "accent",
      },
    ]);
  });

  it("leaves out cards that are resolved, in flight, expired, closed or unknown", () => {
    const approve = cardAt(testCard("approve"), 910);
    const retry = cardAt(testCard("retry"), 911);
    const expired = cardAt(testCard("archive", { expiresAt: at(20, 11) }), 912);
    const unknown = {
      ...cardAt(testCard("cancel"), 913),
      card: { kind: "unknown", sentence: "?" },
    };
    const messages = [
      approve,
      retry,
      expired,
      unknown as BotThreadMessage,
      testResolution(approve.id, "dismissed", 914),
    ];
    expect(waiting(messages, { cards: { [retry.id]: { phase: "confirming" } } })).toEqual([]);
    expect(waiting([cardAt(testCard("approve"), 915)], { closed: true })).toEqual([]);
  });

  it("goes by when a card was confirmed, not when it was proposed", () => {
    const eventAt = (seq: number) => ({
      ...sessionEvent("run_failed", at(20, 9), CARD_SESSION, "run_error"),
      sequence: seq,
    });
    // Proposed before the run failed, confirmed after it: the archive answered it.
    const archive = cardAt(testCard("archive"), 930);
    const answered = [archive, eventAt(931), testResolution(archive.id, "confirmed", 932)];
    expect(waiting(answered)).toEqual([]);
    expect([
      ...botOpenEventKeys({
        rows: buildBotThreadRows({ messages: answered, turns: {}, pending: [] }),
        cards: {},
        closed: false,
        now,
      }),
    ]).toEqual([]);
    // Confirmed before the run failed: the failure is news.
    const retry = cardAt(testCard("retry"), 933);
    expect(
      waiting([retry, testResolution(retry.id, "confirmed", 934), eventAt(935)]).map(
        ({ kind }) => kind,
      ),
    ).toEqual(["event"]);
    // Confirmed in this tab and not recorded yet: it answers what the thread
    // showed when its action finished, and a later event is news.
    const local = cardAt(testCard("retry"), 936);
    const unrecorded = (afterSequence?: number) => ({
      cards: {
        [local.id]: {
          phase: "record_failed" as const,
          outcome: "confirmed" as const,
          resultCode: null,
        },
      },
      cardBoundaries: afterSequence === undefined ? {} : { [local.id]: afterSequence },
    });
    expect(waiting([local, eventAt(937)], unrecorded(937))).toEqual([]);
    const failedAgain = [local, eventAt(937), eventAt(938)];
    expect(waiting(failedAgain, unrecorded(937)).map(({ kind }) => kind)).toEqual(["event"]);
    // Saving that outcome later does not make it answer the newer failure.
    expect(
      waiting([...failedAgain, testResolution(local.id, "confirmed", 939)], {
        cardBoundaries: { [local.id]: 937 },
      }).map(({ kind }) => kind),
    ).toEqual(["event"]);
    // An outcome kept from before this was noted: only what came before the card.
    expect(waiting([local, eventAt(937)], unrecorded()).map(({ kind }) => kind)).toEqual(["event"]);
  });

  it("drops an event that the thread answered", () => {
    const later = sessionEvent("session_done", at(20, 10));
    // A later event about the same session.
    expect(waiting([sessionEvent("review_ready", at(20, 9)), later])).toEqual([]);
    // A waiting card about the same session stands for it in the tray, wherever
    // it is, while the event row keeps its questions.
    const pendingCard = cardAt(testCard("approve"), 920);
    const review = sessionEvent("review_ready", at(20, 9));
    expect(waiting([pendingCard, review]).map(({ kind }) => kind)).toEqual(["card"]);
    expect([
      ...botOpenEventKeys({
        rows: buildBotThreadRows({ messages: [pendingCard, review], turns: {}, pending: [] }),
        cards: {},
        closed: false,
        now,
      }),
    ]).toEqual([`message-${review.sequence}`]);
    // A card about it confirmed after the event; a dismissed one answers nothing.
    const confirmed = cardAt(testCard("approve"), 921);
    expect(
      waiting([
        sessionEvent("review_ready", at(20, 9)),
        confirmed,
        testResolution(confirmed.id, "confirmed", 922),
      ]),
    ).toEqual([]);
    const dismissed = cardAt(testCard("approve"), 923);
    expect(
      waiting([
        sessionEvent("review_ready", at(20, 9)),
        dismissed,
        testResolution(dismissed.id, "dismissed", 924),
      ]).map(({ kind }) => kind),
    ).toEqual(["event"]);
    // An event about another session stays.
    expect(
      waiting([sessionEvent("clarification_asked", at(20, 9), other), later]).map(
        ({ label }) => label,
      ),
    ).toEqual(["Question waiting · #31"]);
  });

  describe("with the sessions' live review state", () => {
    const ARTIFACT_V1 = "a0000000-0000-4000-8000-000000000001";
    const ARTIFACT_V2 = "a0000000-0000-4000-8000-000000000002";
    const QUESTION = "c0000000-0000-4000-8000-000000000001";
    const about = (
      message: BotThreadMessage,
      artifactId: string | null,
      clarificationId: string | null = null,
    ) => {
      const notice = message as Extract<BotThreadMessage, { view: "session_event" }>;
      return { ...notice, event: { ...notice.event, artifactId, clarificationId } };
    };
    const review = (artifactId: string | null = ARTIFACT_V1, createdAt = at(20, 9)) =>
      about(sessionEvent("review_ready", createdAt), artifactId);
    const state = (
      reviewArtifactId: string | null,
      pendingClarificationIds: string[] = [],
      sessionId = CARD_SESSION.id,
    ) => ({ [sessionId]: { sessionId, reviewArtifactId, pendingClarificationIds } });

    it("drops a review once its session is no longer awaiting it", () => {
      // Approved, rejected or archived anywhere: nothing awaits review.
      const answered = [review()];
      expect(waiting(answered, { sessions: state(null) })).toEqual([]);
      expect([
        ...botOpenEventKeys({
          rows: buildBotThreadRows({ messages: answered, turns: {}, pending: [] }),
          cards: {},
          closed: false,
          now,
          sessions: state(null),
        }),
      ]).toEqual([]);
      // Still awaiting this artifact: it waits, exactly as before.
      expect(waiting([review()], { sessions: state(ARTIFACT_V1) })).toHaveLength(1);
      // A notice from before artifacts were named waits while anything awaits review.
      expect(waiting([review(null)], { sessions: state(ARTIFACT_V2) })).toHaveLength(1);
      expect(waiting([review(null)], { sessions: state(null) })).toEqual([]);
    });

    it("drops a review of an older version, not the one under review", () => {
      expect(waiting([review(ARTIFACT_V1)], { sessions: state(ARTIFACT_V2) })).toEqual([]);
      expect(
        waiting([review(ARTIFACT_V2)], { sessions: state(ARTIFACT_V2) }).map(({ label }) => label),
      ).toEqual(["Ready for review · #12"]);
    });

    it("drops a question once it is no longer pending", () => {
      const question = about(
        sessionEvent("clarification_asked", at(20, 9)),
        ARTIFACT_V1,
        QUESTION,
      );
      expect(waiting([question], { sessions: state(ARTIFACT_V1, [QUESTION]) })).toHaveLength(1);
      expect(waiting([question], { sessions: state(ARTIFACT_V1, []) })).toEqual([]);
      expect(waiting([question], { sessions: state(null, [QUESTION]) })).toEqual([]);
    });

    it("falls back to the thread's own rules when a session's state is unknown", () => {
      const sessions = state(null, [], other.id);
      expect(waiting([review()], { sessions })).toHaveLength(1);
      expect(waiting([review()])).toHaveLength(1);
      const old = new Date(now - BOT_EVENT_WAITING_MS).toISOString();
      expect(waiting([review(ARTIFACT_V1, old)], { sessions: state(ARTIFACT_V1) })).toEqual([]);
    });

    it("leaves failed runs to the thread's own rules", () => {
      const failed = sessionEvent("run_failed", at(20, 9), CARD_SESSION, "run_error");
      expect(waiting([failed], { sessions: state(null) }).map(({ kind }) => kind)).toEqual([
        "event",
      ]);
    });

    it("names the sessions of open reviews and questions for the next read", () => {
      const question = about(
        sessionEvent("clarification_asked", at(20, 9), other),
        ARTIFACT_V1,
        QUESTION,
      );
      const messages = [
        review(),
        question,
        sessionEvent("run_failed", at(20, 10), { id: "s-failed", number: 50 }, "run_error"),
      ];
      const input = {
        rows: buildBotThreadRows({ messages, turns: {}, pending: [] }),
        cards: {},
        closed: false,
        now,
      };
      expect(botOpenEventSessionIds(input)).toEqual([CARD_SESSION.id, other.id]);
      // A review answered elsewhere is no longer asked about.
      expect(botOpenEventSessionIds({ ...input, sessions: state(null) })).toEqual([other.id]);
    });
  });

  it("stops counting an event after a day", () => {
    const old = new Date(now - BOT_EVENT_WAITING_MS).toISOString();
    const recent = new Date(now - BOT_EVENT_WAITING_MS + 60_000).toISOString();
    expect(waiting([sessionEvent("review_ready", old)])).toEqual([]);
    expect(waiting([sessionEvent("review_ready", recent)])).toHaveLength(1);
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

import { describe, expect, it } from "vitest";

import type { SanitizedMarkdownHtml } from "@/components/shared/markdown-content";

import { testCard, testCardMessage, testNewSessionCard, testResolution } from "./bot-card.fixtures";
import type { BotThreadMessage, BotThreadPage, BotTurnView } from "./bot-thread-contracts";
import {
  botCardStatus,
  botMessageLength,
  botThreadReducer,
  type BotThreadAction,
  botThreadSyncedThrough,
  botRetryableTurnId,
  botActiveTurnId,
  botStopPending,
  botStoppableTurnId,
  botTurnOutcomeKind,
  botWorkingState,
  buildBotThreadRows,
  initialBotThreadState,
  sendableBotMessage,
} from "./bot-thread-state";

const bot = {
  id: "bot",
  name: "Wallie",
  status: "active",
  isDefault: true,
  job: "",
  look: "classic",
  color: "indigo",
} as const;
const meta = (sequence: number, turnId: string | null = "t1", requestId = `r${sequence}`) => ({
  id: `m${sequence}`,
  sequence,
  requestId,
  turnId,
  createdAt: `2026-12-19T10:00:${String(sequence).padStart(2, "0")}.000Z`,
});
const user = (sequence: number, turnId: string | null = "t1", requestId?: string) =>
  ({
    ...meta(sequence, turnId, requestId),
    view: "user",
    text: `u${sequence}`,
  }) as BotThreadMessage;
const reply = (sequence: number, turnId = "t1") =>
  ({
    ...meta(sequence, turnId),
    view: "bot",
    html: `<p>b${sequence}</p>` as SanitizedMarkdownHtml,
  }) as BotThreadMessage;
const tool = (sequence: number, turnId = "t1") =>
  ({
    ...meta(sequence, turnId),
    view: "tool_step",
    step: {
      tool: "list_sessions",
      status: "succeeded",
      summary: "Listed sessions",
      arguments: null,
      errorCode: null,
    },
  }) as BotThreadMessage;
const notice = (sequence: number, turnId: string | null = "t1") =>
  ({
    ...meta(sequence, turnId),
    view: "notice",
    notice: {
      kind: "openrouter_key_required",
      errorCode: "openrouter_key_missing",
      secretName: "OPENROUTER_API_KEY",
    },
    text: "This workspace has no OpenRouter API key.",
  }) as BotThreadMessage;
const turn = (
  id: string,
  status: BotTurnView["status"],
  updatedAt = "2026-12-19T10:00:00.000Z",
  errorCode: string | null = null,
): BotTurnView => ({
  id,
  status,
  errorCode,
  errorDetail: null,
  queuedAt: updatedAt,
  retryOfTurnId: null,
  updatedAt,
});
const page = (messages: BotThreadMessage[], extra: Partial<BotThreadPage> = {}): BotThreadPage => ({
  bot,
  messages,
  turns: [],
  hasOlder: false,
  hasMoreNewer: false,
  ...extra,
});

describe("bot thread state", () => {
  it("prepends older pages in sequence order without duplicates and takes their hasOlder", () => {
    let state = initialBotThreadState(page([user(51), reply(52)], { hasOlder: true }));
    state = botThreadReducer(state, {
      type: "older-loaded",
      page: page([user(49), reply(50), user(51)], { hasOlder: false }),
    });
    expect(state.messages.map(({ sequence }) => sequence)).toEqual([49, 50, 51, 52]);
    expect(state.hasOlder).toBe(false);
    // A catch-up read never changes whether older history exists.
    state = botThreadReducer(state, { type: "newer-loaded", page: page([reply(53)]) });
    expect(state.hasOlder).toBe(false);
  });

  it("keeps the newest review state each read reported, by session", () => {
    const awaiting = { sessionId: "s1", reviewArtifactId: "a1", pendingClarificationIds: [] };
    const other = { sessionId: "s2", reviewArtifactId: "a2", pendingClarificationIds: ["q"] };
    let state = initialBotThreadState(page([user(51)], { sessionStates: [awaiting, other] }));
    expect(state.sessionStates).toEqual({ s1: awaiting, s2: other });
    // Approved elsewhere: the next catch-up read says so; other sessions keep theirs.
    const approved = { ...awaiting, reviewArtifactId: null };
    state = botThreadReducer(state, {
      type: "newer-loaded",
      page: page([], { sessionStates: [approved] }),
    });
    expect(state.sessionStates).toEqual({ s1: approved, s2: other });
    // A read that could not report any leaves what the thread knew.
    state = botThreadReducer(state, { type: "older-loaded", page: page([user(50)]) });
    expect(state.sessionStates).toEqual({ s1: approved, s2: other });
    expect(initialBotThreadState(page([])).sessionStates).toEqual({});
  });

  it.each(["older-loaded", "newer-loaded"] as const)(
    "keeps a change of the bot over the summary of an %s read begun before it",
    (type) => {
      const change = (action: BotThreadAction) => {
        const before = initialBotThreadState(page([user(51)], { hasOlder: true }));
        const after = botThreadReducer(before, action);
        const read = { type, page: page([reply(52)]), botRevision: before.botRevision };
        const late = botThreadReducer(after, read);
        // Only the summary is stale: its messages are kept.
        expect(late.messages.map(({ sequence }) => sequence)).toEqual([51, 52]);
        // A read begun after the change replaces the summary.
        expect(botThreadReducer(after, { ...read, botRevision: after.botRevision }).bot).toEqual(
          bot,
        );
        return late.bot;
      };
      expect(change({ type: "bot-updated", bot: { name: "Research" } }).name).toBe("Research");
      const refused = { requestId: "req-1", error: "archived" } as const;
      expect(change({ type: "send-failed", ...refused }).status).toBe("archived");
      expect(change({ type: "retry-failed", turnId: "t1", ...refused }).status).toBe("archived");
    },
  );

  it("replaces an optimistic message once the server confirms its request id", () => {
    let state = initialBotThreadState(page([]));
    state = botThreadReducer(state, { type: "send-started", requestId: "req-1", text: "hi" });
    expect(state.pending).toEqual([
      { requestId: "req-1", text: "hi", status: "sending", error: null },
    ]);
    expect(buildBotThreadRows(state).map(({ type }) => type)).toEqual(["pending"]);

    // Realtime catch-up can land before the POST response; both settle the same row.
    state = botThreadReducer(state, {
      type: "newer-loaded",
      page: page([user(1, "t1", "req-1")]),
    });
    expect(state.pending).toEqual([]);
    state = botThreadReducer(state, { type: "send-succeeded", message: user(1, "t1", "req-1") });
    expect(state.messages).toHaveLength(1);
    expect(state.pending).toEqual([]);
  });

  it("keeps a failed send for a retry with the same request id", () => {
    let state = initialBotThreadState(page([]));
    state = botThreadReducer(state, { type: "send-started", requestId: "req-1", text: "hi" });
    state = botThreadReducer(state, { type: "send-failed", requestId: "req-1", error: "network" });
    expect(state.pending[0]).toMatchObject({ status: "failed", error: "network" });
    state = botThreadReducer(state, { type: "send-started", requestId: "req-1", text: "hi" });
    expect(state.pending).toEqual([
      { requestId: "req-1", text: "hi", status: "sending", error: null },
    ]);
    state = botThreadReducer(state, { type: "pending-dismissed", requestId: "req-1" });
    expect(state.pending).toEqual([]);
  });

  it("takes the owner's rename and archive at once, keeping the rest of the bot", () => {
    let state = initialBotThreadState(page([]));
    state = botThreadReducer(state, { type: "bot-updated", bot: { name: "Research" } });
    expect(state.bot).toEqual({ ...bot, name: "Research" });
    state = botThreadReducer(state, { type: "bot-updated", bot: { status: "archived" } });
    expect(state.bot).toEqual({ ...bot, name: "Research", status: "archived" });
    state = botThreadReducer(state, { type: "bot-updated", bot: { status: "active" } });
    expect(state.bot.status).toBe("active");
  });

  it("shows a saved job, look and colour at once, and lets the next read replace them", () => {
    let state = initialBotThreadState(page([]));
    state = botThreadReducer(state, {
      type: "bot-updated",
      bot: { job: "Reviews plans", look: "boxy", color: "pink" },
    });
    expect(state.bot).toEqual({ ...bot, job: "Reviews plans", look: "boxy", color: "pink" });
    // Edited again in another tab: the read's summary wins, nothing local masks it.
    const elsewhere = { ...bot, job: "Triage", look: "dot" as const, color: "amber" as const };
    state = botThreadReducer(state, {
      type: "newer-loaded",
      page: { ...page([]), bot: elsewhere },
    });
    expect(state.bot).toEqual(elsewhere);
  });

  it("marks the bot archived when a send is refused for that reason", () => {
    let state = initialBotThreadState(page([]));
    state = botThreadReducer(state, { type: "send-started", requestId: "req-1", text: "hi" });
    state = botThreadReducer(state, { type: "send-failed", requestId: "req-1", error: "archived" });
    expect(state.bot.status).toBe("archived");
  });

  it("catches up from the last gapless sequence, not from a confirmed send that skipped ahead", () => {
    expect(botThreadSyncedThrough(initialBotThreadState(page([])))).toBe(0);
    let state = initialBotThreadState(page([user(41), reply(42)]));
    expect(botThreadSyncedThrough(state)).toBe(42);
    // The bot wrote 43-44 while this send was in flight; its confirmation is 45.
    state = botThreadReducer(state, { type: "send-succeeded", message: user(45, "t2") });
    expect(botThreadSyncedThrough(state)).toBe(42);
    state = botThreadReducer(state, {
      type: "newer-loaded",
      page: page([tool(43), reply(44), user(45, "t2")]),
    });
    expect(botThreadSyncedThrough(state)).toBe(45);
    // Older history loading above the opening read does not move the cursor back.
    state = botThreadReducer(state, { type: "older-loaded", page: page([user(39), reply(40)]) });
    expect(botThreadSyncedThrough(state)).toBe(45);
  });

  it("catches up from the start when a send confirmation is the first message of a thread that opened empty", () => {
    // Another tab posted 1-2 after this one opened; this tab's send confirms as 3.
    let state = initialBotThreadState(page([]));
    state = botThreadReducer(state, { type: "send-succeeded", message: user(3, "t2") });
    expect(botThreadSyncedThrough(state)).toBe(0);
    state = botThreadReducer(state, {
      type: "newer-loaded",
      page: page([user(1), reply(2), user(3, "t2")]),
    });
    expect(state.messages.map(({ sequence }) => sequence)).toEqual([1, 2, 3]);
    expect(botThreadSyncedThrough(state)).toBe(3);
  });

  it("keeps the most recently updated copy of a turn whatever order reads land in", () => {
    let state = initialBotThreadState(
      page([user(1)], { turns: [turn("t1", "failed", "2026-12-19T10:05:00.000Z")] }),
    );
    state = botThreadReducer(state, {
      type: "newer-loaded",
      page: page([], { turns: [turn("t1", "running", "2026-12-19T10:01:00.000Z")] }),
    });
    expect(state.turns.t1.status).toBe("failed");
  });

  it("derives whether the bot is working from its turns and the newest message", () => {
    expect(botWorkingState({ messages: [user(1)], turns: {} })).toBe("queued");
    expect(botWorkingState({ messages: [user(1)], turns: { t1: turn("t1", "running") } })).toBe(
      "running",
    );
    expect(
      botWorkingState({
        messages: [user(1), reply(2), user(3, "t2")],
        turns: { t1: turn("t1", "succeeded"), t2: turn("t2", "queued") },
      }),
    ).toBe("queued");
    expect(
      botWorkingState({ messages: [user(1)], turns: { t1: turn("t1", "failed") } }),
    ).toBeNull();
    expect(botWorkingState({ messages: [], turns: {} })).toBeNull();
  });

  it("does not show a running turn as working once its answer is here (it is updating its summary)", () => {
    expect(
      botWorkingState({ messages: [user(1), reply(2)], turns: { t1: turn("t1", "running") } }),
    ).toBeNull();
    expect(
      botWorkingState({ messages: [user(1), tool(2)], turns: { t1: turn("t1", "running") } }),
    ).toBe("running");
    // The answered turn is finishing while the member's next message waits.
    expect(
      botWorkingState({
        messages: [user(1), reply(2), user(3, "t2")],
        turns: { t1: turn("t1", "running"), t2: turn("t2", "queued") },
      }),
    ).toBe("queued");
  });

  it("folds consecutive tool steps of a turn and places a failed turn after its last message", () => {
    const rows = buildBotThreadRows({
      messages: [user(1), tool(2), tool(3), reply(4), user(5, "t2"), tool(6, "t2")],
      turns: {
        t1: turn("t1", "succeeded"),
        t2: turn("t2", "failed", undefined, "message_conflict"),
      },
      pending: [],
    });
    expect(rows.map((row) => [row.type, row.key])).toEqual([
      ["message", "message-1"],
      ["tools", "tools-2"],
      ["message", "message-4"],
      ["message", "message-5"],
      ["tools", "tools-6"],
      ["turn-outcome", "turn-t2"],
    ]);
    expect(rows[1].type === "tools" && rows[1].steps.map(({ sequence }) => sequence)).toEqual([
      2, 3,
    ]);
    expect(rows[1].type === "tools" && rows[1].active).toBe(false);
  });

  it("marks only the running turn's latest tool steps as active", () => {
    const running = buildBotThreadRows({
      messages: [user(1), tool(2), tool(3)],
      turns: { t1: turn("t1", "running") },
      pending: [],
    });
    expect(running[1].type === "tools" && running[1].active).toBe(true);
    const answered = buildBotThreadRows({
      messages: [user(1), tool(2), reply(3)],
      turns: { t1: turn("t1", "running") },
      pending: [],
    });
    expect(answered[1].type === "tools" && answered[1].active).toBe(false);
  });

  it("reports a failed turn once: by its notice when the runner posted one", () => {
    const superseded = buildBotThreadRows({
      messages: [user(1)],
      turns: { t1: turn("t1", "canceled", undefined, "superseded") },
      pending: [],
    });
    expect(superseded.map(({ type }) => type)).toEqual(["message"]);
    const revoked = buildBotThreadRows({
      messages: [user(1)],
      turns: { t1: turn("t1", "canceled", undefined, "authorization_revoked") },
      pending: [],
    });
    expect(revoked.map(({ type }) => type)).toEqual(["message", "turn-outcome"]);
    const explained = buildBotThreadRows({
      messages: [user(1), notice(2)],
      turns: { t1: turn("t1", "failed", undefined, "openrouter_key_missing") },
      pending: [],
    });
    expect(explained.map(({ type }) => type)).toEqual(["message", "message"]);
  });

  it("counts and trims a draft the way post_bot_message does", () => {
    expect(botMessageLength("👋🏽 hi")).toBe(5);
    expect(sendableBotMessage(" \n\t ")).toBeNull();
    expect(sendableBotMessage("\n  hello\n world \n")).toBe("hello\n world");
    expect(sendableBotMessage("\u00a0")).toBe("\u00a0");
    expect(sendableBotMessage("😀".repeat(16_000))).toHaveLength(32_000);
    expect(sendableBotMessage("😀".repeat(16_001))).toBeNull();
    expect(sendableBotMessage(`  ${"a".repeat(16_000)}  `)).toHaveLength(16_000);
  });
});

describe("action cards in the thread", () => {
  const approve = testCardMessage(testCard("approve"), 2);
  const archive = testCardMessage(testCard("archive"), 3);
  const now = Date.parse("2026-12-19T12:00:00.000Z");

  it("hides card_resolved notices and settles their cards", () => {
    const rows = buildBotThreadRows({
      messages: [user(1), approve, archive, testResolution(approve.id, "confirmed", 4)],
      turns: {},
      pending: [],
    });
    expect(rows.map((row) => row.type)).toEqual(["message", "card", "card"]);
    expect(rows[1]).toMatchObject({
      type: "card",
      resolution: { cardMessageId: approve.id, outcome: "confirmed" },
    });
    expect(rows[2]).toMatchObject({ type: "card", resolution: null });
  });

  it("lets a recorded resolution win over this tab's state and expiry", () => {
    const card = approve.card as ReturnType<typeof testCard>;
    const resolution = {
      cardMessageId: approve.id,
      outcome: "failed" as const,
      resultCode: "stale",
      sentText: null,
      sessionPath: null,
      sessionNumber: null,
    };
    expect(
      botCardStatus({
        card,
        closed: true,
        local: { phase: "confirming" },
        now: Date.parse("2027-01-01T00:00:00.000Z"),
        resolution,
      }),
    ).toEqual({ state: "failed", resultCode: "stale", sentText: null, saving: null });
    expect(
      botCardStatus({ card, closed: false, local: { phase: "dismissing" }, now, resolution: null }),
    ).toEqual({ state: "dismissing" });
    expect(
      botCardStatus({
        card,
        closed: false,
        local: { phase: "record_failed", outcome: "confirmed", resultCode: null },
        now,
        resolution: null,
      }),
    ).toEqual({ state: "confirmed", resultCode: null, sentText: null, saving: "record_failed" });
    // The edited text that went out shows while it is recorded, and once it is.
    expect(
      botCardStatus({
        card,
        closed: false,
        local: {
          phase: "record_failed",
          outcome: "confirmed",
          resultCode: null,
          sentText: "Mine.",
        },
        now,
        resolution: null,
      }),
    ).toMatchObject({ state: "confirmed", sentText: "Mine.", saving: "record_failed" });
    expect(
      botCardStatus({
        card,
        closed: false,
        local: undefined,
        now,
        resolution: { ...resolution, outcome: "confirmed", resultCode: null, sentText: "Mine." },
      }),
    ).toEqual({ state: "confirmed", resultCode: null, sentText: "Mine.", saving: null });
    expect(
      botCardStatus({
        card,
        closed: false,
        local: undefined,
        now: Date.parse(card.expiresAt),
        resolution: null,
      }),
    ).toEqual({ state: "expired" });
    expect(botCardStatus({ card, closed: true, local: undefined, now, resolution: null })).toEqual({
      state: "closed",
    });
    expect(botCardStatus({ card, closed: false, local: undefined, now, resolution: null })).toEqual(
      {
        state: "pending",
      },
    );
  });

  it("tracks this tab's card state and drops it once the resolution is stored", () => {
    let state = initialBotThreadState(page([user(1), approve]));
    state = botThreadReducer(state, {
      type: "card-local",
      messageId: approve.id,
      local: { phase: "confirming" },
    });
    expect(state.cards[approve.id]).toEqual({ phase: "confirming" });
    const notice = testResolution(approve.id, "confirmed", 3);
    state = botThreadReducer(state, {
      type: "card-recorded",
      messageId: approve.id,
      message: notice,
    });
    expect(state.cards).toEqual({});
    expect(state.messages.map(({ sequence }) => sequence)).toEqual([1, 2, 3]);
    state = botThreadReducer(state, { type: "card-local", messageId: approve.id, local: null });
    expect(state.cards).toEqual({});
  });

  it("keeps the session a new-session card started after its resolution is stored", () => {
    const card = testCardMessage(testNewSessionCard(), 4);
    let state = initialBotThreadState(page([user(1), card]));
    expect(state.createdSessions).toEqual({});
    state = botThreadReducer(state, {
      type: "card-local",
      messageId: card.id,
      local: {
        phase: "recording",
        outcome: "confirmed",
        resultCode: null,
        sessionPath: "/w/acme/sessions/41",
      },
    });
    state = botThreadReducer(state, {
      type: "card-recorded",
      messageId: card.id,
      message: testResolution(card.id, "confirmed", 5),
    });
    expect(state.cards).toEqual({});
    expect(state.createdSessions).toEqual({ [card.id]: "/w/acme/sessions/41" });
  });

  it("seeds the started session path from the resolution after a reload", () => {
    const card = testCardMessage(testNewSessionCard(), 4);
    const notice = testResolution(card.id, "confirmed", 5);
    notice.resolution.sessionPath = "/w/acme/sessions/41";
    notice.resolution.sessionNumber = 41;
    const state = initialBotThreadState(page([user(1), card, notice]));
    expect(state.createdSessions).toEqual({ [card.id]: "/w/acme/sessions/41" });
  });

  it("keeps where the thread stood when a card's action finished, after its resolution is stored", () => {
    const card = testCardMessage(testCard("retry"), 4);
    let state = initialBotThreadState(page([user(1), card]));
    state = botThreadReducer(state, {
      type: "card-local",
      messageId: card.id,
      local: { phase: "recording", outcome: "confirmed", resultCode: null, afterSequence: 4 },
    });
    state = botThreadReducer(state, {
      type: "card-recorded",
      messageId: card.id,
      message: testResolution(card.id, "confirmed", 9),
    });
    expect(state.cards).toEqual({});
    expect(buildBotThreadRows(state).find((row) => row.type === "card")).toMatchObject({
      resolvedSequence: 9,
      actedAfter: 4,
    });
  });
});

describe("Try again", () => {
  const failed = (
    id: string,
    errorCode: string,
    queuedAt: string,
    retryOfTurnId: string | null = null,
  ): BotTurnView => ({
    id,
    status: "failed",
    errorCode,
    errorDetail: "Detail.",
    queuedAt,
    retryOfTurnId,
    updatedAt: queuedAt,
  });
  const failureNotice = (sequence: number, turnId: string) =>
    ({
      ...meta(sequence, turnId),
      view: "notice",
      notice: { kind: "bot_turn_failed", errorCode: "provider_unavailable", secretName: null },
      text: "The model provider did not answer.",
    }) as BotThreadMessage;
  const opened = (turns: BotTurnView[], messages = [user(1, "t1"), failureNotice(2, "t1")]) =>
    initialBotThreadState(page(messages, { turns }));
  const t1 = failed("t1", "provider_unavailable", "2026-12-19T10:00:00.000Z");

  it("is offered on the newest failed turn that answered the member's newest message", () => {
    expect(botRetryableTurnId(opened([t1]))).toBe("t1");
  });

  it("is offered for every retryable code and never for key, credit or unknown failures", () => {
    for (const code of ["turn_timeout", "internal_error", "lease_expired", "message_conflict"])
      expect(botRetryableTurnId(opened([{ ...t1, errorCode: code }]))).toBe("t1");
    for (const code of [
      "openrouter_key_missing",
      "openrouter_key_unreadable",
      "openrouter_key_rejected",
      "openrouter_payment_required",
      "brand_new_code",
    ])
      expect(botRetryableTurnId(opened([{ ...t1, errorCode: code }]))).toBeNull();
  });

  it("is not offered on a canceled or succeeded turn", () => {
    expect(botRetryableTurnId(opened([{ ...t1, status: "canceled" }]))).toBeNull();
    expect(
      botRetryableTurnId(opened([{ ...t1, status: "succeeded", errorCode: null }])),
    ).toBeNull();
  });

  it("goes once the member sends something else, or while a message is being sent", () => {
    const moved = opened(
      [t1, turn("t2", "succeeded", "2026-12-19T10:05:00.000Z")],
      [user(1, "t1"), failureNotice(2, "t1"), user(3, "t2"), reply(4, "t2")],
    );
    expect(botRetryableTurnId(moved)).toBeNull();
    const sending = botThreadReducer(opened([t1]), {
      type: "send-started",
      requestId: "r9",
      text: "Next question",
    });
    expect(botRetryableTurnId(sending)).toBeNull();
    // A send that failed was never posted: the member has not moved on.
    const unsent = botThreadReducer(sending, {
      type: "send-failed",
      requestId: "r9",
      error: "network",
    });
    expect(botRetryableTurnId(unsent)).toBe("t1");
  });

  it("is not offered on an older failed turn, nor while a turn is queued or running", () => {
    const older = failed("t0", "provider_unavailable", "2026-12-19T09:00:00.000Z");
    expect(botRetryableTurnId(opened([older, t1]))).toBe("t1");
    const t2 = failed("t2", "openrouter_key_missing", "2026-12-19T10:05:00.000Z");
    expect(botRetryableTurnId(opened([t1, t2]))).toBeNull();
    expect(
      botRetryableTurnId(opened([t1, turn("t9", "queued", "2026-12-19T10:06:00.000Z")])),
    ).toBeNull();
  });

  it("goes once retried, and comes to a failed retry, which answers the same message", () => {
    let state = botThreadReducer(opened([t1]), {
      type: "retry-started",
      turnId: "t1",
      requestId: "q1",
    });
    expect(state.retries).toEqual({ t1: { phase: "pending", requestId: "q1" } });
    const queued: BotTurnView = {
      ...turn("r1", "queued", "2026-12-19T10:01:00.000Z"),
      retryOfTurnId: "t1",
    };
    state = botThreadReducer(state, { type: "retry-succeeded", turnId: "t1", turn: queued });
    expect(state.retries).toEqual({});
    expect(botWorkingState(state)).toBe("queued");
    expect(botRetryableTurnId(state)).toBeNull();

    // The retry fails as well: Try again moves to it.
    state = botThreadReducer(state, {
      type: "newer-loaded",
      page: page([failureNotice(3, "r1")], {
        turns: [
          {
            ...failed("r1", "turn_timeout", "2026-12-19T10:01:00.000Z", "t1"),
            updatedAt: "2026-12-19T10:02:00.000Z",
          },
        ],
      }),
    });
    expect(botRetryableTurnId(state)).toBe("r1");
  });

  it("keeps the request id of a failed attempt and marks an archived bot", () => {
    let state = botThreadReducer(opened([t1]), {
      type: "retry-failed",
      turnId: "t1",
      requestId: "q1",
      error: "network",
    });
    expect(state.retries.t1).toEqual({ phase: "failed", requestId: "q1", error: "network" });
    expect(botRetryableTurnId(state)).toBe("t1");
    state = botThreadReducer(state, {
      type: "retry-failed",
      turnId: "t1",
      requestId: "q1",
      error: "archived",
    });
    expect(state.bot.status).toBe("archived");
    expect(botRetryableTurnId(state)).toBeNull();
  });

  it("forgets a Try again that did not go through once the member sends something", () => {
    let state = botThreadReducer(opened([t1]), {
      type: "retry-failed",
      turnId: "t1",
      requestId: "q1",
      error: "newer_message",
    });
    state = botThreadReducer(state, { type: "retry-started", turnId: "t0", requestId: "q0" });
    state = botThreadReducer(state, { type: "send-started", requestId: "r9", text: "Next" });
    expect(state.retries).toEqual({ t0: { phase: "pending", requestId: "q0" } });
  });

  it("is not offered once the thread is unavailable", () => {
    expect(botRetryableTurnId(botThreadReducer(opened([t1]), { type: "unavailable" }))).toBeNull();
  });

  it("reports a retry that ended with no message of its own after the turn it retried", () => {
    // Lease recovery fails a turn without a notice, and a retry has no member message linked.
    const t2 = failed("t2", "lease_expired", "2026-12-19T10:01:00.000Z", "t1");
    const t3 = failed("t3", "lease_expired", "2026-12-19T10:02:00.000Z", "t2");
    const state = opened(
      [t3, t2, t1],
      [user(1, "t1"), failureNotice(2, "t1"), user(3, "t9"), reply(4, "t9")],
    );
    expect(buildBotThreadRows(state).map((row) => row.key)).toEqual([
      "message-1",
      "message-2",
      "turn-t2",
      "turn-t3",
      "message-3",
      "message-4",
    ]);
    // The newest failure is the one that offers Try again, and now it has a row to offer it on.
    const lone = opened([t2, t1]);
    expect(botRetryableTurnId(lone)).toBe("t2");
    expect(buildBotThreadRows(lone).at(-1)).toMatchObject({ type: "turn-outcome", key: "turn-t2" });
  });

  it("reports no outcome for a message-less turn whose retried turn is not loaded", () => {
    const orphan = failed("t2", "lease_expired", "2026-12-19T10:01:00.000Z", "t0");
    const queued = { ...orphan, id: "t3", status: "queued" as const, retryOfTurnId: "t1" };
    expect(buildBotThreadRows(opened([orphan, queued, t1])).map((row) => row.key)).toEqual([
      "message-1",
      "message-2",
    ]);
  });
});

describe("briefs in the thread", () => {
  const briefTurn = (
    id: string,
    status: BotTurnView["status"],
    queuedAt: string,
    errorCode: string | null = null,
  ): BotTurnView => ({
    ...turn(id, status, queuedAt, errorCode),
    briefOfMessageId: `notice-${id}`,
  });
  const sessionEvent = (sequence: number) =>
    ({
      ...meta(sequence, null),
      view: "session_event",
      event: {
        event: "review_ready",
        sentence: "Session #7 is ready for your review.",
        session: { id: "s7", number: 7, title: "Seven", path: "/w/acme/sessions/7" },
        stageName: null,
        reason: null,
      },
    }) as BotThreadMessage;
  const failedMember = {
    ...turn("t1", "failed", "2026-12-19T10:00:00.000Z", "provider_unavailable"),
  };
  const memberNotice = (sequence: number) =>
    ({
      ...meta(sequence, "t1"),
      view: "notice",
      notice: { kind: "bot_turn_failed", errorCode: "provider_unavailable", secretName: null },
      text: "The model provider did not answer.",
    }) as BotThreadMessage;

  it("never shows a failed or canceled brief turn's outcome, even after its tool steps", () => {
    const state = initialBotThreadState(
      page([sessionEvent(1), tool(2, "b1")], {
        turns: [
          briefTurn("b1", "failed", "2026-12-19T10:01:00.000Z", "provider_unavailable"),
          briefTurn("b2", "canceled", "2026-12-19T10:02:00.000Z", "briefs_off"),
        ],
      }),
    );
    expect(buildBotThreadRows(state).map(({ type }) => type)).toEqual(["message", "tools"]);
  });

  it("keeps Try again on the member's failed turn when a brief failed after it", () => {
    const state = initialBotThreadState(
      page([user(1, "t1"), memberNotice(2), sessionEvent(3)], {
        turns: [
          failedMember,
          briefTurn("b1", "failed", "2026-12-19T10:05:00.000Z", "provider_unavailable"),
        ],
      }),
    );
    expect(botRetryableTurnId(state)).toBe("t1");
  });

  it("offers Try again while briefs wait, not while one runs, as retry_bot_turn decides", () => {
    const base = [user(1, "t1"), memberNotice(2), sessionEvent(3)];
    const queued = initialBotThreadState(
      page(base, {
        turns: [failedMember, briefTurn("b1", "queued", "2026-12-19T10:05:00.000Z")],
      }),
    );
    expect(botRetryableTurnId(queued)).toBe("t1");
    const running = initialBotThreadState(
      page(base, {
        turns: [failedMember, briefTurn("b1", "running", "2026-12-19T10:05:00.000Z")],
      }),
    );
    expect(botRetryableTurnId(running)).toBeNull();
  });

  it("says the bot is writing a brief only when no member turn waits", () => {
    const briefing = initialBotThreadState(
      page([sessionEvent(1)], {
        turns: [briefTurn("b1", "running", "2026-12-19T10:05:00.000Z")],
      }),
    );
    expect(botWorkingState(briefing)).toBe("briefing");
    const answering = initialBotThreadState(
      page([sessionEvent(1), user(2, "t2")], {
        turns: [
          briefTurn("b1", "running", "2026-12-19T10:05:00.000Z"),
          turn("t2", "queued", "2026-12-19T10:06:00.000Z"),
        ],
      }),
    );
    expect(botWorkingState(answering)).toBe("queued");
    const idle = initialBotThreadState(
      page([sessionEvent(1)], {
        turns: [briefTurn("b1", "succeeded", "2026-12-19T10:05:00.000Z")],
      }),
    );
    expect(botWorkingState(idle)).toBeNull();
  });
});

describe("Stop", () => {
  const stoppedTurn = (id: string, queuedAt: string, extra: Partial<BotTurnView> = {}) => ({
    ...turn(id, "canceled", "2026-12-19T10:05:00.000Z", "stopped_by_member"),
    errorDetail: "You stopped this reply.",
    queuedAt,
    ...extra,
  });
  const at = (second: number) => `2026-12-19T10:00:${String(second).padStart(2, "0")}.000Z`;

  it("orders turns queued in the same millisecond as the database does", () => {
    // Ids sort against the time order, so only the microseconds can decide.
    const briefs = (earlier: string, later: string) =>
      initialBotThreadState(
        page([user(1, "t1"), reply(2, "t1")], {
          turns: [
            turn("t1", "succeeded", at(1)),
            { ...turn("b2", "queued", earlier), briefOfMessageId: "n1" },
            { ...turn("b1", "queued", later), briefOfMessageId: "n2" },
          ],
        }),
      );
    expect(
      botStoppableTurnId(
        briefs("2026-12-19T10:00:05.1231+00:00", "2026-12-19T10:00:05.1239+00:00"),
      ),
    ).toBe("b1");
    // Trailing zeros are not printed: .123 is .123000, before .123004.
    expect(
      botStoppableTurnId(
        briefs("2026-12-19T10:00:05.123+00:00", "2026-12-19T10:00:05.123004+00:00"),
      ),
    ).toBe("b1");
    // The same instant falls back to the id, as `(queued_at, id)` does.
    expect(
      botStoppableTurnId(
        briefs("2026-12-19T10:00:05.1231+00:00", "2026-12-19T10:00:05.1231+00:00"),
      ),
    ).toBe("b2");
  });

  it("applies to the newest queued or running turn, brief and retry turns included", () => {
    const state = initialBotThreadState(
      page([user(1, "t1"), tool(2, "t1"), user(3, "t2")], {
        turns: [
          { ...turn("t1", "running", at(1)) },
          { ...turn("t2", "queued", at(3)) },
          { ...turn("b1", "queued", at(0)), briefOfMessageId: "n1" },
        ],
      }),
    );
    expect(botStoppableTurnId(state)).toBe("t2");
    const onlyBrief = initialBotThreadState(
      page([user(1, "t1"), reply(2, "t1")], {
        turns: [
          turn("t1", "succeeded", at(1)),
          { ...turn("b1", "running", at(4)), briefOfMessageId: "n1" },
        ],
      }),
    );
    expect(botStoppableTurnId(onlyBrief)).toBe("b1");
    const retry = initialBotThreadState(
      page([user(1, "t1"), notice(2, "t1")], {
        turns: [
          turn("t1", "failed", at(1), "provider_unavailable"),
          { ...turn("r1", "queued", at(3)), retryOfTurnId: "t1" },
        ],
      }),
    );
    expect(botStoppableTurnId(retry)).toBe("r1");
  });

  it("counts the newest message's turn before any read returned it, as working does", () => {
    const state = initialBotThreadState(page([user(1, "t9")]));
    expect(botWorkingState(state)).toBe("queued");
    expect(botStoppableTurnId(state)).toBe("t9");
  });

  it("offers nothing once the reply is done, finishing up, unavailable, or while a stop is in flight", () => {
    const done = initialBotThreadState(
      page([user(1, "t1"), reply(2, "t1")], { turns: [turn("t1", "succeeded", at(1))] }),
    );
    expect(botStoppableTurnId(done)).toBeNull();
    // Answered and only updating its thread summary: not working, not stoppable.
    const finishing = initialBotThreadState(
      page([user(1, "t1"), reply(2, "t1")], { turns: [turn("t1", "running", at(1))] }),
    );
    expect(botWorkingState(finishing)).toBeNull();
    expect(botStoppableTurnId(finishing)).toBeNull();

    const running = initialBotThreadState(
      page([user(1, "t1")], { turns: [turn("t1", "running", at(1))] }),
    );
    expect(botStoppableTurnId({ ...running, unavailable: true })).toBeNull();
    const pending = botThreadReducer(running, { type: "stop-started", turnId: "t1" });
    expect(botStopPending(pending)).toBe(true);
    expect(botStoppableTurnId(pending)).toBeNull();
    // The working row keeps its turn while the stop is in flight.
    expect(botActiveTurnId(pending)).toBe("t1");
    // Still working until the route or Realtime says the turn ended.
    expect(botWorkingState(pending)).toBe("running");
  });

  it("stops showing the bot as working as soon as the stop is acknowledged", () => {
    const running = initialBotThreadState(
      page([user(1, "t1"), tool(2, "t1"), user(3, "t2")], {
        turns: [turn("t1", "running", at(1)), turn("t2", "queued", at(3))],
      }),
    );
    expect(botWorkingState(running)).toBe("running");
    const pending = botThreadReducer(running, { type: "stop-started", turnId: "t2" });
    const acknowledged = botThreadReducer(pending, {
      type: "stop-succeeded",
      turnId: "t2",
      turns: [stoppedTurn("t1", at(1)), stoppedTurn("t2", at(3))],
    });
    expect(acknowledged.stops).toEqual({});
    expect(botStopPending(acknowledged)).toBe(false);
    expect(botWorkingState(acknowledged)).toBeNull();
    expect(botStoppableTurnId(acknowledged)).toBeNull();
  });

  it("also when the canceled turn arrives over Realtime first", () => {
    const running = initialBotThreadState(
      page([user(1, "t1")], { turns: [turn("t1", "running", at(1))] }),
    );
    const pending = botThreadReducer(running, { type: "stop-started", turnId: "t1" });
    const read = botThreadReducer(pending, {
      type: "newer-loaded",
      page: page([], { turns: [stoppedTurn("t1", at(1))] }),
    });
    expect(botWorkingState(read)).toBeNull();
    // A late acknowledgement with an older copy never brings the turn back.
    const late = botThreadReducer(read, {
      type: "stop-succeeded",
      turnId: "t1",
      turns: [{ ...turn("t1", "running", at(1)) }],
    });
    expect(late.turns.t1!.status).toBe("canceled");
  });

  it("keeps a failed stop so the view can explain it, and drops it on success", () => {
    const running = initialBotThreadState(
      page([user(1, "t1")], { turns: [turn("t1", "running", at(1))] }),
    );
    const failed = botThreadReducer(
      botThreadReducer(running, { type: "stop-started", turnId: "t1" }),
      { type: "stop-failed", turnId: "t1", error: "network" },
    );
    expect(failed.stops.t1).toEqual({ phase: "failed", error: "network" });
    expect(botStoppableTurnId(failed)).toBe("t1");
    expect(botWorkingState(failed)).toBe("running");
  });

  it("classifies a stopped turn as stopped, not as a failure, with no Try again", () => {
    expect(botTurnOutcomeKind(stoppedTurn("t1", at(1)))).toBe("stopped");
    expect(botTurnOutcomeKind(turn("t1", "failed", at(1), "provider_unavailable"))).toBe("failed");
    expect(botTurnOutcomeKind(turn("t1", "canceled", at(1), "bot_archived"))).toBe("canceled");

    const state = initialBotThreadState(
      page([user(1, "t1"), tool(2, "t1")], { turns: [stoppedTurn("t1", at(1))] }),
    );
    const rows = buildBotThreadRows(state);
    expect(rows.at(-1)).toMatchObject({ type: "turn-outcome", key: "turn-t1", outcome: "stopped" });
    expect(botRetryableTurnId(state)).toBeNull();
    expect(botWorkingState(state)).toBeNull();
  });

  it("marks a stopped retry after the turn it retried, and a stopped brief not at all", () => {
    const state = initialBotThreadState(
      page([user(1, "t1"), notice(2, "t1")], {
        turns: [
          turn("t1", "failed", at(1), "provider_unavailable"),
          stoppedTurn("r1", at(3), { retryOfTurnId: "t1" }),
          stoppedTurn("b1", at(4), { briefOfMessageId: "n1" }),
        ],
      }),
    );
    const outcomes = buildBotThreadRows(state).filter((row) => row.type === "turn-outcome");
    expect(outcomes).toEqual([expect.objectContaining({ key: "turn-r1", outcome: "stopped" })]);
    // The failure was retried (and the retry stopped): it is not offered again.
    expect(botRetryableTurnId(state)).toBeNull();
  });

  it("lets the next message start a normal turn after a stop", () => {
    const stopped = initialBotThreadState(
      page([user(1, "t1")], { turns: [stoppedTurn("t1", at(1))] }),
    );
    const sent = botThreadReducer(stopped, { type: "send-succeeded", message: user(2, "t2") });
    expect(botWorkingState(sent)).toBe("queued");
    expect(botStoppableTurnId(sent)).toBe("t2");
  });
});

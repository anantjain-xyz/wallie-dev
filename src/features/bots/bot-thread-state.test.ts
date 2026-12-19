import { describe, expect, it } from "vitest";

import type { SanitizedMarkdownHtml } from "@/components/shared/markdown-content";

import type { BotThreadMessage, BotThreadPage, BotTurnView } from "./bot-thread-contracts";
import {
  botMessageLength,
  botThreadReducer,
  botThreadSyncedThrough,
  botWorkingState,
  buildBotThreadRows,
  initialBotThreadState,
  sendableBotMessage,
} from "./bot-thread-state";

const bot = { id: "bot", name: "Wallie", status: "active" } as const;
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
): BotTurnView => ({ id, status, errorCode, errorDetail: null, updatedAt });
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

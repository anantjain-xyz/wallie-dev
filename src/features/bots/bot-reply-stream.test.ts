import { describe, expect, it } from "vitest";

import type { BotReplyDelta } from "@/lib/bots/reply-stream";

import { botReplyStreamDelta, botReplyStreamReset } from "./bot-reply-stream";
import type { BotThreadMessage, BotThreadPage, BotTurnView } from "./bot-thread-contracts";
import {
  botReplyStreamTurnId,
  botReplyStreamView,
  botThreadReducer,
  initialBotThreadState,
  type BotThreadAction,
  type BotThreadState,
} from "./bot-thread-state";

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const A2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

const bot = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "Wallie",
  status: "active",
  isDefault: true,
  job: "",
  look: "classic",
  color: "indigo",
} as const;

function turn(id: string, status: BotTurnView["status"], minute = 0): BotTurnView {
  const at = `2026-12-19T10:${String(minute).padStart(2, "0")}:00.000Z`;
  return {
    id,
    status,
    errorCode: status === "canceled" ? "stopped_by_owner" : null,
    errorDetail: null,
    queuedAt: at,
    retryOfTurnId: null,
    updatedAt: at,
  };
}

function message(sequence: number, turnId: string, view: "user" | "bot"): BotThreadMessage {
  const base = {
    id: `m${sequence}`,
    sequence,
    requestId: `r${sequence}`,
    turnId,
    createdAt: "2026-12-19T10:00:00.000Z",
  };
  return view === "user"
    ? { ...base, view: "user", text: "Why?" }
    : {
        ...base,
        view: "bot",
        html: "<p>Because.</p>" as Extract<BotThreadMessage, { view: "bot" }>["html"],
      };
}

const page = (messages: BotThreadMessage[], turns: BotTurnView[]): BotThreadPage => ({
  bot,
  messages,
  turns,
  hasOlder: false,
  hasMoreNewer: false,
});

const delta = (
  text: string,
  offset: number,
  { attemptId = A1, step = 0, turnId = T1 } = {},
): BotReplyDelta => ({ turnId, attemptId, step, offset, text });

const running = () => initialBotThreadState(page([message(1, T1, "user")], [turn(T1, "running")]));

function apply(state: BotThreadState, ...actions: BotThreadAction[]) {
  return actions.reduce(botThreadReducer, state);
}

const shown = (state: BotThreadState) => botReplyStreamView(state)?.text ?? null;

describe("botReplyStreamDelta", () => {
  it("appends a delta that starts where the held text ends", () => {
    const first = botReplyStreamDelta(null, delta("Hel", 0));
    const second = botReplyStreamDelta(first, delta("lo", 3));
    expect(second?.current).toEqual({ attemptId: A1, step: 0, text: "Hello" });
  });

  it("counts offsets in UTF-16 code units, as the server does", () => {
    const first = botReplyStreamDelta(null, delta("🙂", 0));
    expect(botReplyStreamDelta(first, delta("!", 2))?.current?.text).toBe("🙂!");
  });

  it("drops a step after a gap and ignores its later deltas", () => {
    const first = botReplyStreamDelta(null, delta("Hello", 0));
    const gap = botReplyStreamDelta(first, delta(" world", 9));
    expect(gap?.current).toBeNull();
    expect(botReplyStreamDelta(gap, delta("!", 5))).toBe(gap);
    expect(botReplyStreamDelta(gap, delta("Again", 0))).toBe(gap);
  });

  it("never shows a step whose first delta was missed", () => {
    const missed = botReplyStreamDelta(null, delta("lo", 3));
    expect(missed?.current).toBeNull();
    expect(botReplyStreamDelta(missed, delta("!", 5))).toBe(missed);
  });

  it("starts over on a newer step or attempt and ignores the old one's late deltas", () => {
    const first = botReplyStreamDelta(null, delta("Let me check", 0));
    const nextStep = botReplyStreamDelta(first, delta("It", 0, { step: 2 }));
    expect(nextStep?.current).toEqual({ attemptId: A1, step: 2, text: "It" });
    expect(botReplyStreamDelta(nextStep, delta(" first", 12))).toBe(nextStep);
    const retry = botReplyStreamDelta(nextStep, delta("So", 0, { attemptId: A2, step: 0 }));
    expect(retry?.current).toEqual({ attemptId: A2, step: 0, text: "So" });
    expect(botReplyStreamDelta(retry, delta(" failed", 2, { step: 2 }))).toBe(retry);
  });

  it("follows a new turn from scratch", () => {
    const first = botReplyStreamDelta(null, delta("Old", 0));
    const next = botReplyStreamDelta(first, delta("New", 0, { turnId: T2 }));
    expect(next).toEqual({
      turnId: T2,
      current: { attemptId: A1, step: 0, text: "New" },
      closed: [],
    });
  });
});

describe("botReplyStreamReset", () => {
  it("drops the step's text and ignores its later deltas", () => {
    const first = botReplyStreamDelta(null, delta("Let me check", 0));
    const reset = botReplyStreamReset(first, { turnId: T1, attemptId: A1, step: 0 });
    expect(reset?.current).toBeNull();
    expect(botReplyStreamDelta(reset, delta(" the runs", 12))).toBe(reset);
    // The next step of the same attempt still streams.
    expect(botReplyStreamDelta(reset, delta("It", 0, { step: 2 }))?.current?.text).toBe("It");
  });

  it("leaves another step's or another turn's text alone", () => {
    const first = botReplyStreamDelta(null, delta("Answer", 0, { step: 2 }));
    expect(botReplyStreamReset(first, { turnId: T1, attemptId: A1, step: 0 })?.current?.text).toBe(
      "Answer",
    );
    expect(botReplyStreamReset(first, { turnId: T2, attemptId: A1, step: 2 })).toBe(first);
  });
});

describe("the thread's reply stream", () => {
  it("shows the running turn's text as it grows", () => {
    const state = apply(
      running(),
      { type: "reply-delta", delta: delta("It timed", 0) },
      { type: "reply-delta", delta: delta(" out.", 8) },
    );
    expect(botReplyStreamView(state)).toEqual({ turnId: T1, text: "It timed out." });
  });

  it("ignores events of a turn other than the one running", () => {
    const before = running();
    const state = apply(before, { type: "reply-delta", delta: delta("Hi", 0, { turnId: T2 }) });
    expect(state).toBe(before);
    expect(shown(state)).toBeNull();
  });

  it("follows the turn that runs next before a read shows it running", () => {
    const queued = initialBotThreadState(page([message(1, T1, "user")], [turn(T1, "queued")]));
    expect(botReplyStreamTurnId(queued)).toBe(T1);
    // The member's newest message points at a turn no read has returned yet.
    const unread = initialBotThreadState(page([message(1, T1, "user")], []));
    expect(botReplyStreamTurnId(unread)).toBe(T1);
    expect(shown(apply(unread, { type: "reply-delta", delta: delta("Hi", 0) }))).toBe("Hi");
  });

  it("prefers the running turn to one queued behind it", () => {
    const state = initialBotThreadState(
      page(
        [message(1, T1, "user"), message(2, T2, "user")],
        [turn(T1, "running", 0), turn(T2, "queued", 1)],
      ),
    );
    expect(botReplyStreamTurnId(state)).toBe(T1);
  });

  it("drops the text on a reset", () => {
    const state = apply(
      running(),
      { type: "reply-delta", delta: delta("Let me check", 0) },
      { type: "reply-reset", reset: { turnId: T1, attemptId: A1, step: 0 } },
    );
    expect(shown(state)).toBeNull();
  });

  it("drops the text once the stored answer arrives, and ignores a delta after it", () => {
    const streaming = apply(running(), { type: "reply-delta", delta: delta("Because", 0) });
    const answered = apply(streaming, {
      type: "newer-loaded",
      page: page([message(2, T1, "bot")], [turn(T1, "running")]),
    });
    expect(shown(answered)).toBeNull();
    const late = apply(answered, { type: "reply-delta", delta: delta(".", 7) });
    expect(late).toBe(answered);
  });

  it("drops the text when the turn ends without a reset (failed, lease lost, stopped)", () => {
    const streaming = apply(running(), { type: "reply-delta", delta: delta("Because", 0) });
    for (const status of ["failed", "canceled", "succeeded"] as const) {
      const ended = apply(streaming, {
        type: "newer-loaded",
        page: page([], [{ ...turn(T1, status), updatedAt: "2026-12-19T10:05:00.000Z" }]),
      });
      expect(shown(ended)).toBeNull();
      expect(apply(ended, { type: "reply-delta", delta: delta(" it", 7) })).toBe(ended);
    }
  });

  it("hides the text at once when Stop is pressed", () => {
    const streaming = apply(running(), { type: "reply-delta", delta: delta("Because", 0) });
    expect(shown(apply(streaming, { type: "stop-started", turnId: T1 }))).toBeNull();
  });

  it("shows nothing once the thread is unavailable", () => {
    const streaming = apply(running(), { type: "reply-delta", delta: delta("Because", 0) });
    const gone = apply(streaming, { type: "unavailable" });
    expect(shown(gone)).toBeNull();
    expect(apply(gone, { type: "reply-delta", delta: delta(" it", 7) })).toBe(gone);
  });
});

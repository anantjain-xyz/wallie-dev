import { beforeEach, describe, expect, it, vi } from "vitest";

import { subscribeBotReplyStream } from "./bot-reply-stream-subscription";

type Handler = (message: { payload: unknown }) => void;

const realtime = vi.hoisted(() => ({
  channels: [] as { topic: string; options: unknown; handlers: Map<string, Handler> }[],
  onStatus: null as ((status: string, error?: unknown) => void) | null,
  unsubscribe: vi.fn(),
  isCurrent: null as (() => boolean) | null,
}));

vi.mock("@/lib/supabase/deferred-browser", () => ({
  subscribeDeferredAuthenticatedChannel: vi.fn(
    (
      _getClient: unknown,
      createChannel: (client: unknown) => unknown,
      onStatus: (status: string, error?: unknown) => void,
      isCurrent: () => boolean,
    ) => {
      const client = {
        channel(topic: string, options: unknown) {
          const handlers = new Map<string, Handler>();
          realtime.channels.push({ topic, options, handlers });
          const channel = {
            on(type: string, filter: { event: string }, handler: Handler) {
              expect(type).toBe("broadcast");
              handlers.set(filter.event, handler);
              return channel;
            },
          };
          return channel;
        },
      };
      createChannel(client);
      realtime.onStatus = onStatus;
      realtime.isCurrent = isCurrent;
      return realtime.unsubscribe;
    },
  ),
}));

const BOT = "33333333-3333-4333-8333-33333333333A";
const delta = {
  turnId: "11111111-1111-4111-8111-111111111111",
  attemptId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
  step: 0,
  offset: 0,
  text: "Hi",
};

function subscribe() {
  const onDelta = vi.fn();
  const onReset = vi.fn();
  const stop = subscribeBotReplyStream({
    botId: BOT,
    getClient: vi.fn(),
    onDelta,
    onReset,
  });
  const handlers = realtime.channels.at(-1)!.handlers;
  return {
    onDelta,
    onReset,
    stop,
    send: (event: string, payload: unknown) => handlers.get(event)!({ payload }),
  };
}

beforeEach(() => {
  realtime.channels.length = 0;
  realtime.unsubscribe.mockClear();
});

describe("subscribeBotReplyStream", () => {
  it("joins the bot's private topic, lowercased", () => {
    subscribe();
    expect(realtime.channels).toEqual([
      expect.objectContaining({
        topic: `bot:${BOT.toLowerCase()}`,
        options: { config: { private: true } },
      }),
    ]);
  });

  it("passes on valid deltas and resets, and drops anything else", () => {
    const { onDelta, onReset, send } = subscribe();
    send("reply_delta", delta);
    send("reply_delta", { ...delta, offset: -1 });
    send("reply_delta", { ...delta, text: "" });
    send("reply_delta", { ...delta, extra: true });
    send("reply_delta", "Hi");
    send("reply_reset", { turnId: delta.turnId, attemptId: delta.attemptId, step: 0 });
    send("reply_reset", { turnId: "not-a-uuid", attemptId: delta.attemptId, step: 0 });
    expect(onDelta.mock.calls).toEqual([[delta]]);
    expect(onReset.mock.calls).toEqual([
      [{ turnId: delta.turnId, attemptId: delta.attemptId, step: 0 }],
    ]);
  });

  it("stays silent when the channel fails, and stops delivering once unsubscribed", () => {
    const { onDelta, send, stop } = subscribe();
    expect(() => realtime.onStatus?.("CHANNEL_ERROR", new Error("denied"))).not.toThrow();
    expect(() => realtime.onStatus?.("TIMED_OUT")).not.toThrow();
    stop();
    expect(realtime.unsubscribe).toHaveBeenCalledTimes(1);
    expect(realtime.isCurrent?.()).toBe(false);
    send("reply_delta", delta);
    expect(onDelta).not.toHaveBeenCalled();
  });

  it("subscribes to nothing for an id that is not a bot's", () => {
    const stop = subscribeBotReplyStream({
      botId: "bot",
      getClient: vi.fn(),
      onDelta: vi.fn(),
      onReset: vi.fn(),
    });
    expect(realtime.channels).toHaveLength(0);
    expect(() => stop()).not.toThrow();
  });
});

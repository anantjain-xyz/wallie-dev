import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BOT_REPLY_STREAM_EVENTS,
  botReplyDeltaSchema,
  botReplyResetSchema,
  botReplyStreamTopic,
} from "./reply-stream";
import {
  createBotReplyPublisher,
  realtimeBotReplyTransport,
  type BotReplyStreamTransport,
} from "./reply-stream-publisher";

const apiKey = "sk-or-v1-synthetic0123456789abcdef";
const botId = "6a700000-0000-4000-8000-0000000000B2";
const turnId = "6a700000-0000-4000-8000-000000000001";
const attemptId = "6a700000-0000-4000-8000-000000000005";

type Sent = { topic: string; event: string; payload: Record<string, unknown> };

function recorder(behaviour?: (sent: Sent, index: number) => Promise<void> | void) {
  const sent: Sent[] = [];
  const transport = vi.fn<BotReplyStreamTransport>(async (topic, event, payload) => {
    const entry = { topic, event, payload: { ...payload } };
    sent.push(entry);
    await behaviour?.(entry, sent.length - 1);
  });
  return { sent, transport };
}

function publisher(
  transport: BotReplyStreamTransport,
  options: {
    maxAnswerChars?: number;
    lost?: AbortController;
    onDropped?: (step: number) => void;
  } = {},
) {
  const lost = options.lost ?? new AbortController();
  return {
    lost,
    publisher: createBotReplyPublisher({
      transport,
      botId,
      turnId,
      attemptId,
      apiKey,
      maxAnswerChars: options.maxAnswerChars ?? 15_000,
      intervalMs: 200,
      sendTimeoutMs: 1_000,
      lost: lost.signal,
      onDropped: options.onDropped,
    }),
  };
}

/** The text a receiver holds after these deltas, checking offsets join. */
function received(sent: Sent[], step = 0) {
  let text = "";
  for (const { event, payload } of sent) {
    if (payload.step !== step) continue;
    if (event === BOT_REPLY_STREAM_EVENTS.reset) {
      text = "";
      continue;
    }
    expect(payload.offset).toBe(text.length);
    text += payload.text as string;
  }
  return text;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createBotReplyPublisher", () => {
  it("publishes on the bot's private topic with the turn, attempt, step and offset", async () => {
    const { sent, transport } = recorder();
    const { publisher: stream } = publisher(transport);
    const step = stream.step(3);
    step.onContent("Hello");
    await vi.advanceTimersByTimeAsync(0);
    step.onContent(" there");
    step.finish();
    await stream.idle();
    // The key is held back while more may come, so "Hello" waits for the end.
    expect(sent).toEqual([
      {
        topic: `bot:${botId.toLowerCase()}`,
        event: "reply_delta",
        payload: { turnId, attemptId, step: 3, offset: 0, text: "Hello there" },
      },
    ]);
    expect(sent[0]!.topic).toBe(botReplyStreamTopic(botId));
    for (const { payload } of sent)
      expect(botReplyDeltaSchema.safeParse(payload).success).toBe(true);
    expect(received(sent, 3)).toBe("Hello there");
  });

  it("never publishes any part of a key split across deltas", async () => {
    const answer = `Your key is ${apiKey} and that is all I can say about it.`;
    const redacted = answer.replaceAll(apiKey, "[REDACTED]");
    // Split the answer at every position inside the key, in every pair of cuts.
    const keyStart = answer.indexOf(apiKey);
    for (let cut = keyStart; cut <= keyStart + apiKey.length; cut++) {
      const { sent, transport } = recorder();
      const { publisher: stream } = publisher(transport);
      const step = stream.step(0);
      const pieces = [answer.slice(0, cut), answer.slice(cut)].flatMap(
        (piece) => piece.match(/[\s\S]{1,5}/g) ?? [],
      );
      for (const piece of pieces) {
        step.onContent(piece);
        // A publish between every piece: the worst case for a split key.
        await vi.advanceTimersByTimeAsync(250);
      }
      step.finish();
      await stream.idle();
      let prefix = "";
      for (const { payload } of sent) {
        const text = payload.text as string;
        prefix += text;
        expect(text).not.toContain(apiKey.slice(0, 4));
        expect(redacted.startsWith(prefix)).toBe(true);
        // No published prefix ends in the start of the key.
        for (let length = 3; length < apiKey.length; length++)
          expect(prefix.endsWith(apiKey.slice(0, length))).toBe(false);
      }
      expect(prefix).toBe(redacted);
    }
  });

  it("keeps the published text append-only, with offsets that join", async () => {
    const { sent, transport } = recorder();
    const { publisher: stream } = publisher(transport);
    const step = stream.step(0);
    const words = Array.from({ length: 200 }, (_, index) => `word${index} `);
    for (const word of words) {
      step.onContent(word);
      await vi.advanceTimersByTimeAsync(37);
    }
    step.finish();
    await stream.idle();
    expect(sent.length).toBeGreaterThan(5);
    expect(received(sent)).toBe(words.join(""));
  });

  it("publishes nothing past the answer limit", async () => {
    const { sent, transport } = recorder();
    const { publisher: stream } = publisher(transport, { maxAnswerChars: 100 });
    const step = stream.step(0);
    for (let index = 0; index < 30; index++) {
      step.onContent("0123456789");
      await vi.advanceTimersByTimeAsync(250);
    }
    step.finish();
    await stream.idle();
    expect(received(sent)).toBe("0123456789".repeat(10));
  });

  it("never ends a publish on half of a surrogate pair", async () => {
    const { sent, transport } = recorder();
    const { publisher: stream } = publisher(transport, { maxAnswerChars: 51 });
    const step = stream.step(0);
    step.onContent("🙂".repeat(40));
    step.finish();
    await stream.idle();
    expect(received(sent)).toBe("🙂".repeat(25));
  });

  it("batches what arrives within the interval into one publish", async () => {
    const { sent, transport } = recorder();
    const { publisher: stream } = publisher(transport);
    const step = stream.step(0);
    // The first publish is due at once; then at most one per 200 ms.
    for (let index = 0; index < 100; index++) step.onContent("x".repeat(10));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    for (let index = 0; index < 20; index++) {
      step.onContent("y".repeat(10));
      await vi.advanceTimersByTimeAsync(10);
    }
    // 200 ms after the first publish: one more, carrying all twenty deltas.
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent).toHaveLength(2);
    step.finish();
    await stream.idle();
    expect(received(sent)).toBe("x".repeat(1_000) + "y".repeat(200));
  });

  it("resets a step whose call turned out to call tools, and the next step starts over", async () => {
    const { sent, transport } = recorder();
    const { publisher: stream } = publisher(transport);
    const first = stream.step(0);
    first.onContent("Let me look that up for you, it may take a moment.");
    await vi.advanceTimersByTimeAsync(250);
    first.reset();
    first.onContent("ignored after the reset");
    const second = stream.step(1);
    second.onContent("Found it.");
    second.finish();
    await stream.idle();
    expect(sent.map(({ event, payload }) => [event, payload.step])).toEqual([
      ["reply_delta", 0],
      ["reply_reset", 0],
      ["reply_delta", 1],
    ]);
    expect(botReplyResetSchema.safeParse(sent[1]!.payload).success).toBe(true);
    expect(sent[1]!.payload).toEqual({ turnId, attemptId, step: 0 });
    expect(received(sent, 0)).toBe("");
    expect(received(sent, 1)).toBe("Found it.");
  });

  it("sends no reset for a step that published nothing", async () => {
    const { sent, transport } = recorder();
    const { publisher: stream } = publisher(transport);
    const step = stream.step(0);
    step.onContent("short");
    step.reset();
    await vi.advanceTimersByTimeAsync(1_000);
    await stream.idle();
    expect(sent).toEqual([]);
  });

  it("publishes nothing once the attempt is lost, not even a reset", async () => {
    const { sent, transport } = recorder();
    const { publisher: stream, lost } = publisher(transport);
    const step = stream.step(0);
    step.onContent("The first part of a long answer that keeps going and going.");
    await vi.advanceTimersByTimeAsync(250);
    expect(sent).toHaveLength(1);
    step.onContent(" More text that arrives just before the Stop.");
    lost.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    step.onContent(" After.");
    step.finish();
    step.reset();
    stream.step(1).finish();
    await stream.idle();
    expect(sent).toHaveLength(1);
  });

  it("drops queued events when the attempt is lost while one is in flight", async () => {
    let release: () => void = () => undefined;
    const { sent, transport } = recorder(
      (_, index) =>
        new Promise<void>((resolve) => {
          if (index === 0) release = resolve;
          else resolve();
        }),
    );
    const { publisher: stream, lost } = publisher(transport);
    const step = stream.step(0);
    step.onContent("A first part long enough to pass the key holdback for sure.");
    await vi.advanceTimersByTimeAsync(0);
    step.onContent(" Second part.");
    step.finish();
    lost.abort();
    release();
    await stream.idle();
    expect(sent).toHaveLength(1);
  });

  it("never waits for, or fails on, a failing transport, and stops the step's stream", async () => {
    const dropped: number[] = [];
    const { sent, transport } = recorder((_, index) => {
      if (index === 0) throw new Error("refused");
    });
    const { publisher: stream } = publisher(transport, { onDropped: (step) => dropped.push(step) });
    const step = stream.step(0);
    step.onContent("A first part long enough to pass the key holdback for sure.");
    await vi.advanceTimersByTimeAsync(0);
    for (let index = 0; index < 10; index++) {
      step.onContent(" more");
      await vi.advanceTimersByTimeAsync(250);
    }
    step.finish();
    await stream.idle();
    // Later deltas of the step would follow a gap: none was sent.
    expect(sent).toHaveLength(1);
    expect(dropped).toEqual([0]);
    // The next step streams again.
    const next = stream.step(1);
    next.onContent("Next.");
    next.finish();
    await stream.idle();
    expect(sent.at(-1)!.payload).toMatchObject({ step: 1, offset: 0, text: "Next." });
  });

  it("gives up on a hanging transport after its timeout without reordering", async () => {
    const { sent, transport } = recorder((_, index) =>
      index === 0 ? new Promise<void>(() => undefined) : undefined,
    );
    const { publisher: stream } = publisher(transport);
    const step = stream.step(0);
    step.onContent("A first part long enough to pass the key holdback for sure.");
    await vi.advanceTimersByTimeAsync(0);
    // The producer never waits on the hung send.
    step.onContent(" second");
    step.finish();
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await stream.idle();
    // The second delta of the step is dropped, not sent after the hung one.
    expect(sent).toHaveLength(1);
    const next = stream.step(1);
    next.onContent("Next.");
    next.finish();
    await stream.idle();
    expect(sent.map(({ payload }) => payload.step)).toEqual([0, 1]);
  });
});

describe("realtimeBotReplyTransport", () => {
  it("sends through the client's private channel for the topic, by HTTP", async () => {
    const httpSend = vi.fn(async () => ({ success: true as const }));
    const handed = { httpSend };
    const channel = vi.fn(() => handed);
    const removeChannel = vi.fn(async () => "ok" as const);
    const transport = realtimeBotReplyTransport({ channel, removeChannel } as never);
    const payload = { turnId, attemptId, step: 0, offset: 0, text: "Hi" };
    await transport("bot:x", "reply_delta", payload, 1_500);
    expect(channel).toHaveBeenCalledWith("bot:x", { config: { private: true } });
    expect(httpSend).toHaveBeenCalledWith("reply_delta", payload, { timeout: 1_500 });
    // The client would otherwise keep one channel per bot for the life of the worker.
    expect(removeChannel).toHaveBeenCalledExactlyOnceWith(handed);
  });

  it("rejects when the broadcast was refused, and still lets go of the channel", async () => {
    const handed = { httpSend: async () => ({ success: false, status: 403, error: "no" }) };
    const removeChannel = vi.fn(async () => {
      throw new Error("A failed removal never fails the send.");
    });
    const transport = realtimeBotReplyTransport({ channel: () => handed, removeChannel } as never);
    await expect(
      transport("bot:x", "reply_reset", { turnId, attemptId, step: 0 }, 1_000),
    ).rejects.toThrow("refused");
    expect(removeChannel).toHaveBeenCalledExactlyOnceWith(handed);
  });
});

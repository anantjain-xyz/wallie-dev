import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createBotReadMarker, postBotRead, type BotReadPostResult } from "./bot-read-marker";

const botId = "b0740000-0000-4000-8000-000000000001";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  const calls: { sequence: number; reply: ReturnType<typeof deferred<BotReadPostResult>> }[] = [];
  const onRead = vi.fn();
  const post = vi.fn((_bot: string, sequence: number) => {
    const reply = deferred<BotReadPostResult>();
    calls.push({ sequence, reply });
    return reply.promise;
  });
  const marker = createBotReadMarker({ botId, delayMs: 100, onRead, post });
  return { calls, marker, onRead, post };
}

describe("createBotReadMarker", () => {
  it("debounces a burst of sightings into one read of the newest sequence", async () => {
    const { calls, marker, onRead } = setup();
    marker.seen(3);
    marker.seen(5);
    marker.seen(4);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.map(({ sequence }) => sequence)).toEqual([5]);
    calls[0]!.reply.resolve({ ok: true, result: { lastReadSequence: 5, unread: 0 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(onRead).toHaveBeenCalledWith({ lastReadSequence: 5, unread: 0 });
  });

  it("never sends a sequence it already sent, and ignores nonsense", async () => {
    const { calls, marker } = setup();
    marker.seen(5);
    await vi.advanceTimersByTimeAsync(100);
    calls[0]!.reply.resolve({ ok: true, result: { lastReadSequence: 5, unread: 0 } });
    await vi.advanceTimersByTimeAsync(0);
    for (const sequence of [5, 4, 0, -1, Number.NaN, 1.5]) marker.seen(sequence);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toHaveLength(1);
  });

  it("keeps one request in flight and sends what arrived meanwhile afterwards", async () => {
    const { calls, marker } = setup();
    marker.seen(2);
    await vi.advanceTimersByTimeAsync(100);
    marker.seen(7);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toHaveLength(1);
    calls[0]!.reply.resolve({ ok: true, result: { lastReadSequence: 2, unread: 1 } });
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.map(({ sequence }) => sequence)).toEqual([2, 7]);
  });

  it("retries a failed read only when the messages are seen again", async () => {
    const { calls, marker, onRead } = setup();
    marker.seen(4);
    await vi.advanceTimersByTimeAsync(100);
    calls[0]!.reply.resolve({ ok: false, unavailable: false });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toHaveLength(1);
    expect(onRead).not.toHaveBeenCalled();
    marker.seen(4);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.map(({ sequence }) => sequence)).toEqual([4, 4]);
  });

  it("stops for a bot the viewer can no longer reach, and after dispose", async () => {
    const { calls, marker } = setup();
    marker.seen(4);
    await vi.advanceTimersByTimeAsync(100);
    calls[0]!.reply.resolve({ ok: false, unavailable: true });
    await vi.advanceTimersByTimeAsync(0);
    marker.seen(9);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toHaveLength(1);

    const other = setup();
    other.marker.seen(3);
    other.marker.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(other.calls).toHaveLength(0);
  });
});

describe("postBotRead", () => {
  it("posts the sequence to the read route and reads the result", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ lastReadSequence: 6, unread: 2 }, { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(postBotRead(botId, 6)).resolves.toEqual({
      ok: true,
      result: { lastReadSequence: 6, unread: 2 },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/bots/${botId}/read`,
      expect.objectContaining({ body: JSON.stringify({ sequence: 6 }), method: "POST" }),
    );
  });

  it.each([
    [Response.json({ code: "not_found" }, { status: 404 }), { ok: false, unavailable: true }],
    [Response.json({ code: "server" }, { status: 500 }), { ok: false, unavailable: false }],
    [Response.json({ unread: -1, lastReadSequence: 1 }), { ok: false, unavailable: false }],
  ])("reports a failure without throwing", async (response, expected) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response),
    );
    await expect(postBotRead(botId, 1)).resolves.toEqual(expected);
  });

  it("treats a network error as a retryable failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      }),
    );
    await expect(postBotRead(botId, 1)).resolves.toEqual({ ok: false, unavailable: false });
  });
});

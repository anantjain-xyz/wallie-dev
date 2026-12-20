import { afterEach, describe, expect, it, vi } from "vitest";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

import {
  BOT_SESSION_EVENT_DRAIN,
  createBotSessionEventDrainer,
  drainBotSessionEvents,
  type BotSessionEventDrainResult,
} from "./events";

type RpcAnswer = { data: unknown; error: { code?: string; message: string } | null };

function fakeAdmin(answers: RpcAnswer[]) {
  const calls: Array<{ name: string; args: unknown; signal: AbortSignal | undefined }> = [];
  const admin = {
    rpc(name: string, args: unknown) {
      const call: { name: string; args: unknown; signal: AbortSignal | undefined } = {
        name,
        args,
        signal: undefined,
      };
      calls.push(call);
      return {
        abortSignal(signal: AbortSignal) {
          call.signal = signal;
          const answer = answers.shift();
          if (!answer) throw new Error("unexpected rpc");
          return Promise.resolve(answer);
        },
      };
    },
  } as unknown as SupabaseClient<Database>;
  return { admin, calls };
}

const batch = (events: number, notices: number, hasMore: boolean, extra: object = {}) => ({
  data: { events, notices, failed: 0, has_more: hasMore, ...extra },
  error: null,
});

afterEach(() => vi.restoreAllMocks());

describe("drainBotSessionEvents", () => {
  it("drains batches until the outbox is empty", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { admin, calls } = fakeAdmin([batch(50, 3, true), batch(7, 1, false)]);
    await expect(drainBotSessionEvents(admin, "node")).resolves.toEqual({
      events: 57,
      notices: 4,
      failed: 0,
      hasMore: false,
    });
    expect(calls.map((call) => [call.name, call.args])).toEqual([
      ["drain_bot_session_events", { p_limit: BOT_SESSION_EVENT_DRAIN.batchSize }],
      ["drain_bot_session_events", { p_limit: BOT_SESSION_EVENT_DRAIN.batchSize }],
    ]);
    expect(calls.every((call) => call.signal instanceof AbortSignal)).toBe(true);
  });

  it("stops after the batch limit and reports that events remain", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { admin, calls } = fakeAdmin([batch(2, 0, true), batch(2, 0, true), batch(2, 0, true)]);
    const result = await drainBotSessionEvents(admin, "workerd", { batchSize: 2, maxBatches: 2 });
    expect(result).toEqual({ events: 4, notices: 0, failed: 0, hasMore: true });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.args).toEqual({ p_limit: 2 });
  });

  it("stops when another drain holds the drain lock", async () => {
    const { admin, calls } = fakeAdmin([batch(0, 0, false, { busy: true }), batch(1, 1, false)]);
    await expect(drainBotSessionEvents(admin, "node")).resolves.toEqual({
      events: 0,
      notices: 0,
      failed: 0,
      hasMore: false,
    });
    expect(calls).toHaveLength(1);
  });

  it("throws on a database error or an unreadable result, without detail", async () => {
    await expect(
      drainBotSessionEvents(fakeAdmin([{ data: null, error: { message: "boom" } }]).admin, "node"),
    ).rejects.toThrow("Could not drain bot session events.");
    await expect(
      drainBotSessionEvents(fakeAdmin([{ data: { events: "x" }, error: null }]).admin, "node"),
    ).rejects.toThrow("The bot session event drain result was invalid.");
  });

  it("logs counts only", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await drainBotSessionEvents(fakeAdmin([batch(3, 2, false)]).admin, "workerd");
    expect(info).toHaveBeenCalledWith("[bot-events]", {
      event: "drained",
      runtime: "workerd",
      events: 3,
      notices: 2,
      failed: 0,
      hasMore: false,
    });
    info.mockClear();
    await drainBotSessionEvents(fakeAdmin([batch(0, 0, false)]).admin, "node");
    expect(info).not.toHaveBeenCalled();
  });
});

describe("createBotSessionEventDrainer", () => {
  const done = (hasMore: boolean): BotSessionEventDrainResult => ({
    events: 1,
    notices: 1,
    failed: 0,
    hasMore,
  });

  it("asks for a bot turn probe only after a drain that appended notices", async () => {
    const onNotices = vi.fn();
    const results: BotSessionEventDrainResult[] = [
      { events: 1, notices: 0, failed: 0, hasMore: false },
      { events: 1, notices: 2, failed: 0, hasMore: false },
    ];
    const drain = vi.fn(async () => results.shift()!);
    const runs: Array<Promise<void>> = [];
    const drainer = createBotSessionEventDrainer({
      drain,
      track: (run) => void runs.push(run()),
      onNotices,
    });
    drainer.run();
    await Promise.all(runs);
    expect(onNotices).not.toHaveBeenCalled();
    drainer.run();
    await Promise.all(runs);
    expect(onNotices).toHaveBeenCalledOnce();
  });

  it("runs one drain at a time, as the Node timer calls it", async () => {
    let release!: (result: BotSessionEventDrainResult) => void;
    const drain = vi.fn(
      () => new Promise<BotSessionEventDrainResult>((resolve) => (release = resolve)),
    );
    const runs: Array<Promise<void>> = [];
    const drainer = createBotSessionEventDrainer({ drain, track: (run) => void runs.push(run()) });

    expect(drainer.run()).toBe(true);
    expect(drainer.run()).toBe(false);
    expect(drain).toHaveBeenCalledTimes(1);
    expect(drainer.running()).toBe(true);
    release(done(true));
    await Promise.all(runs);
    expect(drainer.running()).toBe(false);
    expect(drainer.hasMore()).toBe(true);

    expect(drainer.run()).toBe(true);
    release(done(false));
    await Promise.all(runs);
    expect(drain).toHaveBeenCalledTimes(2);
    expect(drainer.hasMore()).toBe(false);
  });

  it("hands each run to the runtime's tracker, as the Cloudflare dispatcher's waitUntil", async () => {
    const tracked: Array<Promise<void>> = [];
    const drainer = createBotSessionEventDrainer({
      drain: () => Promise.reject(new Error("offline")),
      track: (run) => void tracked.push(run().catch(() => {})),
    });
    drainer.run();
    expect(tracked).toHaveLength(1);
    await tracked[0];
    // A failed drain frees the slot for the next dispatch.
    expect(drainer.running()).toBe(false);
    expect(drainer.run()).toBe(true);
  });

  it("does not start while the runtime is stopping", () => {
    const drain = vi.fn(async () => done(false));
    const drainer = createBotSessionEventDrainer({
      drain,
      track: (run) => void run(),
      isStopping: () => true,
    });
    expect(drainer.run()).toBe(false);
    expect(drain).not.toHaveBeenCalled();
  });
});

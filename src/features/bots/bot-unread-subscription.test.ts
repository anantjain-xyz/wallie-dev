// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SupabasePublicConfig } from "@/lib/supabase/config";

import {
  BOT_UNREAD_RECHECK_MS,
  createBotUnreadSubscription,
  parseBotUnreadRows,
  type BotUnread,
} from "./bot-unread-subscription";

type Handler = (change?: unknown) => void;
type Control = { handlers: Map<string, Handler[]> };

const realtime = vi.hoisted(() => ({ controls: [] as Control[] }));

vi.mock("@/lib/supabase/deferred-browser", async (original) => {
  const actual = await original<typeof import("@/lib/supabase/deferred-browser")>();
  return {
    ...actual,
    subscribeDeferredAuthenticatedChannel: vi.fn(
      (
        _getClient: unknown,
        createChannel: (client: unknown) => unknown,
        onStatus: (status: string) => void,
        isCurrent: () => boolean,
      ) => {
        const handlers = new Map<string, Handler[]>();
        const channel = {
          on(
            _event: string,
            config: { event: string; filter?: string; table: string },
            handler: Handler,
          ) {
            const key = `${config.table}:${config.event}:${config.filter ?? ""}`;
            handlers.set(key, [...(handlers.get(key) ?? []), handler]);
            return channel;
          },
        };
        createChannel({ channel: () => channel });
        realtime.controls.push({ handlers });
        void Promise.resolve().then(() => {
          if (isCurrent()) onStatus("SUBSCRIBED");
        });
        return vi.fn();
      },
    ),
  };
});

const workspaceId = "11111111-1111-4111-8111-111111111111";
const memberId = "22222222-2222-4222-8222-222222222222";
const botId = "33333333-3333-4333-8333-333333333333";
const config = {
  publishableKey: "publishable",
  url: "https://supabase.test",
} satisfies SupabasePublicConfig;

function trigger(key: string, change?: unknown) {
  const control = realtime.controls.at(-1);
  const handlers = control?.handlers.get(key);
  if (!handlers?.length) throw new Error(`No handler for ${key}`);
  for (const handler of handlers) handler(change);
}

async function settle(ms = 1_100) {
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(ms);
}

let stop: (() => void) | undefined;

beforeEach(() => {
  realtime.controls.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup(fetchUnread: (signal: AbortSignal) => Promise<BotUnread | null>) {
  const subscription = createBotUnreadSubscription({ config, fetchUnread, memberId, workspaceId });
  stop = subscription.start();
  return subscription;
}

const messageKey = `bot_messages:INSERT:workspace_id=eq.${workspaceId}`;

describe("bot unread subscription", () => {
  it("reads the viewer's count on start, and none when they have no bot", async () => {
    const subscription = setup(vi.fn(async () => ({ botId, unread: 2 })));
    expect(subscription.getSnapshot()).toMatchObject({ status: "loading" });
    await settle();
    expect(subscription.getSnapshot()).toEqual({ status: "ready", botId, unread: 2 });

    stop?.();
    const none = setup(vi.fn(async () => null));
    await settle();
    expect(none.getSnapshot()).toEqual({ status: "none", botId: null, unread: null });
  });

  it("reads again only for inserted messages that count as unread", async () => {
    const fetchUnread = vi
      .fn<() => Promise<BotUnread | null>>()
      .mockResolvedValueOnce({ botId, unread: 0 })
      .mockResolvedValue({ botId, unread: 1 });
    const subscription = setup(fetchUnread);
    await settle();

    trigger(messageKey, { new: { author: "bot", kind: "tool_step", payload: { step: 1 } } });
    trigger(messageKey, { new: { author: "user", kind: "message", payload: {} } });
    trigger(messageKey, {
      new: { author: "system", kind: "notice", payload: { code: "card_resolved" } },
    });
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(1);

    trigger(messageKey, {
      new: {
        author: "system",
        kind: "notice",
        payload: { code: "session_event", event: "review_ready" },
      },
    });
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(2);
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", unread: 1 });
  });

  it("reads again when the member record changes and on the periodic recheck", async () => {
    const fetchUnread = vi.fn(async () => ({ botId, unread: 0 }));
    setup(fetchUnread);
    await settle();
    trigger(`workspace_members:UPDATE:id=eq.${memberId}`);
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(2);
    await settle(BOT_UNREAD_RECHECK_MS * 2);
    expect(fetchUnread).toHaveBeenCalledTimes(3);
  });

  it("lets a read marker's answer supersede a read in flight", async () => {
    const pending = Promise.withResolvers<BotUnread | null>();
    const fetchUnread = vi
      .fn<() => Promise<BotUnread | null>>()
      .mockResolvedValueOnce({ botId, unread: 3 })
      .mockImplementationOnce(() => pending.promise);
    const subscription = setup(fetchUnread);
    await settle();
    trigger(messageKey, { new: { author: "bot", kind: "card", payload: {} } });
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(2);

    subscription.reportVerifiedUnread({ botId, unread: 0 });
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", unread: 0 });
    pending.resolve({ botId, unread: 4 });
    await settle(0);
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", unread: 0 });
  });

  it("ignores a report about another bot", async () => {
    const subscription = setup(vi.fn(async () => ({ botId, unread: 3 })));
    await settle();
    subscription.reportVerifiedUnread({ botId: "44444444-4444-4444-8444-444444444444", unread: 0 });
    expect(subscription.getSnapshot()).toMatchObject({ botId, unread: 3 });
  });

  it("hides the count when a read fails", async () => {
    const subscription = setup(
      vi.fn(async () => {
        throw new Error("boom");
      }),
    );
    await settle();
    expect(subscription.getSnapshot()).toMatchObject({ status: "error", unread: null });
  });

  it("is unavailable without Supabase configuration", () => {
    const subscription = createBotUnreadSubscription({ config: null, memberId, workspaceId });
    stop = subscription.start();
    expect(subscription.getSnapshot()).toMatchObject({ status: "unavailable" });
  });

  it("reads my_bot_unread's one row and refuses anything else", () => {
    expect(parseBotUnreadRows([{ bot_id: botId, last_read_sequence: 4, unread: 2 }])).toEqual({
      botId,
      unread: 2,
    });
    expect(parseBotUnreadRows([])).toBeNull();
    expect(parseBotUnreadRows(null)).toBeNull();
    for (const bad of [
      [{ bot_id: "x", unread: 1 }],
      [{ bot_id: botId, unread: -1 }],
      [{ bot_id: botId, unread: 1.5 }],
      [
        { bot_id: botId, unread: 1 },
        { bot_id: botId, unread: 1 },
      ],
      { bot_id: botId, unread: 1 },
    ]) {
      expect(() => parseBotUnreadRows(bad)).toThrow("The unread count was invalid.");
    }
  });
});

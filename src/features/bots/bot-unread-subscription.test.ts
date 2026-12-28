// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VERIFIED_SNAPSHOT_RECHECK_MS } from "@/features/wallie/verified-snapshot-subscription";
import type { SupabasePublicConfig } from "@/lib/supabase/config";

import type { BotListEntry } from "./bot-management-contracts";
import { createBotUnreadSubscription, parseBotUnreadRows } from "./bot-unread-subscription";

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

const otherBotId = "44444444-4444-4444-8444-444444444444";

const NO_PROFILE = {
  job: "",
  look: "classic",
  color: "indigo",
  preview: null,
  hasActiveTurn: false,
} as const;

function bots(defaultUnread: number, other?: { unread: number; status?: "active" | "archived" }) {
  return [
    {
      id: botId,
      name: "Wallie",
      isDefault: true,
      status: "active" as const,
      unread: defaultUnread,
      lastActivityAt: null,
      ...NO_PROFILE,
    },
    ...(other
      ? [
          {
            id: otherBotId,
            name: "Release manager",
            isDefault: false,
            status: other.status ?? ("active" as const),
            unread: other.unread,
            lastActivityAt: "2026-12-20T10:00:00.000Z",
            ...NO_PROFILE,
          },
        ]
      : []),
  ];
}

type Fetch = (signal: AbortSignal) => Promise<readonly BotListEntry[]>;

function setup(fetchUnread: Fetch) {
  const subscription = createBotUnreadSubscription({
    config,
    fetchUnread,
    memberId,
    workspaceId,
    workspaceSlug: "acme",
  });
  stop = subscription.start();
  return subscription;
}

const messageKey = `bot_messages:INSERT:workspace_id=eq.${workspaceId}`;

describe("bot unread subscription", () => {
  it("reads the viewer's bots on start, and none when they have no bot", async () => {
    const subscription = setup(vi.fn(async () => bots(2)));
    expect(subscription.getSnapshot()).toMatchObject({ status: "loading" });
    await settle();
    expect(subscription.getSnapshot()).toEqual({ status: "ready", bots: bots(2), unread: 2 });

    stop?.();
    const none = setup(vi.fn(async () => []));
    await settle();
    expect(none.getSnapshot()).toEqual({ status: "none", bots: null, unread: null });
  });

  it("reads the first list without waiting for the burst delay", async () => {
    const fetchUnread = vi.fn(async () => bots(2));
    const subscription = setup(fetchUnread);
    await settle(0);
    expect(fetchUnread).toHaveBeenCalledOnce();
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", unread: 2 });
  });

  it("sums unread over active bots for the badge and keeps each bot's count", async () => {
    const subscription = setup(vi.fn(async () => bots(2, { unread: 3 })));
    await settle();
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", unread: 5 });
    expect(subscription.getSnapshot().bots?.map(({ unread }) => unread)).toEqual([2, 3]);

    stop?.();
    const archived = setup(vi.fn(async () => bots(2, { unread: 3, status: "archived" })));
    await settle();
    expect(archived.getSnapshot()).toMatchObject({ status: "ready", unread: 2 });
  });

  it("reads again for inserted messages that count as unread or that the member wrote, from any of the bots", async () => {
    const fetchUnread = vi
      .fn<Fetch>()
      .mockResolvedValueOnce(bots(0, { unread: 0 }))
      .mockResolvedValue(bots(0, { unread: 1 }));
    const subscription = setup(fetchUnread);
    await settle();

    trigger(messageKey, { new: { author: "bot", kind: "tool_step", payload: { step: 1 } } });
    trigger(messageKey, {
      new: { author: "system", kind: "notice", payload: { code: "card_resolved" } },
    });
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(1);

    // The member's own message changes the sidebar's preview, not the count.
    trigger(messageKey, { new: { author: "user", kind: "message", payload: {} } });
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(2);

    trigger(messageKey, {
      new: { author: "bot", kind: "message", bot_id: otherBotId, payload: { final: true } },
    });
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(3);
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", unread: 1 });
  });

  it("reads again when a turn is queued or ends, not while it runs", async () => {
    const fetchUnread = vi.fn(async () => bots(0));
    const subscription = setup(fetchUnread);
    await settle();
    const turnKey = `bot_turns:*:workspace_id=eq.${workspaceId}`;

    trigger(turnKey, { eventType: "INSERT", new: { status: "queued" } });
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(2);

    trigger(turnKey, { eventType: "UPDATE", new: { status: "running" } });
    trigger(turnKey, { eventType: "UPDATE", new: { status: "running" } });
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(2);

    trigger(turnKey, { eventType: "UPDATE", new: { status: "succeeded" } });
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(3);
    expect(subscription).toMatchObject({ workspaceId, workspaceSlug: "acme" });
  });

  it("reads again when the member record changes and on the periodic recheck", async () => {
    const fetchUnread = vi.fn(async () => bots(0));
    setup(fetchUnread);
    await settle();
    trigger(`workspace_members:UPDATE:id=eq.${memberId}`);
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(2);
    await settle(VERIFIED_SNAPSHOT_RECHECK_MS);
    // Past the burst delay.
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(3);
  });

  it("clears offline and reads again when the connection returns", async () => {
    const fetchUnread = vi.fn(async () => bots(2));
    const subscription = setup(fetchUnread);
    await settle();
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    window.dispatchEvent(new Event("offline"));
    expect(subscription.getSnapshot()).toEqual({ status: "offline", bots: null, unread: null });

    onLine.mockRestore();
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", unread: 2 });
    expect(fetchUnread).toHaveBeenCalledTimes(2);
  });

  it("lets a read marker's answer supersede a read in flight, for that bot only", async () => {
    const pending = Promise.withResolvers<readonly BotListEntry[]>();
    const fetchUnread = vi
      .fn<Fetch>()
      .mockResolvedValueOnce(bots(3, { unread: 2 }))
      .mockImplementationOnce(() => pending.promise);
    const subscription = setup(fetchUnread);
    await settle();
    trigger(messageKey, { new: { author: "bot", kind: "card", payload: {} } });
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(2);

    subscription.reportVerifiedUnread({ botId: otherBotId, unread: 0 });
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", unread: 3 });
    expect(subscription.getSnapshot().bots?.map(({ unread }) => unread)).toEqual([3, 0]);
    pending.resolve(bots(4, { unread: 4 }));
    await settle(0);
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", unread: 3 });
  });

  it("reads the list again for a report about a bot it does not know yet, and on refresh", async () => {
    const fetchUnread = vi
      .fn<Fetch>()
      .mockResolvedValueOnce(bots(3))
      .mockResolvedValue(bots(3, { unread: 0 }));
    const subscription = setup(fetchUnread);
    await settle();
    subscription.reportVerifiedUnread({ botId: otherBotId, unread: 0 });
    expect(subscription.getSnapshot()).toMatchObject({ unread: 3 });
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(2);
    expect(subscription.getSnapshot().bots).toHaveLength(2);
    subscription.refresh();
    await settle();
    expect(fetchUnread).toHaveBeenCalledTimes(3);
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
    const subscription = createBotUnreadSubscription({
      config: null,
      memberId,
      workspaceId,
      workspaceSlug: "acme",
    });
    stop = subscription.start();
    expect(subscription.getSnapshot()).toMatchObject({ status: "unavailable" });
  });

  it("reads list_my_bots rows and refuses anything else", () => {
    const row = {
      bot_id: botId,
      name: "Wallie",
      is_default: true,
      status: "active",
      unread: 2,
      last_read_sequence: 4,
      last_message_sequence: 6,
      last_activity_at: null,
      created_at: "2026-12-20T10:00:00.000Z",
    };
    expect(parseBotUnreadRows([row])).toEqual(bots(2));
    expect(parseBotUnreadRows([])).toEqual([]);
    for (const bad of [null, [{ ...row, bot_id: "x" }], [{ ...row, unread: -1 }], row]) {
      expect(() => parseBotUnreadRows(bad)).toThrow("The unread counts were invalid.");
    }
  });
});

// @vitest-environment jsdom

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { RECOVERY_POLL_MS } from "@/features/wallie/realtime-recovery";
import type { SupabasePublicConfig } from "@/lib/supabase/config";
import {
  PendingInboxFetchError,
  createPendingInboxSubscription,
  type PendingInboxCounts,
} from "./pending-inbox-subscription";

type Handler = () => void;
type Control = {
  cleanup: ReturnType<typeof vi.fn>;
  handlers: Map<string, Handler[]>;
  isCurrent: () => boolean;
  onStatus: (status: string, error?: unknown) => void;
};

const realtime = vi.hoisted(() => ({ controls: [] as Control[] }));

vi.mock("@/lib/supabase/deferred-browser", async (original) => {
  const actual = await original<typeof import("@/lib/supabase/deferred-browser")>();
  return {
    ...actual,
    subscribeDeferredAuthenticatedChannel: vi.fn(
      (
        _getClient: unknown,
        createChannel: (client: unknown) => unknown,
        onStatus: Control["onStatus"],
        isCurrent: Control["isCurrent"],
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
        const control: Control = { cleanup: vi.fn(), handlers, isCurrent, onStatus };
        realtime.controls.push(control);
        void Promise.resolve().then(() => {
          if (isCurrent()) onStatus("SUBSCRIBED");
        });
        return control.cleanup;
      },
    ),
  };
});

const workspaceId = "11111111-1111-4111-8111-111111111111";
const memberId = "22222222-2222-4222-8222-222222222222";
const config = {
  publishableKey: "publishable",
  url: "https://supabase.test",
} satisfies SupabasePublicConfig;
const zero: PendingInboxCounts = { clarification: 0, review: 0 };

function latestControl() {
  const control = realtime.controls.at(-1);
  if (!control) throw new Error("No realtime subscription was opened.");
  return control;
}

function trigger(table: string, event: string) {
  const control = latestControl();
  const matches = [...control.handlers.entries()].filter(([key]) =>
    key.startsWith(`${table}:${event}:`),
  );
  if (!matches.length)
    throw new Error(`No ${event} handler for ${table}: ${[...control.handlers.keys()].join(",")}`);
  for (const [, handlers] of matches) {
    for (const handler of handlers) handler();
  }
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
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function setup(fetchCounts = vi.fn(async () => zero), options: { online?: () => boolean } = {}) {
  const subscription = createPendingInboxSubscription({
    config,
    fetchCounts,
    memberId,
    online: options.online,
    workspaceId,
  });
  stop = subscription.start();
  return { fetchCounts, subscription };
}

describe("pending Inbox subscription", () => {
  it("verifies the workspace count on start", async () => {
    const fetchCounts = vi.fn(async () => ({ clarification: 1, review: 2 }));
    const { subscription } = setup(fetchCounts);
    expect(subscription.getSnapshot()).toEqual({
      counts: null,
      status: "loading",
      total: null,
    });

    await settle();

    expect(fetchCounts).toHaveBeenCalledOnce();
    expect(subscription.getSnapshot()).toEqual({
      counts: { clarification: 1, review: 2 },
      status: "ready",
      total: 3,
    });
  });

  it("reads the first count without waiting for the burst delay", async () => {
    const { fetchCounts, subscription } = setup();
    await settle(0);
    expect(fetchCounts).toHaveBeenCalledOnce();
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", total: 0 });
  });

  it("refreshes from realtime sessions changes while the tab is hidden", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const fetchCounts = vi
      .fn<() => Promise<PendingInboxCounts>>()
      .mockResolvedValueOnce(zero)
      .mockResolvedValueOnce({ clarification: 0, review: 1 });
    const { subscription } = setup(fetchCounts);
    await settle();
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", total: 0 });

    trigger("sessions", "INSERT");
    await settle();

    expect(fetchCounts).toHaveBeenCalledTimes(2);
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", total: 1 });
  });

  it("refreshes when the member record changes", async () => {
    const fetchCounts = vi.fn(async () => zero);
    setup(fetchCounts);
    await settle();

    trigger("workspace_members", "UPDATE");
    await settle();

    expect(fetchCounts).toHaveBeenCalledTimes(2);
  });

  it("clears offline and verifies again when the connection returns", async () => {
    let online = true;
    const fetchCounts = vi.fn(async () => ({ clarification: 0, review: 2 }));
    const { subscription } = setup(fetchCounts, { online: () => online });
    await settle();
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", total: 2 });

    online = false;
    window.dispatchEvent(new Event("offline"));
    expect(subscription.getSnapshot()).toEqual({
      counts: null,
      status: "offline",
      total: null,
    });

    online = true;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", total: 2 });
  });

  it("reports access loss as unavailable without cycling through errors", async () => {
    const fetchCounts = vi.fn(async () => {
      throw new PendingInboxFetchError(403);
    });
    const { subscription } = setup(fetchCounts);
    await settle();
    expect(subscription.getSnapshot()).toEqual({
      counts: null,
      status: "unavailable",
      total: null,
    });
  });

  it("lets an Inbox page report supersede an in-flight count read", async () => {
    const pending = Promise.withResolvers<PendingInboxCounts>();
    const fetchCounts = vi.fn(() => pending.promise);
    const { subscription } = setup(fetchCounts);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchCounts).toHaveBeenCalledOnce();

    subscription.reportVerifiedCounts({ clarification: 1, review: 4 });
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", total: 5 });

    pending.resolve({ clarification: 0, review: 1 });
    await Promise.resolve();
    await Promise.resolve();
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", total: 5 });
  });

  it("hides a verified count when a later read hangs past the recovery deadline", async () => {
    const fetchCounts = vi
      .fn<() => Promise<PendingInboxCounts>>()
      .mockResolvedValueOnce({ clarification: 0, review: 2 })
      .mockImplementationOnce(() => new Promise<PendingInboxCounts>(() => {}))
      .mockResolvedValue({ clarification: 0, review: 1 });
    const { subscription } = setup(fetchCounts);
    await settle();
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", total: 2 });

    trigger("sessions", "UPDATE");
    await settle();
    expect(fetchCounts).toHaveBeenCalledTimes(2);
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", total: 2 });

    await vi.advanceTimersByTimeAsync(RECOVERY_POLL_MS);
    expect(subscription.getSnapshot()).toEqual({ counts: null, status: "loading", total: null });

    await vi.advanceTimersByTimeAsync(RECOVERY_POLL_MS + 1_000);
    expect(fetchCounts).toHaveBeenCalledTimes(3);
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", total: 1 });
  });

  it("keeps a newer Inbox page report when the superseded read is abandoned", async () => {
    const fetchCounts = vi.fn(() => new Promise<PendingInboxCounts>(() => {}));
    const { subscription } = setup(fetchCounts);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchCounts).toHaveBeenCalledOnce();

    subscription.reportVerifiedCounts({ clarification: 1, review: 4 });
    await vi.advanceTimersByTimeAsync(RECOVERY_POLL_MS);

    expect(subscription.getSnapshot()).toMatchObject({ status: "ready", total: 5 });
  });

  it("tears down realtime and timers on stop", async () => {
    const fetchCounts = vi.fn(async () => zero);
    const { subscription } = setup(fetchCounts);
    await settle();
    const control = latestControl();

    subscription.dispose();
    expect(control.cleanup).toHaveBeenCalledOnce();

    trigger("sessions", "UPDATE");
    await settle();
    expect(fetchCounts).toHaveBeenCalledOnce();
  });

  it("reopens realtime after a stop, such as a StrictMode remount", async () => {
    const fetchCounts = vi.fn(async () => zero);
    const { subscription } = setup(fetchCounts);
    await settle();

    subscription.dispose();
    stop = subscription.start();
    await settle();

    expect(realtime.controls).toHaveLength(2);
    expect(fetchCounts).toHaveBeenCalledTimes(2);
  });
});

describe("pending Inbox count read", () => {
  beforeAll(async () => {
    // Loaded up front so the read's dynamic import settles under fake timers.
    await import("@/lib/supabase/browser");
  });

  /** Runs the subscription's own read through the real browser client. */
  function read(respond: (init?: RequestInit) => Promise<Response>) {
    const fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => respond(init));
    vi.stubGlobal("fetch", fetch);
    const subscription = createPendingInboxSubscription({ config, memberId, workspaceId });
    stop = subscription.start();
    return { fetch, subscription };
  }

  it("asks the database directly with one request", async () => {
    const { fetch, subscription } = read(async () =>
      Response.json({ clarification: 1, review: 2 }),
    );
    await settle();

    expect(subscription.getSnapshot()).toEqual({
      counts: { clarification: 1, review: 2 },
      status: "ready",
      total: 3,
    });
    expect(fetch).toHaveBeenCalledOnce();
    const [input, init] = fetch.mock.calls[0]!;
    expect(String(input)).toBe("https://supabase.test/rest/v1/rpc/get_factory_inbox_counts");
    expect(JSON.parse(String(init?.body))).toEqual({ p_workspace_id: workspaceId });
  });

  it.each([
    ["the caller may not see the workspace", async () => Response.json(null), "unavailable"],
    [
      "the session is signed out",
      async () => Response.json({ code: "42501", message: "permission denied" }, { status: 401 }),
      "unavailable",
    ],
    [
      "the database fails",
      async () => Response.json({ code: "XX000", message: "boom" }, { status: 500 }),
      "error",
    ],
    ["the answer is malformed", async () => Response.json({ review: -1 }), "error"],
    ["the network fails", () => Promise.reject(new TypeError("Failed to fetch")), "error"],
  ])("hides the count when %s", async (_name, respond, status) => {
    const { subscription } = read(respond);
    await settle();
    expect(subscription.getSnapshot()).toEqual({ counts: null, status, total: null });
  });

  it("cancels the request when recovery abandons the read", async () => {
    let signal: AbortSignal | null | undefined;
    const { fetch, subscription } = read((init) => {
      signal = init?.signal;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal?.reason));
      });
    });
    await settle();
    expect(fetch).toHaveBeenCalledOnce();
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(RECOVERY_POLL_MS);

    expect(signal?.aborted).toBe(true);
    expect(subscription.getSnapshot()).toEqual({ counts: null, status: "loading", total: null });
  });
});

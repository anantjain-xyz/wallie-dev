// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SidebarSession, SidebarSessionList } from "./session-sidebar-order";
import { createSessionSidebarSubscription } from "./session-sidebar-subscription";

function session(n: number, updatedAt: string): SidebarSession {
  return {
    factoryId: "f",
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    number: n,
    phaseStatus: "in_progress",
    pinnedAt: null,
    title: `Session ${n}`,
    updatedAt,
  };
}

const s1 = session(1, "2026-12-23T10:00:00Z");
const s2 = session(2, "2026-12-23T11:00:00Z");
const s3 = session(3, "2026-12-23T12:00:00Z");

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, reject, resolve };
}

async function settle(ms = 1_100) {
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(ms);
}

let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
});

describe("createSessionSidebarSubscription", () => {
  it("reads the first page, then pages with the cursor", async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ hasMore: true, pinned: [], recent: [s3, s2] })
      .mockResolvedValueOnce({ hasMore: false, pinned: [], recent: [s1] });
    const subscription = createSessionSidebarSubscription({
      config: null,
      fetchPage,
      workspaceId: "w",
      workspaceSlug: "acme",
    });
    expect(subscription.getSnapshot().status).toBe("loading");
    stop = subscription.start();
    await settle();
    expect(subscription.getSnapshot()).toMatchObject({ status: "ready" });
    expect(subscription.getSnapshot().list?.recent).toEqual([s3, s2]);
    expect(fetchPage.mock.calls[0]![0]).toMatchObject({ cursor: null, limit: 30 });

    subscription.loadMore();
    expect(subscription.getSnapshot().loadingMore).toBe(true);
    await settle(0);
    expect(fetchPage.mock.calls[1]![0]).toMatchObject({
      cursor: { id: s2.id, updatedAt: s2.updatedAt },
      limit: 30,
    });
    expect(subscription.getSnapshot()).toMatchObject({ loadingMore: false });
    expect(subscription.getSnapshot().list).toEqual({
      hasMore: false,
      pinned: [],
      recent: [s3, s2, s1],
    });
  });

  it("shows an override at once and keeps it until a read after confirmation", async () => {
    const reads: ReturnType<typeof deferred<SidebarSessionList>>[] = [];
    const fetchPage = vi.fn(() => {
      const next = deferred<SidebarSessionList>();
      reads.push(next);
      return next.promise;
    });
    const subscription = createSessionSidebarSubscription({
      config: null,
      fetchPage,
      workspaceId: "w",
      workspaceSlug: "acme",
    });
    stop = subscription.start();
    await settle();
    reads[0]!.resolve({ hasMore: false, pinned: [], recent: [s3, s2, s1] });
    await settle(0);

    const handle = subscription.applyOverride(s2.id, { kind: "hide" });
    expect(subscription.getSnapshot().list?.recent).toEqual([s3, s1]);

    // A read that began before the archive was confirmed still shows #2: the override stays.
    subscription.refresh();
    await settle();
    handle.confirm();
    reads[1]!.resolve({ hasMore: false, pinned: [], recent: [s3, s2, s1] });
    await settle(0);
    expect(subscription.getSnapshot().list?.recent).toEqual([s3, s1]);

    // The read after confirmation is the server's word.
    await settle();
    reads[2]!.resolve({ hasMore: false, pinned: [], recent: [s3, s1] });
    await settle(0);
    expect(subscription.getSnapshot().list?.recent).toEqual([s3, s1]);
  });

  it("reverts a refused change", async () => {
    const fetchPage = vi.fn().mockResolvedValue({ hasMore: false, pinned: [], recent: [s2, s1] });
    const subscription = createSessionSidebarSubscription({
      config: null,
      fetchPage,
      workspaceId: "w",
      workspaceSlug: "acme",
    });
    stop = subscription.start();
    await settle();
    const handle = subscription.applyOverride(s1.id, {
      kind: "place",
      session: { ...s1, pinnedAt: "2026-12-23T13:00:00Z" },
    });
    expect(subscription.getSnapshot().list?.pinned.map(({ id }) => id)).toEqual([s1.id]);
    handle.revert();
    expect(subscription.getSnapshot().list).toEqual({
      hasMore: false,
      pinned: [],
      recent: [s2, s1],
    });
  });

  it("keeps the last list when a re-read fails", async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ hasMore: false, pinned: [], recent: [s1] })
      .mockRejectedValue(new Error("boom"));
    const subscription = createSessionSidebarSubscription({
      config: null,
      fetchPage,
      workspaceId: "w",
      workspaceSlug: "acme",
    });
    stop = subscription.start();
    await settle();
    subscription.refresh();
    await settle();
    expect(subscription.getSnapshot().status).toBe("error");
    expect(subscription.getSnapshot().list?.recent).toEqual([s1]);
  });

  it("is unavailable without Supabase", () => {
    const subscription = createSessionSidebarSubscription({
      config: null,
      workspaceId: "w",
      workspaceSlug: "acme",
    });
    stop = subscription.start();
    expect(subscription.getSnapshot().status).toBe("unavailable");
  });
});

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SidebarSession, SidebarSessionList } from "./session-sidebar-order";
import {
  createSessionSidebarSubscription,
  type SidebarPageRequest,
} from "./session-sidebar-subscription";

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
  /** A server with `count` sessions, newest first, whose pages hold at most `size`. */
  function pagedServer(count: number, size: number) {
    const all = Array.from({ length: count }, (_, index) =>
      session(count - index, new Date(Date.UTC(2026, 11, 23) - index * 60_000).toISOString()),
    );
    const fetchPage = vi.fn(async ({ cursor, limit }: SidebarPageRequest) => {
      const from = cursor ? all.findIndex(({ id }) => id === cursor.id) + 1 : 0;
      const to = from + Math.min(limit, size);
      return { hasMore: to < all.length, pinned: [], recent: all.slice(from, to) };
    });
    const subscription = createSessionSidebarSubscription({
      config: null,
      fetchPage,
      workspaceId: "w",
      workspaceSlug: "acme",
    });
    return { all, fetchPage, subscription };
  }

  it("reads one page until every session should show, then pages to the last one", async () => {
    const { all, fetchPage, subscription } = pagedServer(250, 100);
    expect(subscription.getSnapshot().status).toBe("loading");
    stop = subscription.start();
    await settle();
    expect(subscription.getSnapshot()).toMatchObject({ showAll: false, status: "ready" });
    expect(subscription.getSnapshot().list?.recent).toHaveLength(30);

    subscription.setShowAll(true);
    expect(subscription.getSnapshot()).toMatchObject({ loadingMore: true, showAll: true });
    await settle(0);
    expect(subscription.getSnapshot()).toMatchObject({ loadingMore: false });
    expect(subscription.getSnapshot().list).toEqual({ hasMore: false, pinned: [], recent: all });
    // 30, then 100 at a time after the last loaded one.
    expect(fetchPage.mock.calls.map(([{ limit }]) => limit)).toEqual([30, 100, 100, 100]);
    expect(fetchPage.mock.calls[1]![0].cursor?.id).toBe(all[29]!.id);
  });

  it("reads the first page without waiting for the burst delay", async () => {
    const { fetchPage, subscription } = pagedServer(3, 100);
    stop = subscription.start();
    await settle(0);
    expect(fetchPage).toHaveBeenCalledOnce();
    expect(subscription.getSnapshot().status).toBe("ready");
  });

  it("keeps every session through a re-read, and reads one page again after Show less", async () => {
    const { subscription } = pagedServer(250, 100);
    stop = subscription.start();
    await settle();
    subscription.setShowAll(true);
    await settle(0);
    const lengths = new Set<number | undefined>();
    subscription.subscribe(() => lengths.add(subscription.getSnapshot().list?.recent.length));
    subscription.refresh();
    await settle();
    expect(subscription.getSnapshot().list?.recent).toHaveLength(250);
    // The list never shrinks to the first page while the rest is read.
    expect([...lengths].filter((length) => length !== 250)).toEqual([]);

    subscription.setShowAll(false);
    subscription.refresh();
    await settle();
    expect(subscription.getSnapshot()).toMatchObject({ showAll: false });
    expect(subscription.getSnapshot().list).toMatchObject({ hasMore: true });
    expect(subscription.getSnapshot().list?.recent).toHaveLength(30);
  });

  it("stops loading on Show less", async () => {
    const { fetchPage, subscription } = pagedServer(250, 100);
    stop = subscription.start();
    await settle();
    subscription.setShowAll(true);
    subscription.setShowAll(false);
    expect(subscription.getSnapshot()).toMatchObject({ loadingMore: false, showAll: false });
    await settle(0);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(subscription.getSnapshot().list?.recent).toHaveLength(30);
  });

  it("says when the rest could not load, and Show all tries again from there", async () => {
    const { all, fetchPage, subscription } = pagedServer(250, 100);
    stop = subscription.start();
    await settle();
    fetchPage.mockRejectedValueOnce(new Error("boom"));
    subscription.setShowAll(true);
    await settle(0);
    expect(subscription.getSnapshot()).toMatchObject({ loadingMore: false, loadMoreFailed: true });
    expect(subscription.getSnapshot().list?.recent).toHaveLength(30);
    subscription.setShowAll(true);
    await settle(0);
    expect(subscription.getSnapshot()).toMatchObject({ loadMoreFailed: false });
    expect(subscription.getSnapshot().list?.recent).toEqual(all);
  });

  it("does not ask forever for a page that adds nothing", async () => {
    const fetchPage = vi.fn(async () => ({ hasMore: true, pinned: [], recent: [s2, s1] }));
    const subscription = createSessionSidebarSubscription({
      config: null,
      fetchPage,
      workspaceId: "w",
      workspaceSlug: "acme",
    });
    stop = subscription.start();
    await settle();
    subscription.setShowAll(true);
    await settle(0);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(subscription.getSnapshot()).toMatchObject({ loadingMore: false });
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

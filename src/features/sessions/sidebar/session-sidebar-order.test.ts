import { describe, expect, it } from "vitest";

import {
  appendSidebarPage,
  applySidebarOverrides,
  parseSidebarSessionList,
  sidebarCursor,
  type SidebarOverride,
  type SidebarSession,
  type SidebarSessionList,
} from "./session-sidebar-order";

function session(n: number, updatedAt: string, pinnedAt: string | null = null): SidebarSession {
  return {
    factoryId: "f",
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    number: n,
    phaseStatus: "awaiting_review",
    pinnedAt,
    title: `Session ${n}`,
    updatedAt,
  };
}

const s1 = session(1, "2026-12-23T10:00:00Z");
const s2 = session(2, "2026-12-23T11:00:00Z");
const s3 = session(3, "2026-12-23T12:00:00Z");
const s4 = session(4, "2026-12-23T09:00:00Z", "2026-12-22T09:00:00Z");

const list: SidebarSessionList = { hasMore: false, pinned: [s4], recent: [s3, s2, s1] };
const numbers = (sessions: readonly SidebarSession[]) => sessions.map(({ number }) => number);

describe("parseSidebarSessionList", () => {
  it("reads the RPC answer", () => {
    expect(parseSidebarSessionList({ hasMore: true, pinned: [s4], recent: [s1] })).toEqual({
      hasMore: true,
      pinned: [s4],
      recent: [s1],
    });
  });

  it("refuses anything malformed", () => {
    expect(parseSidebarSessionList(null)).toBeNull();
    expect(parseSidebarSessionList({ pinned: [], recent: [] })).toBeNull();
    expect(parseSidebarSessionList({ hasMore: false, pinned: [{ id: 1 }], recent: [] })).toBeNull();
    expect(
      parseSidebarSessionList({
        hasMore: false,
        pinned: [],
        recent: [{ ...s1, phaseStatus: "unknown" }],
      }),
    ).toBeNull();
  });
});

describe("applySidebarOverrides", () => {
  const apply = (entries: [SidebarSession, SidebarOverride][], base = list) =>
    applySidebarOverrides(base, new Map(entries.map(([s, o]) => [s.id, o])));

  it("returns the list itself without overrides", () => {
    expect(applySidebarOverrides(list, new Map())).toBe(list);
  });

  it("moves a pinned session into Pinned, newest pin first", () => {
    const next = apply([
      [s1, { kind: "place", session: { ...s1, pinnedAt: "2026-12-23T13:00:00Z" } }],
    ]);
    expect(numbers(next.pinned)).toEqual([1, 4]);
    expect(numbers(next.recent)).toEqual([3, 2]);
  });

  it("puts an unpinned session back in Recents at its place", () => {
    const next = apply([[s4, { kind: "place", session: { ...s4, pinnedAt: null } }]]);
    expect(next.pinned).toEqual([]);
    expect(numbers(next.recent)).toEqual([3, 2, 1, 4]);
  });

  it("keeps an unpinned session older than the loaded page for Show more", () => {
    const next = apply([[s4, { kind: "place", session: { ...s4, pinnedAt: null } }]], {
      ...list,
      hasMore: true,
    });
    expect(numbers(next.recent)).toEqual([3, 2, 1]);
  });

  it("hides an archived session from either group", () => {
    const next = apply([
      [s2, { kind: "hide" }],
      [s4, { kind: "hide" }],
    ]);
    expect(next.pinned).toEqual([]);
    expect(numbers(next.recent)).toEqual([3, 1]);
  });

  it("restores an archived pin into Pinned", () => {
    const base = { ...list, pinned: [] };
    expect(numbers(apply([[s4, { kind: "place", session: s4 }]], base).pinned)).toEqual([4]);
  });
});

describe("paging", () => {
  it("appends the next page without duplicates and takes its hasMore", () => {
    const first = { hasMore: true, pinned: [s4], recent: [s3, s2] };
    const next = appendSidebarPage(first, { hasMore: false, pinned: [s4], recent: [s2, s1] });
    expect(numbers(next.recent)).toEqual([3, 2, 1]);
    expect(next.hasMore).toBe(false);
    expect(next.pinned).toBe(first.pinned);
  });

  it("continues after the last loaded recent", () => {
    expect(sidebarCursor(list)).toEqual({ id: s1.id, updatedAt: s1.updatedAt });
    expect(sidebarCursor({ ...list, recent: [] })).toBeNull();
  });
});

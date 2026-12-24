/**
 * The sidebar's session list: the parsed `list_sidebar_sessions` answer, page
 * merging, and the pins and archives the member just made, applied before the
 * server confirms them. Pure, so the subscription and the view share it.
 */

export const SIDEBAR_PAGE_SIZE = 30;
/** The most recents the RPC answers at once: the page size while every session shows. */
export const SIDEBAR_MAX_PAGE_SIZE = 100;

export type SidebarSessionPhase = "in_progress" | "approved" | "awaiting_review" | "rejected";

export type SidebarSession = {
  factoryId: string;
  id: string;
  number: number;
  phaseStatus: SidebarSessionPhase;
  pinnedAt: string | null;
  title: string;
  updatedAt: string;
};

export type SidebarSessionList = {
  hasMore: boolean;
  pinned: readonly SidebarSession[];
  recent: readonly SidebarSession[];
};

/**
 * A change the member made here that the last read may not show yet: `place`
 * puts the session in Pinned (with `pinnedAt`) or Recents (without), `hide`
 * takes it out (archived).
 */
export type SidebarOverride = { kind: "place"; session: SidebarSession } | { kind: "hide" };

const PHASES = new Set<string>(["in_progress", "approved", "awaiting_review", "rejected"]);

function parseSession(value: unknown): SidebarSession | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== "string" ||
    typeof row.number !== "number" ||
    !Number.isSafeInteger(row.number) ||
    typeof row.title !== "string" ||
    typeof row.factoryId !== "string" ||
    typeof row.phaseStatus !== "string" ||
    !PHASES.has(row.phaseStatus) ||
    typeof row.updatedAt !== "string" ||
    (row.pinnedAt !== null && typeof row.pinnedAt !== "string")
  ) {
    return null;
  }
  return {
    factoryId: row.factoryId,
    id: row.id,
    number: row.number,
    phaseStatus: row.phaseStatus as SidebarSessionPhase,
    pinnedAt: row.pinnedAt,
    title: row.title,
    updatedAt: row.updatedAt,
  };
}

function parseSessions(value: unknown): SidebarSession[] | null {
  if (!Array.isArray(value)) return null;
  const sessions: SidebarSession[] = [];
  for (const item of value) {
    const session = parseSession(item);
    if (!session) return null;
    sessions.push(session);
  }
  return sessions;
}

/** The RPC's `{pinned, recent, hasMore}`, or null when anything is malformed. */
export function parseSidebarSessionList(data: unknown): SidebarSessionList | null {
  if (!data || typeof data !== "object") return null;
  const answer = data as Record<string, unknown>;
  const pinned = parseSessions(answer.pinned);
  const recent = parseSessions(answer.recent);
  if (!pinned || !recent || typeof answer.hasMore !== "boolean") return null;
  return { hasMore: answer.hasMore, pinned, recent };
}

function byTime(left: string, right: string) {
  const a = Date.parse(left);
  const b = Date.parse(right);
  return a === b ? 0 : a > b ? -1 : 1;
}

/** Recents order: updated_at desc, then id desc, as the RPC pages them. */
export function compareRecent(left: SidebarSession, right: SidebarSession) {
  return (
    byTime(left.updatedAt, right.updatedAt) ||
    (left.id > right.id ? -1 : left.id < right.id ? 1 : 0)
  );
}

/** Pinned order: newest pin first, then id desc. */
export function comparePinned(left: SidebarSession, right: SidebarSession) {
  return (
    byTime(left.pinnedAt ?? left.updatedAt, right.pinnedAt ?? right.updatedAt) ||
    (left.id > right.id ? -1 : left.id < right.id ? 1 : 0)
  );
}

/** The next page's recents after the loaded ones, without duplicates. */
export function appendSidebarPage(
  current: SidebarSessionList,
  page: SidebarSessionList,
): SidebarSessionList {
  const known = new Set([...current.pinned, ...current.recent].map(({ id }) => id));
  return {
    hasMore: page.hasMore,
    pinned: current.pinned,
    recent: [...current.recent, ...page.recent.filter(({ id }) => !known.has(id))],
  };
}

/** Where the next page starts: the last loaded recent. */
export function sidebarCursor(list: SidebarSessionList) {
  const last = list.recent.at(-1);
  return last ? { id: last.id, updatedAt: last.updatedAt } : null;
}

/**
 * The list as the member should see it now: archived rows gone, new pins in
 * Pinned, unpinned or restored rows in Recents at their place. A recent
 * older than the loaded page waits for Show all rather than jumping in.
 */
export function applySidebarOverrides(
  list: SidebarSessionList,
  overrides: ReadonlyMap<string, SidebarOverride>,
): SidebarSessionList {
  if (!overrides.size) return list;
  const pinned = list.pinned.filter(({ id }) => !overrides.has(id));
  const recent = list.recent.filter(({ id }) => !overrides.has(id));
  const last = list.recent.at(-1);
  for (const override of overrides.values()) {
    if (override.kind !== "place") continue;
    const { session } = override;
    if (session.pinnedAt) pinned.push(session);
    else if (!list.hasMore || !last || compareRecent(session, last) <= 0) recent.push(session);
  }
  return {
    hasMore: list.hasMore,
    pinned: pinned.sort(comparePinned),
    recent: recent.sort(compareRecent),
  };
}

export function sameSidebarList(left: SidebarSessionList | null, right: SidebarSessionList | null) {
  if (left === right) return true;
  if (!left || !right || left.hasMore !== right.hasMore) return false;
  const same = (a: readonly SidebarSession[], b: readonly SidebarSession[]) =>
    a.length === b.length &&
    a.every((session, index) => {
      const other = b[index]!;
      return (
        session.id === other.id &&
        session.number === other.number &&
        session.title === other.title &&
        session.phaseStatus === other.phaseStatus &&
        session.updatedAt === other.updatedAt &&
        session.pinnedAt === other.pinnedAt &&
        session.factoryId === other.factoryId
      );
    });
  return same(left.pinned, right.pinned) && same(left.recent, right.recent);
}

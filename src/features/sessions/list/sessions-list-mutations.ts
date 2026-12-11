import type {
  SessionListItem,
  SessionListQueryState,
  SessionListSortKey,
} from "@/features/sessions/types";

export const SESSION_LIST_SORT_OPTIONS: {
  key: SessionListSortKey;
  label: string;
}[] = [
  { key: "updated", label: "Recently updated" },
  { key: "oldest", label: "Oldest updated" },
  { key: "number", label: "Session number" },
];

const SESSION_LIST_HREF_PARAM_KEYS = ["stage", "q", "scope", "sort", "status", "cursor"] as const;

export function buildSessionsListHref(
  base: string,
  state: SessionListQueryState,
  preserveSearch?: string | URLSearchParams | null,
): string {
  const params = preserveSearch
    ? new URLSearchParams(
        typeof preserveSearch === "string" ? preserveSearch : preserveSearch.toString(),
      )
    : new URLSearchParams();
  for (const key of SESSION_LIST_HREF_PARAM_KEYS) {
    params.delete(key);
  }
  if (state.stageSlug) params.set("stage", state.stageSlug);
  if (state.query.trim()) params.set("q", state.query.trim());
  if (state.scope !== "active") params.set("scope", state.scope);
  if (state.sort !== "updated") params.set("sort", state.sort);
  if (state.status) params.set("status", state.status);
  if (state.cursor) params.set("cursor", state.cursor);
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

export function sessionsPaginationDirection(sort: SessionListSortKey): string {
  if (sort === "oldest") return "Newer updates";
  if (sort === "number") return "Lower session numbers";
  return "Older updates";
}

export type TitleOverride = {
  authoritativeTitle: string;
  authoritativeUpdatedAt: string;
  title: string;
};

export function resolveOptimisticTitle(
  session: Pick<SessionListItem, "title" | "updatedAt">,
  override: TitleOverride | null,
) {
  if (
    override &&
    override.authoritativeTitle === session.title &&
    override.authoritativeUpdatedAt === session.updatedAt
  ) {
    return override.title;
  }
  return session.title;
}

export type ArchiveOverride = {
  authoritativeArchivedAt: string | null;
  authoritativeUpdatedAt: string;
  archivedAt: string | null;
  phaseStatus: SessionListItem["phaseStatus"];
};

/** Prefer the override only while props still match the snapshot it was keyed to. */
export function resolveOptimisticArchive(
  session: Pick<SessionListItem, "archivedAt" | "phaseStatus" | "updatedAt">,
  override: ArchiveOverride | null,
): Pick<SessionListItem, "archivedAt" | "phaseStatus"> {
  if (
    override &&
    override.authoritativeArchivedAt === session.archivedAt &&
    override.authoritativeUpdatedAt === session.updatedAt
  ) {
    return {
      archivedAt: override.archivedAt,
      phaseStatus: override.phaseStatus,
    };
  }
  return {
    archivedAt: session.archivedAt,
    phaseStatus: session.phaseStatus,
  };
}

/**
 * Accept an archive mutation result only when it is at least as new as the
 * latest props, or props still match the snapshot the mutation started from.
 * Rejects stale responses after a concurrent rearchive/unarchive + refresh.
 */
export function shouldApplyArchiveResult(
  result: { updatedAt: string },
  latestSession: Pick<SessionListItem, "archivedAt" | "updatedAt">,
  archivedAtAtMutationStart: string | null,
) {
  return (
    result.updatedAt >= latestSession.updatedAt ||
    latestSession.archivedAt === archivedAtAtMutationStart
  );
}

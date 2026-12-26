import "server-only";

import { cookies } from "next/headers";
import { z } from "zod";

import {
  compareNewestBrowseKeys,
  readFactoryPages,
  type BrowseFactory,
} from "@/lib/factories/browse";
import {
  parseSessionListPreferencesCookie,
  sessionListPreferencesCookieName,
  shouldRestoreSessionListPreferences,
} from "@/features/sessions/list/sessions-list-preferences";
import type { WorkspaceSummary } from "@/lib/auth";
import { mapOnboardingResumeState } from "@/features/onboarding/flow";
import type { OnboardingResumeState } from "@/features/onboarding/resume";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { loadWorkspaceOnboardingRow } from "@/features/workspaces/workspace-layout-data";
import {
  parseSessionListQueryState,
  parseSessionListSort,
  type SessionListSearchParams,
} from "@/features/sessions/list/sessions-list-query-state";
import {
  type SessionFilterKey,
  type SessionListItem,
  type SessionListQueryState,
  type SessionListSortKey,
} from "@/features/sessions/types";
import { approximatePayloadSizeBytes, withServerTiming } from "@/lib/server-timing";

export type SessionListPageData = {
  /** Whether the viewer can finish workspace setup (owner/admin); members only view it. */
  canManageSetup?: boolean;
  factoriesByPipeline?: Record<string, BrowseFactory>;
  hasAnySession: boolean;
  hasMore: boolean;
  nextCursor: string | null;
  onboarding: OnboardingResumeState | null;
  queryState: SessionListQueryState;
  scopeFacets: SessionScopeFacets;
  sessions: SessionListItem[];
  stageFacets: SessionStageFacet[];
  totalCount: number;
  workspace: WorkspaceSummary;
};

export type SessionScopeFacets = Record<SessionFilterKey, number>;

export type SessionStageFacet = {
  count: number;
  name: string;
  position: number;
  slug: string;
};

type Cursor = {
  id: string;
  number?: number;
  sort: SessionListSortKey;
  updatedAt: string;
};
type SessionListRpcPayload = {
  hasAnySession?: boolean;
  hasMore?: boolean;
  scopeFacets?: Partial<SessionScopeFacets>;
  sessions?: SessionListItem[];
  stageFacets?: SessionStageFacet[];
};

const SESSION_LIST_PAGE_SIZE = 50;

function normalizeScopeFacets(facets: Partial<SessionScopeFacets> | undefined): SessionScopeFacets {
  return {
    active: facets?.active ?? 0,
    archived: facets?.archived ?? 0,
    all: facets?.all ?? 0,
  };
}

// The database reads these as uuid, timestamptz and integer and refuses anything else.
const cursorSchema = z.object({
  id: z.string().uuid(),
  number: z
    .number()
    .int()
    .nonnegative()
    .max(2 ** 31 - 1)
    .optional(),
  sort: z.string().catch("updated"),
  updatedAt: z.string().datetime({ offset: true }),
});

function decodeCursor(raw: string | null, sort: SessionListSortKey): Cursor | null {
  if (!raw) return null;

  try {
    const parsed = cursorSchema.parse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
    const cursorSort = parseSessionListSort(parsed.sort);
    // Drop cursors from a different sort so pagination never skips or loops.
    if (cursorSort !== sort) {
      return null;
    }
    return { ...parsed, sort: cursorSort };
  } catch {
    return null;
  }
}

function encodeCursor(
  row: Pick<SessionListItem, "id" | "number" | "updatedAt">,
  sort: SessionListSortKey,
) {
  return Buffer.from(
    JSON.stringify({
      id: row.id,
      number: row.number,
      sort,
      updatedAt: row.updatedAt,
    } satisfies Cursor),
  ).toString("base64url");
}

export async function loadSessionListPageData(
  workspaceSlug: string,
  searchParams: SessionListSearchParams,
  factories: readonly BrowseFactory[],
): Promise<SessionListPageData> {
  const urlQueryState = parseSessionListQueryState(searchParams);
  const cookieStore = await cookies();
  const stored =
    searchParams.factory === undefined
      ? parseSessionListPreferencesCookie(
          cookieStore.get(sessionListPreferencesCookieName(workspaceSlug))?.value,
        )
      : null;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (value !== undefined) search.set(key, Array.isArray(value) ? (value[0] ?? "") : value);
  }
  const restoredQueryState = shouldRestoreSessionListPreferences({
    queryState: urlQueryState,
    search,
    stored,
  })
    ? { ...urlQueryState, ...stored }
    : urlQueryState;
  const cursor = decodeCursor(restoredQueryState.cursor, restoredQueryState.sort);
  const queryState = cursor ? restoredQueryState : { ...restoredQueryState, cursor: null };

  return withServerTiming(
    "sessions.list",
    {
      cursor: cursor ? "present" : "none",
      hasQuery: queryState.query.trim().length > 0,
      scope: queryState.scope,
      sort: queryState.sort,
      stageSlug: queryState.stageSlug,
      workspaceSlug,
    },
    async (timing) => {
      const context = await timing.segment(
        "auth-workspace-context",
        () => loadAuthenticatedWorkspaceContext(workspaceSlug),
        (resolvedContext) => ({
          payloadBytes: approximatePayloadSizeBytes({
            workspace: resolvedContext.workspace,
          }),
          rows: 1,
        }),
      );

      const [onboardingRow, pages] = await Promise.all([
        timing.segment(
          "workspace-onboarding",
          () => loadWorkspaceOnboardingRow(workspaceSlug),
          (row) => ({ payloadBytes: approximatePayloadSizeBytes(row), rows: row ? 1 : 0 }),
        ),
        timing.segment(
          "sessions.list-rpc",
          () =>
            readFactoryPages(
              factories.map(({ id }) => id),
              async (factoryId) => {
                const { data, error } = await context.supabase.rpc("get_session_list_page", {
                  cursor_id: cursor?.id,
                  cursor_number: cursor?.number,
                  cursor_updated_at: cursor?.updatedAt,
                  page_limit: SESSION_LIST_PAGE_SIZE,
                  search_query: queryState.query.trim() || undefined,
                  session_scope: queryState.scope,
                  sort_key: queryState.sort,
                  stage_filter_slug: queryState.stageSlug ?? undefined,
                  ...(queryState.status ? { status_filter: queryState.status } : {}),
                  target_workspace_slug: workspaceSlug,
                  target_factory_id: factoryId,
                });
                if (error) throw error;
                return (data ?? {}) as SessionListRpcPayload;
              },
            ),
          (results) => ({
            payloadBytes: approximatePayloadSizeBytes(results),
            rows: results.reduce((total, page) => total + (page.sessions?.length ?? 0), 0),
          }),
        ),
      ]);

      const stageBySlug = new Map<string, SessionStageFacet>();
      const scopeFacets = normalizeScopeFacets(undefined);
      const factoriesByPipeline: SessionListPageData["factoriesByPipeline"] =
        searchParams.factory === "all" ? {} : undefined;
      const candidates = pages.flatMap((page, index) => {
        const counts = normalizeScopeFacets(page.scopeFacets);
        scopeFacets.active += counts.active;
        scopeFacets.archived += counts.archived;
        scopeFacets.all += counts.all;
        for (const facet of page.stageFacets ?? []) {
          const previous = stageBySlug.get(facet.slug);
          stageBySlug.set(facet.slug, {
            ...(previous?.count ? previous : facet),
            count: (previous?.count ?? 0) + facet.count,
          });
        }
        if (factoriesByPipeline) {
          const { id, name } = factories[index];
          for (const { pipelineId } of page.sessions ?? [])
            factoriesByPipeline[pipelineId] = { id, name };
        }
        return page.sessions ?? [];
      });
      if (pages.length > 1) {
        const query = queryState.query.trim();
        const exact = /^#?\d+$/.test(query) ? Number(query.replace(/^#/, "")) : null;
        candidates.sort((left, right) => {
          const rank = Number(right.number === exact) - Number(left.number === exact);
          if (rank) return rank;
          if (queryState.sort === "number")
            return (
              right.number - left.number || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0)
            );
          const newest = compareNewestBrowseKeys(
            left.updatedAt,
            left.id,
            right.updatedAt,
            right.id,
          );
          return queryState.sort === "oldest" ? -newest : newest;
        });
      }

      const sessions = candidates
        .slice(0, SESSION_LIST_PAGE_SIZE)
        .filter((session) => session.number > 0)
        .map((session) => ({
          ...session,
          repositoryFullName: session.repositoryFullName ?? null,
          latestRunStatus: session.latestRunStatus ?? null,
        }));
      const stageFacets =
        pages.length > 1
          ? [...stageBySlug.values()].sort(
              (left, right) =>
                Number(left.count === 0) - Number(right.count === 0) ||
                left.position - right.position ||
                left.name.localeCompare(right.name),
            )
          : (pages[0]?.stageFacets ?? []);
      const hasMore =
        candidates.length > SESSION_LIST_PAGE_SIZE || pages.some(({ hasMore }) => hasMore);
      const nextCursor =
        hasMore && sessions.length > 0 ? encodeCursor(sessions.at(-1)!, queryState.sort) : null;
      return {
        factoriesByPipeline,
        hasAnySession: pages.some(({ hasAnySession }) => hasAnySession),
        hasMore,
        nextCursor,
        canManageSetup: isWorkspaceOperator(context.currentMember),
        onboarding: mapOnboardingResumeState(onboardingRow),
        queryState,
        scopeFacets,
        sessions,
        stageFacets,
        totalCount: sessions.length,
        workspace: context.workspace,
      };
    },
  );
}

import "server-only";

import { notFound } from "next/navigation";

import type { BrowseFactory } from "@/lib/factories/browse";
import {
  loadWorkspaceRunCatalogPage,
  RunCatalogCursorError,
  RunCatalogWorkspaceUnavailableError,
  type WorkspaceRunCatalogItem,
  type WorkspaceRunCatalogPage,
} from "@/features/wallie/run-catalog";
import {
  RUN_CATALOG_MAX_PAGE_SIZE,
  type RunCatalogQuery,
} from "@/features/wallie/run-catalog-contracts";
import {
  loadRunPromptFilterLabel,
  loadRunSessionOptions,
  loadRunStageOptions,
  type RunSessionOption,
  type RunStageOption,
} from "@/features/wallie/runs-list-options";
import { parseRunsListQuery, type RunsListSearchParams } from "@/features/wallie/runs-list-state";
import { loadAuthenticatedWorkspaceContext } from "@/features/workspaces/authenticated-context";

export type RunsListState =
  | { kind: "ready"; page: WorkspaceRunCatalogPage }
  | { kind: "invalid-query" | "invalid-cursor" | "error" };

const IN_FLIGHT_STATUSES = ["running", "started", "queued"] as const;
type InFlightStatus = (typeof IN_FLIGHT_STATUSES)[number];

/**
 * Runs that have not finished, read per status with the page's other filters. Each read is one
 * catalog page of at most 50 rows; a read that hit that limit is marked so counts say "50+".
 */
export type RunsInFlight =
  | {
      kind: "ready";
      runs: WorkspaceRunCatalogItem[];
      truncated: Record<InFlightStatus, boolean>;
    }
  | { kind: "error" };

export type RunsListData = {
  workspaceId: string;
  workspaceSlug: string;
  query: RunCatalogQuery;
  state: RunsListState;
  sessionOption?: RunSessionOption | null;
  stages?: RunStageOption[] | null;
  promptFilterLabel?: string | null;
  factoryNames?: Record<string, string>;
  inFlight?: RunsInFlight;
};

export async function loadRunsListData(
  workspaceSlug: string,
  searchParams: RunsListSearchParams,
  factories: readonly BrowseFactory[],
  factoryId?: string,
): Promise<RunsListData> {
  const { supabase, workspace } = await loadAuthenticatedWorkspaceContext(workspaceSlug);
  const parsed = parseRunsListQuery(searchParams);
  const scope = { supabase, workspaceId: workspace.id, factoryId };
  const query = parsed.data ?? {};
  const [sessionOption, stages, promptFilterLabel] = await Promise.all([
    query.sessionId
      ? loadRunSessionOptions(scope, { sessionId: query.sessionId })
          .then(([option]) => option ?? null)
          .catch(() => null)
      : null,
    loadRunStageOptions(scope).catch(() => null),
    loadRunPromptFilterLabel(scope, query).catch(() => null),
  ]);
  const common = {
    workspaceId: workspace.id,
    workspaceSlug: workspace.slug,
    query,
    sessionOption,
    stages,
    promptFilterLabel,
    factoryNames: factoryId
      ? undefined
      : Object.fromEntries(factories.map(({ id, name }) => [id, name])),
  };
  if (!parsed.success) return { ...common, state: { kind: "invalid-query" } };
  const catalog = {
    ...scope,
    workspaceSlug: workspace.slug,
    browseFactoryIds: factories.map(({ id }) => id),
  };
  // In flight ignores the status filter and paging: it always describes what is unfinished now.
  const inFlightFilters = {
    ...parsed.data,
    status: undefined,
    cursor: undefined,
    limit: undefined,
  };
  const [result, inFlight] = await Promise.all([
    loadWorkspaceRunCatalogPage({ ...catalog, query: parsed.data }).then(
      (page) => ({ ok: true as const, page }),
      (error: unknown) => ({ ok: false as const, error }),
    ),
    Promise.all(
      IN_FLIGHT_STATUSES.map((status) =>
        loadWorkspaceRunCatalogPage({
          ...catalog,
          query: { ...inFlightFilters, status, limit: RUN_CATALOG_MAX_PAGE_SIZE },
        }),
      ),
    ).then(
      (pages): RunsInFlight => ({
        kind: "ready",
        runs: pages.flatMap((page) => page.runs),
        truncated: Object.fromEntries(
          IN_FLIGHT_STATUSES.map((status, index) => [status, Boolean(pages[index]?.nextCursor)]),
        ) as Record<InFlightStatus, boolean>,
      }),
      (): RunsInFlight => ({ kind: "error" }),
    ),
  ]);
  if (result.ok) return { ...common, inFlight, state: { kind: "ready", page: result.page } };
  if (result.error instanceof RunCatalogWorkspaceUnavailableError) notFound();
  return {
    ...common,
    state: { kind: result.error instanceof RunCatalogCursorError ? "invalid-cursor" : "error" },
  };
}

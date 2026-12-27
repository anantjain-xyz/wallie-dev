"use client";

import { useRouter, useSearchParams } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  createContext,
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useTransition,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { SlidersIcon } from "@/components/shared/icons/sliders-icon";
import { Button } from "@/components/ui/button";
import { FilterSelectTrigger, ClearFilters } from "@/components/ui/filter-controls";
import { GlassLens } from "@/components/ui/glass-lens";
import { Select, SelectContent, SelectItem } from "@/components/ui/select";
import { SELECT_FIT_CONTENT_CLASS } from "@/components/ui/select-popup";
import {
  sessionRejectedBrowseFilterLabel,
  sessionDisplayStatus,
  stoppedRunLabel,
  type SessionDisplayStatus,
} from "@/features/sessions/display-status";
import { TimeDisplay } from "@/components/shared/time-display";
import { CommandBar, PageHeader } from "@/components/ui/page-shell";
import { EmptyState } from "@/components/ui/page-sections";
import {
  STATUS_DEFINITIONS,
  sessionPhaseStatusValue,
  Status,
  type StatusValue,
} from "@/components/ui/status";
import { withFactoryQuery } from "@/features/factories/factory-selection";
import {
  parseBoardStatus,
  readBoardBrowseHistory,
  writeBoardBrowseHistory,
  type BoardBrowseChanges,
  type BoardBrowseStage,
} from "@/features/pipeline/board-browse-history";
import { pipelineLayout } from "@/features/pipeline/layout";
import { PipelineFactoryOverview } from "@/features/pipeline/pipeline-factory-overview";
import {
  createPipelineBoardState,
  knownPipelineCard,
  pipelineBoardReducer,
  pipelinePageLostRun,
  pipelineRecoveryNeedsFollowup,
  pipelineLaneKey,
  type LivePipelineCard,
  type PipelinePageChanges,
  type PipelineRecoveryChanges,
  type PipelineRunChange,
} from "@/features/pipeline/model";
import type {
  PipelineBoardLane,
  PipelineBoardState,
  PipelineDashboardCard,
  PipelineDashboardData,
  PipelineDashboardLanePage,
  PipelineDashboardPullRequest,
  PipelineStatusFilter,
} from "@/features/pipeline/types";
import { PIPELINE_SEARCH_MAX_LENGTH } from "@/features/pipeline/types";
import {
  SessionDetailLink,
  SessionDetailLinkPrefetchBoundary,
} from "@/features/sessions/components/session-detail-link";
import {
  SessionsSearchForm,
  useSessionsSearchDraft,
} from "@/features/sessions/components/sessions-search-form";
import { SessionsZeroState } from "@/features/sessions/components/sessions-zero-state";
import { SessionsViewTitle } from "@/features/sessions/components/sessions-view-navigation";
import {
  sessionInlineStatusClass,
  SessionsWorkbench,
} from "@/features/sessions/components/sessions-workbench";
import { useRealtimeRecovery } from "@/features/wallie/realtime-recovery-context";
import { RecoveryDeferredError } from "@/features/wallie/realtime-recovery";
import { type SessionPhaseStatus } from "@/features/sessions/types";
import { loginPath, workspaceBasePath, workspaceSessionDetailPath } from "@/lib/routes";
import { subscribeAuthenticatedChannel } from "@/lib/supabase/realtime-subscription";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";
import type { Database, Tables } from "@/lib/supabase/database.types";
import { isUnmodifiedPrimaryClick } from "@/lib/telemetry/interaction-rum";
import { cn } from "@/lib/utils";

type PipelinePageClientProps = {
  /** When false, skip Supabase realtime (fixtures / offline proof captures). */
  enableRealtime?: boolean;
  factorySelector?: ReactNode;
  initialData: PipelineDashboardData;
  initialNow?: string;
  initialStatus?: PipelineStatusFilter;
  viewerId?: string;
};

type PendingCardFocus = {
  cardId: string;
  focusableIndex: number;
  targetLaneKey: string;
};

type DashboardCardStatus = SessionDisplayStatus;
type LanePaginationState = "idle" | "loading" | "blocked";
type LaneSelection =
  | { key: string; origin: "default"; restored?: never }
  | (BoardBrowseStage & { restored?: true });
type StatusFilter = PipelineStatusFilter;

const CARD_FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const LANE_MIN_WIDTH_PX = 280;
const ISOLATED_RENDER_NOW = "1970-01-01T00:00:00.000Z";
const FILTER_REQUEST_DELAY_MS = 200;
const PipelineCardActivation = createContext<RefObject<AbortController | null> | null>(null);

const STATUS_FILTER_OPTIONS: { key: StatusFilter; label: string }[] = [
  { key: "all", label: "All statuses" },
  { key: "awaiting_review", label: STATUS_DEFINITIONS.awaiting_review.label },
  { key: "in_progress", label: STATUS_DEFINITIONS.in_progress.label },
  { key: "approved", label: STATUS_DEFINITIONS.approved.label },
  { key: "rejected", label: sessionRejectedBrowseFilterLabel },
  { key: "failed", label: STATUS_DEFINITIONS.failed.label },
];

const STATUS_SUMMARY_ORDER: DashboardCardStatus[] = [
  "canceled",
  "awaiting_review",
  "in_progress",
  "failed",
  "rejected",
  "approved",
];

export const pipelineDashboardCardStatus = sessionDisplayStatus;

function captureCardFocus(cardId: string, targetLaneKey: string): PendingCardFocus | null {
  const activeElement = document.activeElement;
  if (!(activeElement instanceof HTMLElement)) return null;

  const cardElement = activeElement.closest<HTMLElement>("[data-session-id]");
  if (!cardElement || cardElement.dataset.sessionId !== cardId) return null;

  const focusableElements = Array.from(
    cardElement.querySelectorAll<HTMLElement>(CARD_FOCUSABLE_SELECTOR),
  );
  const focusableIndex = focusableElements.indexOf(activeElement);
  return focusableIndex < 0 ? null : { cardId, focusableIndex, targetLaneKey };
}

type LaneVisibleCardsCacheEntry = {
  cardIds: string[];
  cards: Array<PipelineDashboardCard | undefined>;
  cardsById: Record<string, PipelineDashboardCard>;
  visibleCards: PipelineDashboardCard[];
};

function canReuseCachedLaneVisibleCards(
  cached: LaneVisibleCardsCacheEntry | undefined,
  lane: PipelineBoardLane,
  cardsById: Record<string, PipelineDashboardCard>,
): cached is LaneVisibleCardsCacheEntry {
  if (!cached) return false;
  if (cached.cardIds === lane.cardIds && cached.cardsById === cardsById) {
    return true;
  }
  if (cached.cardIds.length !== lane.cardIds.length) {
    return false;
  }
  for (let index = 0; index < lane.cardIds.length; index += 1) {
    const cardId = lane.cardIds[index]!;
    if (cached.cardIds[index] !== cardId || cached.cards[index] !== cardsById[cardId]) {
      return false;
    }
  }
  return true;
}

async function fetchPipelineLanePage(
  href: string,
  lane: PipelineBoardLane,
  {
    current,
    leaveUnavailableWorkspace,
    signal,
  }: {
    current: () => boolean;
    leaveUnavailableWorkspace: (status: number) => void;
    signal: AbortSignal;
  },
) {
  const response = await fetch(href, {
    body: JSON.stringify({
      cursor: lane.cursor,
      pipelineId: lane.pipeline.id,
      seenIds: lane.cardIds,
      stageId: lane.id,
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
    signal,
  });
  if (!current()) return;
  if ([401, 403].includes(response.status)) {
    leaveUnavailableWorkspace(response.status);
    return;
  }
  const payload = (await response.json()) as {
    code?: string;
    error?: string;
    lane?: PipelineDashboardLanePage;
  };
  if (!current()) return;
  if (!response.ok && payload.code === "workspace_unavailable") {
    leaveUnavailableWorkspace(response.status);
    return;
  }
  if (!response.ok || !payload.lane || pipelineLaneKey(payload.lane) !== pipelineLaneKey(lane)) {
    throw new Error(payload.error ?? "Failed to load more sessions.");
  }
  return payload.lane;
}

function summarizeLaneStatuses(
  cards: readonly PipelineDashboardCard[],
): { count: number; label: string; value: StatusValue }[] {
  const counts = new Map<DashboardCardStatus, number>();
  for (const card of cards) {
    const status = pipelineDashboardCardStatus(card);
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }

  return STATUS_SUMMARY_ORDER.flatMap((status) => {
    const count = counts.get(status) ?? 0;
    if (count === 0) return [];
    const value =
      status === "canceled" || status === "failed" ? status : sessionPhaseStatusValue(status);
    const label =
      status === "canceled"
        ? count === 1
          ? "stopped run"
          : "stopped runs"
        : STATUS_DEFINITIONS[value].label.toLowerCase();
    return [{ count, label, value }];
  });
}

export function formatLaneStateSummary(
  cards: readonly PipelineDashboardCard[],
  options?: { isPartial?: boolean; hasMore?: boolean },
) {
  const parts = summarizeLaneStatuses(cards).map(({ count, label }) => `${count} ${label}`);
  if (parts.length === 0) {
    return options?.hasMore
      ? "More sessions are available."
      : options?.isPartial
        ? "No sessions loaded"
        : "No unarchived sessions";
  }
  const summary = parts.join(" · ");
  return options?.isPartial ? `Loaded: ${summary}` : summary;
}

/**
 * Sessions awaiting review among a lane's loaded cards. While another page remains the count is a
 * lower bound: realtime updates change loaded cards without refetching the unloaded ones.
 */
export function laneReviewCount(
  cards: readonly PipelineDashboardCard[],
  hasMore: boolean,
): { accessibleLabel: string; label: string | null } {
  const count = cards.filter(
    (card) => pipelineDashboardCardStatus(card) === "awaiting_review",
  ).length;
  if (count === 0) return { accessibleLabel: "", label: hasMore ? null : "None to review" };
  return {
    accessibleLabel: `, ${count}${hasMore ? " or more" : ""} awaiting review`,
    label: `${count}${hasMore ? "+" : ""} to review`,
  };
}

export function PipelinePageClient({
  enableRealtime = true,
  factorySelector,
  initialData,
  initialNow,
  initialStatus = "all",
  viewerId,
}: PipelinePageClientProps) {
  const openingCard = useRef<AbortController | null>(null);
  return (
    <SessionDetailLinkPrefetchBoundary>
      <PipelineCardActivation.Provider value={openingCard}>
        <PipelinePageContent
          key={`${initialData.workspace.id}:${initialData.factoryId ?? "all"}:${viewerId ?? ""}`}
          enableRealtime={enableRealtime}
          factorySelector={factorySelector}
          initialData={initialData}
          initialNow={initialNow}
          initialStatus={initialStatus}
          viewerId={viewerId}
        />
      </PipelineCardActivation.Provider>
    </SessionDetailLinkPrefetchBoundary>
  );
}

function PipelinePageContent({
  enableRealtime = true,
  factorySelector,
  initialData,
  initialNow,
  initialStatus = "all",
  viewerId,
}: PipelinePageClientProps) {
  const router = useRouter();
  const routeSearch = useSearchParams();
  const { factoryId } = initialData;
  const boardHref = workspaceBasePath(initialData.workspace.slug);
  const boardFactory = factoryId ?? "all";
  const historyScope = useMemo(
    () => (viewerId ? { factory: boardFactory, pathname: boardHref, viewerId } : null),
    [boardFactory, boardHref, viewerId],
  );
  const historyEntryKey = useRef<string | undefined>(undefined);
  const saveBrowseHistory = useCallback(
    (changes: BoardBrowseChanges, mode?: "push" | "replace") => {
      if (historyScope)
        historyEntryKey.current = writeBoardBrowseHistory(historyScope, changes, mode);
    },
    [historyScope],
  );
  const dashboardHref = withFactoryQuery(
    `/api/workspaces/${initialData.workspace.id}/pipeline-dashboard`,
    factoryId,
  );
  const [accessLost, setAccessLost] = useState(false);
  const accessLostRef = useRef(false);
  const renderNow = initialNow ?? ISOLATED_RENDER_NOW;
  const [unfilteredBoard, dispatch] = useReducer(
    pipelineBoardReducer,
    initialData.lanes,
    createPipelineBoardState,
  );
  const firstLaneKey = initialData.lanes[0] ? pipelineLaneKey(initialData.lanes[0]) : "";
  const [laneSelection, setLaneSelection] = useState<LaneSelection>({
    key: firstLaneKey,
    origin: "default",
  });
  const activeLaneKey = laneSelection.key;
  const [loadingLaneKey, setLoadingLaneKey] = useState<string | null>(null);
  const [laneErrors, setLaneErrors] = useState<Record<string, string>>({});
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(initialStatus);
  const updateFilters = useCallback(
    (query: string, status: StatusFilter) => {
      if (query === searchQuery && status === statusFilter) return;
      setSearchQuery(query);
      setStatusFilter(status);
      setLaneSelection((selection) =>
        selection.restored ? { key: selection.key, origin: selection.origin } : selection,
      );
      saveBrowseHistory({ searchQuery: query, status }, "push");
    },
    [saveBrowseHistory, searchQuery, statusFilter],
  );

  useEffect(() => {
    if (!historyScope) return;
    const restore = (traversed: boolean) => {
      const entry = readBoardBrowseHistory(historyScope);
      if (!entry || (!traversed && entry.entryKey && entry.entryKey === historyEntryKey.current))
        return;
      historyEntryKey.current = entry.entryKey;
      setSearchQuery(entry.searchQuery);
      setStatusFilter(entry.status);
      setLaneSelection(
        entry.stage ? { ...entry.stage, restored: true } : { key: firstLaneKey, origin: "default" },
      );
    };
    const restoreOnNavigation = () => restore(true);
    restore(false);
    window.addEventListener("popstate", restoreOnNavigation);
    window.addEventListener("pageshow", restoreOnNavigation);
    return () => {
      window.removeEventListener("popstate", restoreOnNavigation);
      window.removeEventListener("pageshow", restoreOnNavigation);
    };
  }, [firstLaneKey, historyScope, routeSearch]);

  useEffect(() => {
    if (laneSelection.origin === "default" || laneSelection.restored) return;
    const { key, origin } = laneSelection;
    saveBrowseHistory({ stage: key ? { key, origin } : undefined });
  }, [laneSelection, saveBrowseHistory]);

  function selectStage(key: string) {
    setLaneSelection({ key, origin: "manual" });
  }

  const trimmedSearchQuery = searchQuery.trim();
  const filtersActive = trimmedSearchQuery.length > 0 || statusFilter !== "all";
  const filterHref = useMemo(() => {
    if (!filtersActive) return null;
    const params = new URLSearchParams();
    if (factoryId) params.set("factory", factoryId);
    if (trimmedSearchQuery) params.set("q", trimmedSearchQuery);
    if (statusFilter !== "all") params.set("status", statusFilter);
    return `/api/workspaces/${initialData.workspace.id}/pipeline-dashboard?${params}`;
  }, [factoryId, filtersActive, initialData.workspace.id, statusFilter, trimmedSearchQuery]);
  const filterHrefRef = useRef(filterHref);
  filterHrefRef.current = filterHref;
  const [filterResult, setFilterResult] = useState<{
    href: string;
    revision: number;
    board: PipelineBoardState;
  }>();
  const [filterError, setFilterError] = useState<{ href: string; revision: number }>();
  const [filterRevision, invalidateFilters] = useReducer((revision: number) => revision + 1, 0);
  const filterRevisionRef = useRef(filterRevision);
  filterRevisionRef.current = filterRevision;
  const matchingFilterResult = filterResult?.href === filterHref ? filterResult : undefined;
  const matchingFilterError = filterError?.href === filterHref ? filterError : undefined;
  const filteredBoard = matchingFilterResult?.board;
  const hasMatchingFilter = Boolean(filteredBoard);
  const settledFilterRevision = matchingFilterError?.revision ?? matchingFilterResult?.revision;
  const filterRefreshPending = !!filterHref && settledFilterRevision !== filterRevision;
  const filtersPending = filterRefreshPending && !filteredBoard;
  const filterFailed = !!matchingFilterError && !filterRefreshPending;
  const filterPagingBlocked = filterRefreshPending || filterFailed;
  const displayedFilterResult = filterHref ? filterResult : undefined;
  const board = displayedFilterResult?.board ?? unfilteredBoard;
  const [hasObservedSession, setHasObservedSession] = useState(false);
  const [recoveredFactories, setRecoveredFactories] = useState<{
    initial: PipelineDashboardData["overviewFactories"];
    value: PipelineDashboardData["overviewFactories"];
  } | null>(null);
  const overviewFactories =
    recoveredFactories?.initial === initialData.overviewFactories && recoveredFactories
      ? recoveredFactories.value
      : initialData.overviewFactories;
  const overviewReads = useRef({ started: 0, applied: 0 });
  const applyOverviewFactories = useCallback(
    (factories: PipelineDashboardData["overviewFactories"], request: number) => {
      if (!factories || request <= overviewReads.current.applied) return;
      overviewReads.current.applied = request;
      const initial = initialData.overviewFactories;
      const changed = JSON.stringify(factories) !== JSON.stringify(initial);
      setRecoveredFactories(changed ? { initial, value: factories } : null);
      if (changed) router.refresh();
    },
    [initialData.overviewFactories, router],
  );
  const [recoveredOnboarding, setRecoveredOnboarding] = useState<{
    initial: PipelineDashboardData["onboarding"];
    value: PipelineDashboardData["onboarding"];
  } | null>(null);
  const onboarding =
    recoveredOnboarding?.initial === initialData.onboarding
      ? recoveredOnboarding.value
      : initialData.onboarding;
  const boardRef = useRef<PipelineBoardState>(unfilteredBoard);
  const visibleBoardRef = useRef<PipelineBoardState>(board);
  const initialLanesRef = useRef(initialData.lanes);
  const invalidatedCardIds = useRef(new Set<string>());
  const removedCards = useRef(new Map<string, string | null>());
  const loadingLaneKeyRef = useRef<string | null>(null);
  const pendingCardFocus = useRef<PendingCardFocus | null>(null);
  const { recovery } = useRealtimeRecovery();
  const sessionRevision = useRef(0);
  const pageController = useRef<AbortController | null>(null);
  const pageChanges = useRef<PipelinePageChanges | null>(null);
  const supabaseConfig = useSupabasePublicConfig();
  boardRef.current = unfilteredBoard;
  visibleBoardRef.current = board;
  const [refreshRequestPending, setRefreshPending] = useState(false);
  const [refreshRenderPending, startRefresh] = useTransition();
  const refreshPending = refreshRequestPending || refreshRenderPending;
  const refreshInFlight = useRef(false);
  const refreshGeneration = useRef(0);
  const recoveryChanges = useRef<PipelineRecoveryChanges | null>(null);
  // The last status seen in realtime for each run, by run ID.
  const liveRunStatuses = useRef(new Map<string, string>());
  const leaveUnavailableWorkspace = useCallback(
    (status: number) => {
      if (accessLostRef.current) return;
      accessLostRef.current = true;
      pageController.current?.abort();
      setAccessLost(true);
      router.replace(
        status === 401 ? loginPath(workspaceBasePath(initialData.workspace.slug)) : "/",
      );
    },
    [initialData.workspace.slug, router],
  );
  const handleBoardAccessLoss = useCallback(
    async (response: Response, current: () => boolean) => {
      if (![401, 403, 404, 409].includes(response.status)) return false;
      const reason = await response.json().catch(() => null);
      if (!current() || accessLostRef.current) return true;
      if (reason?.code === "factory_unavailable") {
        accessLostRef.current = true;
        pageController.current?.abort();
        setAccessLost(true);
        router.refresh();
      } else {
        leaveUnavailableWorkspace(response.status);
      }
      return true;
    },
    [leaveUnavailableWorkspace, router],
  );
  useEffect(() => {
    pageController.current?.abort();
    pageController.current = null;
    pageChanges.current = null;
    loadingLaneKeyRef.current = null;
    setLoadingLaneKey(null);
    setLaneErrors({});
    setFilterError(undefined);
    if (!filterHref) setFilterResult(undefined);
  }, [filterHref]);

  useEffect(() => {
    if (!filterHref || !filterRefreshPending || accessLost || loadingLaneKey) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(
      async () => {
        const current = () =>
          !signal.aborted && !accessLostRef.current && filterHrefRef.current === filterHref;
        const requestRevision = filterRevisionRef.current;
        if (!current() || loadingLaneKeyRef.current || requestRevision === settledFilterRevision)
          return;
        const previous =
          hasMatchingFilter && visibleBoardRef.current !== boardRef.current
            ? visibleBoardRef.current
            : null;
        const overviewRequest = ++overviewReads.current.started;
        try {
          const response = await fetch(filterHref, { cache: "no-store", signal });
          if (!current()) return;
          if (await handleBoardAccessLoss(response, current)) return;
          if (!response.ok) throw new Error("Failed to filter the Pipeline.");
          const snapshot = (await response.json()) as Pick<
            PipelineDashboardData,
            "lanes" | "overviewFactories"
          >;
          if (!current()) return;
          applyOverviewFactories(snapshot.overviewFactories, overviewRequest);
          let nextBoard = createPipelineBoardState(snapshot.lanes);
          const previousDepths = new Map<string, number>(
            previous?.lanes.map((lane) => [pipelineLaneKey(lane), lane.cardIds.length]),
          );
          for (let index = 0; index < nextBoard.lanes.length; index++) {
            let lane = nextBoard.lanes[index]!;
            const depth = previousDepths.get(pipelineLaneKey(lane)) ?? 0;
            while (lane.cursor && lane.cardIds.length < depth) {
              const page = await fetchPipelineLanePage(filterHref, lane, {
                current,
                leaveUnavailableWorkspace,
                signal,
              });
              if (!page || !current()) return;
              nextBoard = pipelineBoardReducer(nextBoard, { page, type: "append-page" });
              const nextLane = nextBoard.lanes[index]!;
              if (nextLane.cardIds.length <= lane.cardIds.length) break;
              lane = nextLane;
            }
          }
          const match = nextBoard.lanes.find((lane) => lane.totalCount > 0);
          if (!previous && match) {
            setLaneSelection((selection) => {
              const preferred = selection.origin === "manual" || selection.restored;
              return nextBoard.lanes.some(
                (lane) =>
                  pipelineLaneKey(lane) === selection.key && (lane.totalCount > 0 || preferred),
              )
                ? selection
                : { key: pipelineLaneKey(match), origin: "automatic" };
            });
          }
          setFilterResult({ href: filterHref, revision: requestRevision, board: nextBoard });
          setFilterError(undefined);
        } catch {
          if (current()) {
            // The change behind this read is still not shown, so the next run update reads again.
            liveRunStatuses.current.clear();
            setFilterError({ href: filterHref, revision: requestRevision });
          }
        }
      },
      hasMatchingFilter ? FILTER_REQUEST_DELAY_MS : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    accessLost,
    applyOverviewFactories,
    filterHref,
    filterRefreshPending,
    hasMatchingFilter,
    handleBoardAccessLoss,
    leaveUnavailableWorkspace,
    loadingLaneKey,
    settledFilterRevision,
  ]);

  const refreshBoard = useCallback(
    async (signal: AbortSignal) => {
      if (accessLostRef.current) return;
      if (refreshInFlight.current || loadingLaneKeyRef.current) throw new RecoveryDeferredError();
      refreshInFlight.current = true;
      setRefreshPending(true);
      const generation = ++refreshGeneration.current;
      const overviewRequest = ++overviewReads.current.started;
      const changes: PipelineRecoveryChanges = {
        sessions: new Map(),
        insertedSessionIds: new Set(),
        runs: new Map(),
        pullRequests: new Map(),
      };
      recoveryChanges.current = changes;
      // Changes can have been missed before this read, so no status seen earlier is proof of "unchanged".
      liveRunStatuses.current.clear();
      try {
        const response = await fetch(dashboardHref, { cache: "no-store", signal });
        if (signal.aborted || generation !== refreshGeneration.current) return;
        if (
          await handleBoardAccessLoss(
            response,
            () => !signal.aborted && generation === refreshGeneration.current,
          )
        )
          return;
        if (!response.ok) throw new Error("Failed to refresh pipeline.");
        const snapshot = (await response.json()) as Pick<
          PipelineDashboardData,
          "lanes" | "hasAnySession" | "onboarding" | "overviewFactories"
        >;
        if (signal.aborted || generation !== refreshGeneration.current || accessLostRef.current)
          return;
        const focusTargetLaneKey = pendingCardFocus.current?.targetLaneKey;
        startRefresh(() => {
          if (focusTargetLaneKey)
            setLaneSelection({ key: focusTargetLaneKey, origin: "automatic" });
          dispatch({ lanes: snapshot.lanes, changes, type: "recover" });
        });
        if (snapshot.hasAnySession) setHasObservedSession(true);
        if (filterHrefRef.current) invalidateFilters();
        if ("onboarding" in snapshot)
          setRecoveredOnboarding({ initial: initialData.onboarding, value: snapshot.onboarding });
        applyOverviewFactories(snapshot.overviewFactories, overviewRequest);
        invalidatedCardIds.current.clear();
        if (pipelineRecoveryNeedsFollowup(snapshot.lanes, changes)) recovery.invalidate();
      } finally {
        if (recoveryChanges.current === changes && generation === refreshGeneration.current) {
          recoveryChanges.current = null;
          refreshInFlight.current = false;
          setRefreshPending(false);
        }
      }
    },
    [
      applyOverviewFactories,
      dashboardHref,
      handleBoardAccessLoss,
      initialData.onboarding,
      recovery,
      startRefresh,
    ],
  );

  useEffect(() => {
    if (initialLanesRef.current === initialData.lanes) return;
    initialLanesRef.current = initialData.lanes;
    if (filterHrefRef.current) invalidateFilters();
    const invalidated = new Set(invalidatedCardIds.current);
    const removed = new Map(removedCards.current);
    startTransition(() => {
      dispatch({
        invalidatedCardIds: invalidated,
        lanes: initialData.lanes,
        removedCards: removed,
        type: "reconcile",
      });
    });
    invalidatedCardIds.current.clear();
  }, [initialData.lanes]);

  useEffect(
    () => () => {
      // The controller's batch signal can outlive this registration. Fence every
      // response when this workspace instance unmounts, including StrictMode.
      refreshGeneration.current += 1;
      refreshInFlight.current = false;
      recoveryChanges.current = null;
      pageController.current?.abort();
    },
    [],
  );

  useEffect(() => {
    if (board.lanes.some((lane) => pipelineLaneKey(lane) === activeLaneKey)) return;
    const key = board.lanes[0] ? pipelineLaneKey(board.lanes[0]) : "";
    if (key !== activeLaneKey) setLaneSelection({ key, origin: "automatic" });
  }, [activeLaneKey, board.lanes]);

  useEffect(() => {
    const pending = pendingCardFocus.current;
    if (!pending) return;

    const cardElement = document.querySelector<HTMLElement>(
      `[data-session-id="${pending.cardId}"]`,
    );
    const focusables = cardElement
      ? Array.from(cardElement.querySelectorAll<HTMLElement>(CARD_FOCUSABLE_SELECTOR))
      : [];
    const focusTarget = focusables[pending.focusableIndex] ?? focusables[0];
    if (focusTarget) {
      focusTarget.focus({ preventScroll: true });
      pendingCardFocus.current = null;
      return;
    }

    if (!board.cardsById[pending.cardId]) {
      const mobileStageTab = document.querySelector<HTMLElement>(
        `[data-pipeline-stage-tab="${pending.targetLaneKey}"]`,
      );
      if (mobileStageTab?.offsetParent) {
        mobileStageTab.focus({ preventScroll: true });
      }
    }
    pendingCardFocus.current = null;
  }, [board]);

  useEffect(() => {
    if (!enableRealtime || accessLost) return;
    const prRequests = new Map<string, number>();
    async function refreshSessionPullRequests(
      supabase: SupabaseClient<Database>,
      sessionId: string,
      isCurrent: () => boolean,
    ) {
      const requestId = (prRequests.get(sessionId) ?? 0) + 1;
      prRequests.set(sessionId, requestId);
      const startedAtGeneration = refreshGeneration.current;
      const { data, error } = await supabase
        .from("session_pull_requests")
        .select(
          "id, pull_request_number, pull_request_url, github_repository_id, github_repositories(factory_id), sessions(factory_id)",
        )
        .eq("workspace_id", initialData.workspace.id)
        .eq("session_id", sessionId)
        .not("pull_request_url", "is", null)
        .order("created_at", { ascending: false });

      if (
        !isCurrent() ||
        prRequests.get(sessionId) !== requestId ||
        startedAtGeneration !== refreshGeneration.current
      )
        return;
      if (error) {
        recovery.invalidate();
        return;
      }

      const pullRequests: PipelineDashboardPullRequest[] = (data ?? [])
        .filter(
          (row) =>
            !row.github_repository_id ||
            (row.github_repositories &&
              row.sessions?.factory_id === row.github_repositories.factory_id),
        )
        .map((row) => ({
          id: row.id,
          pullRequestNumber: row.pull_request_number,
          pullRequestUrl: row.pull_request_url,
        }));

      recoveryChanges.current?.pullRequests.set(sessionId, pullRequests);
      pageChanges.current?.pullRequests.set(sessionId, pullRequests);
      dispatch({ pullRequests, sessionId, type: "update-pull-requests" });
    }

    return recovery.register({
      key: `pipeline:${initialData.workspace.id}${factoryId ? `:${factoryId}` : ""}`,
      role: "page",
      required: true,
      refresh: refreshBoard,
      subscribe: (onStatus, isCurrent) => {
        let cancelled = false;
        let unsubscribe: (() => void) | undefined;
        void import("@/lib/supabase/browser")
          .then(({ createSupabaseBrowserClient }) => {
            if (cancelled || !isCurrent()) return;
            const supabase = createSupabaseBrowserClient(supabaseConfig);
            const channel = supabase
              .channel(`sessions:${initialData.workspace.id}${factoryId ? `:${factoryId}` : ""}`)
              .on(
                "postgres_changes",
                {
                  event: "*",
                  filter: factoryId
                    ? `factory_id=eq.${factoryId}`
                    : `workspace_id=eq.${initialData.workspace.id}`,
                  schema: "public",
                  table: "sessions",
                },
                (payload) => {
                  if (!isCurrent()) return;
                  if (filterHrefRef.current) invalidateFilters();
                  if (payload.eventType === "DELETE") {
                    const oldId = (payload.old as { id?: string } | null)?.id;
                    if (oldId) {
                      if (
                        !boardRef.current.cardsById[oldId] &&
                        !boardRef.current.offPageCardLaneKeys[oldId]
                      ) {
                        if (factoryId) return;
                        recovery.invalidate();
                      }
                      sessionRevision.current += 1;
                      recoveryChanges.current?.sessions.set(oldId, null);
                      removedCards.current.set(oldId, null);
                      dispatch({ cardId: oldId, type: "remove" });
                    }
                    return;
                  }

                  const row = payload.new as Tables<"sessions">;
                  if (factoryId && row.factory_id !== factoryId) return;
                  sessionRevision.current += 1;
                  setHasObservedSession(true);
                  if (row.archived_at) {
                    if (
                      !boardRef.current.cardsById[row.id] &&
                      !boardRef.current.offPageCardLaneKeys[row.id]
                    )
                      recovery.invalidate();
                    recoveryChanges.current?.sessions.set(row.id, null);
                    removedCards.current.set(row.id, row.updated_at);
                    dispatch({ cardId: row.id, type: "remove" });
                    return;
                  }

                  removedCards.current.delete(row.id);
                  const currentBoard = boardRef.current;
                  const existing = knownPipelineCard(currentBoard, row.id);
                  const next: LivePipelineCard = {
                    createdAt: row.created_at,
                    currentStageId: row.current_stage_id,
                    id: row.id,
                    latestRunId: existing?.latestRunId ?? null,
                    latestRunStatus: existing?.latestRunStatus ?? null,
                    linearIssueId: row.linear_issue_id,
                    linearIssueUrl: row.linear_issue_url,
                    number: row.number,
                    phaseStatus: row.phase_status as SessionPhaseStatus,
                    pipelineId: row.pipeline_id,
                    rejectionCount: row.rejection_count,
                    pullRequests: existing?.pullRequests ?? [],
                    // An event can omit an unchanged title; the reducer then keeps the loaded one.
                    title: row.title ?? recoveryChanges.current?.sessions.get(row.id)?.title,
                    updatedAt: row.updated_at,
                    workspaceId: row.workspace_id,
                  };
                  recoveryChanges.current?.sessions.set(next.id, next);
                  if (payload.eventType === "INSERT")
                    recoveryChanges.current?.insertedSessionIds.add(next.id);
                  const hasTargetLane = currentBoard.lanes.some(
                    (lane) =>
                      lane.pipeline.id === next.pipelineId && lane.id === next.currentStageId,
                  );
                  const targetLaneKey = `${next.pipelineId}:${next.currentStageId}`;
                  const focus = captureCardFocus(next.id, targetLaneKey);
                  if (focus) pendingCardFocus.current = focus;

                  if (
                    !existing &&
                    !currentBoard.offPageCardLaneKeys[next.id] &&
                    payload.eventType !== "INSERT"
                  ) {
                    recovery.invalidate();
                  }
                  if (!hasTargetLane) {
                    invalidatedCardIds.current.add(next.id);
                    recovery.invalidate();
                    return;
                  }

                  const moved =
                    !!existing &&
                    (existing.pipelineId !== next.pipelineId ||
                      existing.currentStageId !== next.currentStageId);
                  if (moved) {
                    startTransition(() => {
                      if (focus)
                        setLaneSelection({ key: focus.targetLaneKey, origin: "automatic" });
                      dispatch({
                        card: next,
                        isInsert: payload.eventType === "INSERT",
                        type: "upsert",
                      });
                    });
                    return;
                  }

                  dispatch({
                    card: next,
                    isInsert: payload.eventType === "INSERT",
                    type: "upsert",
                  });
                },
              )
              .on(
                "postgres_changes",
                {
                  event: "*",
                  filter: `workspace_id=eq.${initialData.workspace.id}`,
                  schema: "public",
                  table: "agent_runs",
                },
                (payload) => {
                  if (!isCurrent()) return;
                  if (payload.eventType === "DELETE") {
                    if (filterHrefRef.current) invalidateFilters();
                    const deletedRun = payload.old as { id?: string; session_id?: string } | null;
                    if (deletedRun?.id) {
                      liveRunStatuses.current.delete(deletedRun.id);
                      pageChanges.current?.deletedRunIds.add(deletedRun.id);
                    }
                    const card = deletedRun?.session_id
                      ? knownPipelineCard(boardRef.current, deletedRun.session_id)
                      : null;
                    if (card?.latestRunId === deletedRun?.id) recovery.invalidate();
                    return;
                  }

                  const run = payload.new as Pick<
                    Tables<"agent_runs">,
                    "id" | "session_id" | "status"
                  >;
                  // Each agent event updates its run's activity time. A filtered board matches and
                  // shows only the run's status, so other updates do not reload it.
                  const changed =
                    payload.eventType === "INSERT" ||
                    liveRunStatuses.current.get(run.id) !== run.status;
                  liveRunStatuses.current.set(run.id, run.status);
                  if (filterHrefRef.current && changed) invalidateFilters();
                  const priorRun = recoveryChanges.current?.runs.get(run.session_id);
                  recoveryChanges.current?.runs.set(run.session_id, {
                    runId: run.id,
                    runStatus: run.status,
                    isInsert:
                      payload.eventType === "INSERT" ||
                      (priorRun?.runId === run.id && priorRun.isInsert),
                  });
                  const change: PipelineRunChange = {
                    isInsert: payload.eventType === "INSERT",
                    runId: run.id,
                    runStatus: run.status,
                    sessionId: run.session_id,
                  };
                  pageChanges.current?.runs.push(change);
                  dispatch({ ...change, type: "update-run" });
                },
              )
              .on(
                "postgres_changes",
                {
                  event: "*",
                  filter: `workspace_id=eq.${initialData.workspace.id}`,
                  schema: "public",
                  table: "session_pull_requests",
                },
                (payload) => {
                  if (!isCurrent()) return;
                  if (filterHrefRef.current) invalidateFilters();
                  const row =
                    payload.eventType === "DELETE"
                      ? (payload.old as { session_id?: string } | null)
                      : (payload.new as { session_id?: string } | null);
                  if (row?.session_id)
                    void refreshSessionPullRequests(supabase, row.session_id, isCurrent);
                },
              );
            unsubscribe = subscribeAuthenticatedChannel(supabase, channel, onStatus);
          })
          .catch((error: unknown) => {
            if (!cancelled && isCurrent()) onStatus("CHANNEL_ERROR", error);
          });
        return () => {
          cancelled = true;
          unsubscribe?.();
        };
      },
    });
  }, [
    accessLost,
    enableRealtime,
    factoryId,
    initialData.workspace.id,
    recovery,
    refreshBoard,
    supabaseConfig,
  ]);

  const loadMore = useCallback(
    async (requestedLaneKey: string) => {
      if (
        accessLostRef.current ||
        filterPagingBlocked ||
        loadingLaneKeyRef.current ||
        refreshInFlight.current ||
        refreshPending
      )
        return;
      const lane = visibleBoardRef.current.lanes.find(
        (candidate) => pipelineLaneKey(candidate) === requestedLaneKey,
      );
      if (!lane?.cursor) return;

      const controller = new AbortController();
      const { signal } = controller;
      const current = () => !signal.aborted && filterHrefRef.current === filterHref;
      pageController.current = controller;
      const revision = sessionRevision.current;
      const changes: PipelinePageChanges = {
        deletedRunIds: new Set(),
        pullRequests: new Map(),
        runs: [],
      };
      pageChanges.current = changes;
      loadingLaneKeyRef.current = requestedLaneKey;
      setLoadingLaneKey(requestedLaneKey);
      setLaneErrors((current) => ({ ...current, [requestedLaneKey]: "" }));

      try {
        const page = await fetchPipelineLanePage(filterHref ?? dashboardHref, lane, {
          current,
          leaveUnavailableWorkspace,
          signal,
        });
        if (!page || !current()) return;
        // A bounded page cannot reconstruct counts/ownership changed mid-read.
        // Reject that snapshot instead of resurrecting deleted or moved cards.
        // Run and pull request changes affect neither, so they are applied to the page's cards.
        if (sessionRevision.current !== revision || pipelinePageLostRun(page, changes)) {
          recovery.invalidate();
          return;
        }
        if (filterHref) {
          setFilterResult((current) =>
            current?.href === filterHref && current.board
              ? {
                  ...current,
                  board: pipelineBoardReducer(current.board, {
                    changes,
                    page,
                    type: "append-page",
                  }),
                }
              : current,
          );
        } else {
          dispatch({ changes, page, type: "append-page" });
        }
      } catch (error) {
        if (!current()) return;
        setLaneErrors((current) => ({
          ...current,
          [requestedLaneKey]:
            error instanceof Error ? error.message : "Failed to load more sessions.",
        }));
      } finally {
        if (pageController.current === controller) {
          pageController.current = null;
          pageChanges.current = null;
          loadingLaneKeyRef.current = null;
          if (!controller.signal.aborted) setLoadingLaneKey(null);
        }
      }
    },
    [
      dashboardHref,
      filterHref,
      filterPagingBlocked,
      leaveUnavailableWorkspace,
      recovery,
      refreshPending,
    ],
  );

  const hasActiveSessions = unfilteredBoard.lanes.some((lane) => lane.totalCount > 0);
  const showBoard = hasActiveSessions || filtersActive;
  const hasEverHadSession = initialData.hasAnySession || hasObservedSession;
  const aggregate = initialData.aggregateFactories === true;
  const overviewFactoryIds = useMemo(
    () => new Set(overviewFactories?.map(({ id }) => id)),
    [overviewFactories],
  );
  const matchCount = filteredBoard?.lanes.reduce(
    (total, lane) =>
      !aggregate || (lane.factory && overviewFactoryIds.has(lane.factory.id))
        ? total + lane.totalCount
        : total,
    0,
  );
  const displayedFiltersActive = Boolean(displayedFilterResult);
  const stageCount = Math.max(board.lanes.length, 1);
  const laneKeys = board.lanes.map((lane) => pipelineLaneKey(lane));
  const visibleCardsCacheRef = useRef<Map<string, LaneVisibleCardsCacheEntry>>(new Map());
  const visibleCardsByLane = useMemo(() => {
    const nextCache = new Map<string, LaneVisibleCardsCacheEntry>();
    for (const lane of board.lanes) {
      const key = pipelineLaneKey(lane);
      const cached = visibleCardsCacheRef.current.get(key);
      if (canReuseCachedLaneVisibleCards(cached, lane, board.cardsById)) {
        nextCache.set(key, {
          ...cached,
          cardIds: lane.cardIds,
          cardsById: board.cardsById,
        });
        continue;
      }

      const cards = lane.cardIds.map((cardId) => board.cardsById[cardId]);
      const visibleCards = cards.filter((card): card is PipelineDashboardCard => Boolean(card));
      nextCache.set(key, {
        cardIds: lane.cardIds,
        cards,
        cardsById: board.cardsById,
        visibleCards,
      });
    }
    return nextCache;
  }, [board.cardsById, board.lanes]);

  useEffect(() => {
    visibleCardsCacheRef.current = visibleCardsByLane;
  }, [visibleCardsByLane]);

  function handleStageTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    if (!(event.target instanceof Element)) return;

    const tab = event.target.closest<HTMLElement>('[role="tab"]');
    if (!tab || !event.currentTarget.contains(tab)) return;

    event.preventDefault();
    const currentKey = tab.dataset.pipelineStageTab ?? activeLaneKey;
    const currentIndex = laneKeys.indexOf(currentKey);
    if (currentIndex < 0) return;

    let nextIndex = currentIndex;
    if (event.key === "ArrowRight") nextIndex = Math.min(currentIndex + 1, laneKeys.length - 1);
    if (event.key === "ArrowLeft") nextIndex = Math.max(currentIndex - 1, 0);
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = laneKeys.length - 1;

    const nextKey = laneKeys[nextIndex];
    if (!nextKey || nextKey === currentKey) return;

    selectStage(nextKey);
    event.currentTarget
      .querySelector<HTMLElement>(`[data-pipeline-stage-tab="${nextKey}"]`)
      ?.focus({ preventScroll: true });
  }

  function revealFocusedStage(event: FocusEvent<HTMLDivElement>) {
    const strip = event.currentTarget;
    if (!(event.target instanceof HTMLElement) || event.target.role !== "tab") return;
    const tab = event.target.getBoundingClientRect();
    const viewport = strip.getBoundingClientRect();
    if (tab.left < viewport.left) strip.scrollLeft += tab.left - viewport.left;
    else if (tab.right > viewport.right) strip.scrollLeft += tab.right - viewport.right;
  }

  if (accessLost) return null;

  function paginationState(key: string): LanePaginationState {
    if (refreshPending || filterRefreshPending || loadingLaneKey === key) return "loading";
    return filterFailed ? "blocked" : "idle";
  }

  const Page = aggregate ? SessionsWorkbench : "div";
  return (
    <Page
      className={
        aggregate ? "pt-5 sm:pt-10" : showBoard ? pipelineLayout.page : pipelineLayout.emptyPage
      }
    >
      <div className={!aggregate && showBoard ? pipelineLayout.controlsArea : undefined}>
        <PageHeader
          actions={factorySelector}
          actionsRightOnDesktop
          className={aggregate || showBoard ? pipelineLayout.header : undefined}
          title={
            <SessionsViewTitle
              factory={boardFactory}
              status={statusFilter === "all" ? undefined : statusFilter}
              view="board"
              workspaceSlug={initialData.workspace.slug}
            />
          }
          titleAsChild
        />

        {showBoard || aggregate ? (
          <PipelineFilters
            matchCount={matchCount}
            pending={filtersPending}
            searchQuery={searchQuery}
            statusFilter={statusFilter}
            updateFilters={updateFilters}
          />
        ) : null}
        {filterFailed ? (
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <p className="text-sm text-danger" role="alert">
              {filteredBoard
                ? "Couldn’t refresh matching sessions."
                : "Couldn’t apply filters. Showing previous results."}
            </p>
            <Button className="ui-button" onClick={() => invalidateFilters()} type="button">
              Try again
            </Button>
          </div>
        ) : null}
      </div>

      {aggregate ? (
        <PipelineFactoryOverview
          busy={filtersPending}
          factories={overviewFactories ?? []}
          filtersActive={displayedFiltersActive}
          lanes={board.lanes}
          renderStage={(lane) => {
            const key = pipelineLaneKey(lane);
            return (
              <>
                <div className="divide-y divide-border">
                  <PipelineLaneCards
                    cards={visibleCardsByLane.get(key)?.visibleCards ?? []}
                    initialNow={renderNow}
                    overview
                    workspaceSlug={initialData.workspace.slug}
                  />
                </div>
                {lane.cursor || laneErrors[key] ? (
                  <div className="border-t border-border">
                    <PipelineLanePagination
                      cursor={lane.cursor}
                      error={laneErrors[key]}
                      laneKey={key}
                      laneName={lane.name}
                      loadedCount={lane.cardIds.length}
                      onLoadMore={loadMore}
                      state={paginationState(key)}
                      totalCount={lane.totalCount}
                    />
                  </div>
                ) : null}
              </>
            );
          }}
          workspaceSlug={initialData.workspace.slug}
        />
      ) : !showBoard ? (
        <div>
          {initialData.showCreationOnboarding === false ? (
            <EmptyState headingAs="h2" illustration="archive-box" title="No unarchived sessions" />
          ) : (
            <SessionsZeroState
              canManageSetup={initialData.canManageSetup}
              onboarding={onboarding}
              variant={hasEverHadSession ? "archived" : "first-run"}
              workspaceSlug={initialData.workspace.slug}
              newSessionHref={`${workspaceBasePath(initialData.workspace.slug)}?create=1`}
            />
          )}
        </div>
      ) : (
        <>
          <div className={pipelineLayout.stageTabs}>
            <p className="sr-only" id="pipeline-stage-label">
              Pipeline stage
            </p>
            <div
              aria-labelledby="pipeline-stage-label"
              className={pipelineLayout.stageStrip}
              onFocus={revealFocusedStage}
              onKeyDown={handleStageTabKeyDown}
              role="tablist"
            >
              <div className={pipelineLayout.stageTrack}>
                <GlassLens value={activeLaneKey} />
                {board.lanes.map((lane) => {
                  const key = pipelineLaneKey(lane);
                  const selected = activeLaneKey === key;
                  const context = !lane.pipeline.isDefault ? lane.pipeline.name : undefined;
                  const label = context ? `${context} — ${lane.name}` : lane.name;
                  const review = laneReviewCount(
                    visibleCardsByLane.get(key)?.visibleCards ?? [],
                    Boolean(lane.cursor),
                  );
                  return (
                    <button
                      aria-controls={`pipeline-lane-panel-${key}`}
                      aria-label={`${label}, ${lane.totalCount} ${displayedFiltersActive ? "matching " : ""}${lane.totalCount === 1 ? "session" : "sessions"}${review.accessibleLabel}`}
                      aria-selected={selected}
                      className={pipelineLayout.stageTab}
                      data-pipeline-stage-tab={key}
                      id={`pipeline-stage-tab-${key}`}
                      key={key}
                      onClick={() => selectStage(key)}
                      role="tab"
                      tabIndex={selected ? 0 : -1}
                      type="button"
                    >
                      {selected ? <span data-glass-highlight="" /> : null}
                      <span className="flex max-w-full min-w-0 items-baseline gap-1.5 text-sm leading-5">
                        <span className="min-w-0 truncate">{label}</span>
                        <span className="font-medium tabular-nums text-muted">
                          {lane.totalCount}
                        </span>
                      </span>
                      {review.label ? (
                        <span
                          className={cn(
                            "text-xs leading-4",
                            review.accessibleLabel
                              ? "font-semibold text-accent"
                              : "font-normal text-muted",
                          )}
                        >
                          {review.label}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div
            aria-busy={filtersPending}
            aria-label="Pipeline board"
            className={pipelineLayout.board}
            role="region"
            tabIndex={0}
          >
            <div
              className={pipelineLayout.grid}
              data-pipeline-board=""
              style={
                {
                  "--pipeline-lane-min": `${LANE_MIN_WIDTH_PX}px`,
                  "--pipeline-stage-count": stageCount,
                } as CSSProperties
              }
            >
              {board.lanes.map((lane) => {
                const key = pipelineLaneKey(lane);
                const visibleCards = visibleCardsByLane.get(key)?.visibleCards ?? [];

                return (
                  <PipelineLane
                    key={key}
                    error={laneErrors[key]}
                    filtersActive={displayedFiltersActive}
                    initialNow={renderNow}
                    isMobileActive={activeLaneKey === key}
                    lane={lane}
                    context={!lane.pipeline.isDefault ? lane.pipeline.name : ""}
                    onLoadMore={loadMore}
                    paginationState={paginationState(key)}
                    visibleCards={visibleCards}
                    workspaceSlug={initialData.workspace.slug}
                  />
                );
              })}
            </div>
          </div>
        </>
      )}
    </Page>
  );
}

const PipelineFilters = memo(function PipelineFilters({
  matchCount,
  pending,
  searchQuery,
  statusFilter,
  updateFilters,
}: {
  matchCount: number | undefined;
  pending: boolean;
  searchQuery: string;
  statusFilter: StatusFilter;
  updateFilters: (query: string, status: StatusFilter) => void;
}) {
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const { search, setSearch } = useSessionsSearchDraft(searchQuery);
  const searchUnapplied = search.draft.trim() !== searchQuery;
  const showClear = Boolean(search.draft || searchQuery);
  // With Clear search showing, the phone row is too narrow to keep the status control beside it.
  const compactStatus = statusFilter === "all" && !showClear;
  function clearSearch(status: StatusFilter) {
    setSearch({ ...search, draft: "", submitted: searchQuery ? "" : null });
    updateFilters("", status);
    searchInputRef.current?.focus();
  }

  return (
    <>
      <CommandBar
        aria-label="Board filters"
        className={cn(
          pipelineLayout.controls,
          "[&>form]:max-w-[44rem]",
          compactStatus && pipelineLayout.searchInline,
        )}
      >
        <SessionsSearchForm
          accessibleLabel="Search Board sessions"
          appliedQuery={searchQuery}
          description="Find a session by title, session number, Linear issue key, or PR number."
          draft={search.draft}
          inputId="board-search"
          inputRef={searchInputRef}
          maxLength={PIPELINE_SEARCH_MAX_LENGTH}
          onClear={() => clearSearch(statusFilter)}
          onDraftChange={(draft) => setSearch({ ...search, draft })}
          onSearch={(query) => {
            setSearch({ ...search, submitted: query });
            updateFilters(query, statusFilter);
          }}
          pending={pending}
          placeholder="Title, session #, Linear key, or PR #…"
          showClear={showClear}
        />
        <Select
          value={statusFilter}
          onValueChange={(value) => updateFilters(searchQuery, parseBoardStatus(value))}
        >
          <FilterSelectTrigger
            accessibleLabel="Filter by status"
            className={statusFilter === "all" ? "max-sm:w-11 max-sm:justify-center" : undefined}
            indicator={
              <ChevronDownIcon
                className={cn("text-muted", statusFilter === "all" && "max-sm:hidden")}
              />
            }
          >
            {statusFilter === "all" ? (
              <SlidersIcon className="size-4 shrink-0 text-foreground sm:hidden" />
            ) : null}
            <span className={cn("min-w-0 truncate", statusFilter === "all" && "max-sm:sr-only")}>
              {STATUS_FILTER_OPTIONS.find((option) => option.key === statusFilter)?.label}
            </span>
          </FilterSelectTrigger>
          <SelectContent className={SELECT_FIT_CONTENT_CLASS}>
            {STATUS_FILTER_OPTIONS.map((option) => (
              <SelectItem key={option.key} value={option.key}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {statusFilter !== "all" ? <ClearFilters onClick={() => clearSearch("all")} /> : null}
      </CommandBar>
      <p
        aria-label="Sessions search status"
        className={pipelineLayout.searchFeedback}
        role="status"
      >
        {pending ? <span>Updating results… </span> : null}
        {searchUnapplied ? (
          <span>
            {pending ? "Latest edits aren’t applied yet." : "Select Search or press Enter."}{" "}
          </span>
        ) : null}
        {!pending && matchCount !== undefined ? (
          <span>{matchCount === 1 ? "1 matching session" : `${matchCount} matching sessions`}</span>
        ) : null}
      </p>
    </>
  );
});

type PipelineLaneProps = {
  context: string;
  error: string | undefined;
  filtersActive: boolean;
  initialNow: string;
  isMobileActive: boolean;
  lane: PipelineBoardLane;
  onLoadMore: (laneKey: string) => Promise<void>;
  paginationState: LanePaginationState;
  visibleCards: PipelineDashboardCard[];
  workspaceSlug: string;
};

const PipelineLane = memo(
  function PipelineLane({
    context,
    error,
    filtersActive,
    initialNow,
    isMobileActive,
    lane,
    onLoadMore,
    paginationState,
    visibleCards,
    workspaceSlug,
  }: PipelineLaneProps) {
    const key = pipelineLaneKey(lane);
    const headingId = `pipeline-lane-${key}`;
    const isPartialSummary = lane.cardIds.length < lane.totalCount || Boolean(lane.cursor);
    const stateSummary = visibleCards.length
      ? formatLaneStateSummary(visibleCards, { isPartial: isPartialSummary })
      : null;
    const emptyCopy = lane.description.trim();

    return (
      <section
        aria-labelledby={headingId}
        className={cn(pipelineLayout.lane, isMobileActive ? "flex" : "hidden pipeline-wide:flex")}
        data-pipeline-lane={key}
        id={`pipeline-lane-panel-${key}`}
        role="tabpanel"
      >
        <header className={pipelineLayout.laneHeader}>
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="min-w-0 type-section-title [overflow-wrap:anywhere]" id={headingId}>
              {lane.name}
            </h2>
            <span className="text-sm font-medium tabular-nums text-muted">{lane.totalCount}</span>
          </div>
          <div className="min-w-0">
            {context ? (
              <p className="mt-1 break-words type-annotation font-medium text-muted">{context}</p>
            ) : null}
            {stateSummary ? <p className={pipelineLayout.laneSummary}>{stateSummary}</p> : null}
          </div>
        </header>

        <div className="divide-y divide-border">
          {visibleCards.length === 0 ? (
            <p className="px-3.5 py-4 type-secondary text-muted">
              {filtersActive && lane.totalCount === 0 ? (
                <span className="block font-medium text-foreground">
                  No matching sessions in this stage
                </span>
              ) : lane.totalCount === 0 ? (
                <>
                  <span className="block font-medium text-foreground">
                    No sessions in this stage
                  </span>
                  {emptyCopy ? <span className="mt-1 block">{emptyCopy}</span> : null}
                </>
              ) : (
                <span className="block font-medium text-foreground">
                  {formatLaneStateSummary([], { isPartial: true, hasMore: Boolean(lane.cursor) })}
                </span>
              )}
            </p>
          ) : null}

          <PipelineLaneCards
            cards={visibleCards}
            initialNow={initialNow}
            workspaceSlug={workspaceSlug}
          />

          <PipelineLanePagination
            cursor={lane.cursor}
            error={error}
            laneKey={key}
            laneName={lane.name}
            loadedCount={lane.cardIds.length}
            onLoadMore={onLoadMore}
            state={paginationState}
            totalCount={lane.totalCount}
          />
        </div>
      </section>
    );
  },
  (previous, next) =>
    previous.context === next.context &&
    previous.error === next.error &&
    previous.filtersActive === next.filtersActive &&
    previous.initialNow === next.initialNow &&
    previous.isMobileActive === next.isMobileActive &&
    previous.lane === next.lane &&
    previous.onLoadMore === next.onLoadMore &&
    previous.paginationState === next.paginationState &&
    previous.visibleCards === next.visibleCards &&
    previous.workspaceSlug === next.workspaceSlug,
);

const PipelineLaneCards = memo(function PipelineLaneCards({
  cards,
  initialNow,
  overview,
  workspaceSlug,
}: {
  cards: PipelineDashboardCard[];
  initialNow: string;
  overview?: boolean;
  workspaceSlug: string;
}) {
  return cards.map((card) => (
    <PipelineCard
      key={card.id}
      id={card.id}
      initialNow={initialNow}
      linearIssueId={card.linearIssueId}
      linearIssueUrl={card.linearIssueUrl}
      latestRunStatus={card.latestRunStatus}
      number={card.number}
      overview={overview}
      phaseStatus={card.phaseStatus}
      pullRequestsJson={JSON.stringify(card.pullRequests ?? [])}
      rejectionCount={card.rejectionCount}
      title={card.title}
      updatedAt={card.updatedAt}
      workspaceSlug={workspaceSlug}
    />
  ));
});

const PipelineLanePagination = memo(function PipelineLanePagination({
  cursor,
  error,
  laneKey,
  laneName,
  loadedCount,
  onLoadMore,
  state,
  totalCount,
}: {
  cursor: string | null;
  error: string | undefined;
  laneKey: string;
  laneName: string;
  loadedCount: number;
  onLoadMore: (laneKey: string) => Promise<void>;
  state: LanePaginationState;
  totalCount: number;
}) {
  if (!cursor && !error) return null;

  return (
    <div className="px-3.5 py-2.5">
      {error ? (
        <p className="mb-2 text-xs leading-4 text-danger" role="alert">
          {error}
        </p>
      ) : null}
      {cursor ? (
        <Button
          aria-label={`${state === "loading" ? "Loading" : "Load"} more ${laneName} sessions`}
          className="ui-button w-full"
          disabled={state !== "idle"}
          onClick={() => void onLoadMore(laneKey)}
          type="button"
        >
          {state === "loading" ? "Loading…" : `Load more (${loadedCount} of ${totalCount})`}
        </Button>
      ) : null}
    </div>
  );
});

function pullRequestReferenceLabel(
  pullRequest: PipelineDashboardPullRequest,
  index: number,
  total: number,
) {
  if (pullRequest.pullRequestNumber) return `PR #${pullRequest.pullRequestNumber}`;
  return total === 1 ? "PR" : `PR ${index + 1}`;
}

const cardReferenceLinkClass =
  "relative z-20 underline decoration-border underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas";

function CardReferenceLine({
  linearIssueId,
  linearIssueUrl,
  number,
  pullRequests,
  rejectionCount,
}: {
  linearIssueId: string | null;
  linearIssueUrl: string | null;
  number: number;
  pullRequests: PipelineDashboardPullRequest[];
  rejectionCount: number;
}) {
  const linkedPullRequests = pullRequests.filter((pullRequest) => pullRequest.pullRequestUrl);
  const parts: ReactNode[] = [`#${number}`];
  const linearIssueKey =
    linearIssueId && /^[a-z][a-z0-9]*-\d+$/i.test(linearIssueId) ? linearIssueId : null;

  if (linearIssueUrl) {
    parts.push(
      <a
        key="linear"
        className={cardReferenceLinkClass}
        href={linearIssueUrl}
        rel="noreferrer"
        target="_blank"
      >
        {linearIssueKey ?? "Linked Linear issue"}
      </a>,
    );
  } else if (linearIssueId) {
    parts.push(linearIssueKey ?? "Linear issue unavailable");
  }

  linkedPullRequests.forEach((pullRequest, index) => {
    parts.push(
      <a
        key={pullRequest.id}
        className={cardReferenceLinkClass}
        href={pullRequest.pullRequestUrl!}
        rel="noreferrer"
        target="_blank"
      >
        {pullRequestReferenceLabel(pullRequest, index, linkedPullRequests.length)}
      </a>,
    );
  });

  if (rejectionCount > 0) {
    parts.push(`${rejectionCount} rejection${rejectionCount === 1 ? "" : "s"}`);
  }

  return (
    <p className="type-label text-muted">
      {parts.map((part, index) => (
        <span key={index}>
          {index > 0 ? " · " : null}
          {part}
        </span>
      ))}
    </p>
  );
}

export const PipelineCard = memo(function PipelineCard({
  id,
  initialNow,
  linearIssueId,
  linearIssueUrl,
  latestRunStatus,
  number,
  overview = false,
  phaseStatus,
  pullRequestsJson,
  rejectionCount,
  title,
  updatedAt,
  workspaceSlug,
}: {
  id: string;
  initialNow: string;
  linearIssueId: string | null;
  linearIssueUrl: string | null;
  latestRunStatus: PipelineDashboardCard["latestRunStatus"];
  number: number;
  overview?: boolean;
  phaseStatus: SessionPhaseStatus;
  pullRequestsJson: string;
  rejectionCount: number;
  title: string;
  updatedAt: string;
  workspaceSlug: string;
}) {
  const pullRequests = useMemo(
    () => JSON.parse(pullRequestsJson) as PipelineDashboardPullRequest[],
    [pullRequestsJson],
  );
  const sessionHref = workspaceSessionDetailPath(workspaceSlug, number);
  const displayStatus = pipelineDashboardCardStatus({ latestRunStatus, phaseStatus });
  const awaitingReview = displayStatus === "awaiting_review";
  const activeCard = useContext(PipelineCardActivation);
  const activation = useRef<AbortController | null>(null);
  const [opening, startOpening] = useTransition();

  useEffect(() => () => activation.current?.abort(), []);
  useEffect(() => {
    if (!opening) return;
    const cancel = () => activation.current?.abort();
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("popstate", cancel);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("popstate", cancel);
    };
  }, [opening]);

  function cancelPreviousActivation(event: MouseEvent<HTMLAnchorElement>) {
    if (!event.defaultPrevented && isUnmodifiedPrimaryClick(event)) activeCard?.current?.abort();
  }

  function openAfterPrefetch(wait: (signal: AbortSignal) => Promise<void>, navigate: () => void) {
    const controller = new AbortController();
    if (activeCard) activeCard.current = controller;
    activation.current = controller;
    startOpening(async () => {
      try {
        await wait(controller.signal);
        if (!controller.signal.aborted) startOpening(navigate);
      } finally {
        if (activeCard?.current === controller) activeCard.current = null;
        if (activation.current === controller) activation.current = null;
      }
    });
  }

  const Title = overview ? "h4" : "h3";
  const heading = (
    <Title className="min-w-0 text-sm leading-5 font-semibold text-foreground">
      <SessionDetailLink
        href={sessionHref}
        aria-label={`${awaitingReview ? "Review" : "Open"} session ${title}`}
        className="after:absolute after:inset-0 after:z-10 hover:text-accent focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
        onClick={cancelPreviousActivation}
        onDeferredNavigation={openAfterPrefetch}
        version={`${updatedAt}:${phaseStatus}:${latestRunStatus ?? ""}`}
      >
        <span className={cn("[overflow-wrap:anywhere]", !overview && "line-clamp-3")}>{title}</span>
      </SessionDetailLink>
    </Title>
  );
  const references = (
    <CardReferenceLine
      linearIssueId={linearIssueId}
      linearIssueUrl={linearIssueUrl}
      number={number}
      pullRequests={pullRequests}
      rejectionCount={rejectionCount}
    />
  );
  const status = (
    <Status
      className={sessionInlineStatusClass}
      compact
      label={displayStatus === "canceled" ? stoppedRunLabel : undefined}
      value={displayStatus}
      wallie
    />
  );
  const updated = (
    <div className="type-label text-muted">
      {!opening && (
        <p>
          Updated <TimeDisplay initialNow={initialNow} value={updatedAt} variant="relative" />
        </p>
      )}
      <p role="status">{opening ? "Opening session…" : ""}</p>
    </div>
  );

  return (
    <article
      className={cn(
        "relative isolate focus-within:bg-control-hover hover:bg-control-hover",
        overview
          ? "grid min-w-0 items-center gap-x-3 gap-y-1 px-3.5 py-2 sm:grid-cols-[minmax(0,1fr)_9rem_7rem]"
          : pipelineLayout.laneRow,
      )}
      data-session-id={id}
    >
      {overview ? (
        <>
          <div className="min-w-0 space-y-0.5">
            {heading}
            {references}
          </div>
          <div>{status}</div>
          <div className="sm:text-right">{updated}</div>
        </>
      ) : (
        <>
          {heading}
          <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
              {status}
              {references}
            </div>
            {updated}
          </div>
        </>
      )}
    </article>
  );
});

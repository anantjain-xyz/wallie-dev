"use client";

import {
  useEffect,
  useId,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent,
} from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";

import { SlidersIcon } from "@/components/shared/icons/sliders-icon";
import { XIcon } from "@/components/shared/icons/x-icon";

import { Button } from "@/components/ui/button";
import {
  FilterSelectTrigger,
  ClearFilters,
  FILTER_BAR_CLASS,
} from "@/components/ui/filter-controls";
import { CommandBar } from "@/components/ui/page-shell";
import { useOptionalRouteProgress } from "@/components/ui/route-progress";
import { Select, SelectContent, SelectItem } from "@/components/ui/select";
import { SELECT_FIT_CONTENT_CLASS } from "@/components/ui/select-popup";
import { resolveStatusDefinition } from "@/components/ui/status";
import {
  SessionsSearchForm,
  useSessionsSearchDraft,
} from "@/features/sessions/components/sessions-search-form";
import { sessionRejectedBrowseFilterLabel } from "@/features/sessions/display-status";
import type { SessionScopeFacets, SessionStageFacet } from "@/features/sessions/list/data";
import {
  SESSION_LIST_SORT_OPTIONS,
  buildSessionsListHref,
} from "@/features/sessions/list/sessions-list-mutations";
import {
  readSessionListPreferences,
  writeSessionListPreferences,
} from "@/features/sessions/list/sessions-list-preferences";
import type { SessionsFilterDraft } from "@/features/sessions/list/sessions-filter-sheet";
import {
  SESSION_LIST_DEFAULT_FILTERS,
  SESSION_LIST_STATUS_OPTIONS,
  areDefaultSessionListFilters,
  sessionListSearchHasStickyParams,
} from "@/features/sessions/list/sessions-list-query-state";
import {
  type SessionFilterKey,
  type SessionListQueryState,
  type SessionListSortKey,
} from "@/features/sessions/types";
import { workspaceSessionsPath } from "@/lib/routes";
import { withFactoryQuery } from "@/features/factories/factory-selection";
import { cn } from "@/lib/utils";
import { SESSION_SEARCH_RESUME_PARAM } from "@/lib/workspace-list-return-path";

export type SessionsCommandBarProps = {
  factoryQuery?: string;
  queryState: SessionListQueryState;
  scopeFacets: SessionScopeFacets;
  stageFacets: readonly SessionStageFacet[];
  workspaceSlug: string;
};

// Interaction-gated: the phone filter sheet loads on the first Filters tap.
const SessionsFilterSheet = dynamic(
  () => import("./sessions-filter-sheet").then((module) => module.SessionsFilterSheet),
  { ssr: false },
);

const SCOPE_OPTIONS: { key: SessionFilterKey; label: string }[] = [
  { key: "active", label: "Not archived" },
  { key: "archived", label: "Archived" },
  { key: "all", label: "All sessions" },
];

const STATUS_LABELS = Object.fromEntries(
  SESSION_LIST_STATUS_OPTIONS.map((status) => [
    status,
    status === "rejected"
      ? sessionRejectedBrowseFilterLabel
      : resolveStatusDefinition(status).label,
  ]),
);

const DEFAULT_QUERY_STATE: SessionListQueryState = {
  cursor: null,
  query: "",
  status: undefined,
  ...SESSION_LIST_DEFAULT_FILTERS,
};

function hasActiveFilters(queryState: SessionListQueryState) {
  return queryState.query.trim().length > 0 || !areDefaultSessionListFilters(queryState);
}

type ActiveFilterChip = {
  key: keyof SessionsFilterDraft;
  label: string;
  reset: Partial<SessionListQueryState>;
};

export function SessionsCommandBar({
  factoryQuery,
  queryState,
  scopeFacets,
  stageFacets,
  workspaceSlug,
}: SessionsCommandBarProps) {
  const resetDescriptionId = useId();
  const router = useRouter();
  const { startNavigation } = useOptionalRouteProgress();
  const [isPending, startTransition] = useTransition();
  const [optimisticQuery, setOptimisticQuery] = useOptimistic(queryState);
  const latestQueryRef = useRef(queryState);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const filtersButtonRef = useRef<HTMLButtonElement | null>(null);
  const { search, setSearch } = useSessionsSearchDraft(queryState.query);
  const [sheet, setSheet] = useState({ open: false, opens: 0 });
  const sheetId = useId();

  const basePath = workspaceSessionsPath(workspaceSlug);
  const clearEnabled = !areDefaultSessionListFilters(optimisticQuery);
  const aggregate = factoryQuery === "all";
  const searchUnapplied = search.draft.trim() !== optimisticQuery.query.trim();
  const appliedSearchSummary = queryState.query.trim()
    ? `Results for “${queryState.query.trim()}”`
    : "";

  useEffect(() => {
    if (!isPending) latestQueryRef.current = queryState;
  }, [isPending, queryState]);

  useEffect(() => {
    if (factoryQuery !== undefined) return;
    // Migrate legacy localStorage preferences for subsequent server requests.
    // Restoring them here would fetch the list twice on the first visit.
    const stored = readSessionListPreferences(workspaceSlug);
    if (stored) writeSessionListPreferences(workspaceSlug, stored);
  }, [factoryQuery, workspaceSlug]);

  useEffect(() => {
    const search = new URLSearchParams(window.location.search);
    if (
      sessionListSearchHasStickyParams(search) ||
      search.has("cursor") ||
      search.has(SESSION_SEARCH_RESUME_PARAM)
    )
      return;
    if (areDefaultSessionListFilters(queryState)) return;

    // The server already fetched these filters. Only expose them in the URL;
    // router.replace would unnecessarily repeat the server render and query.
    const href = buildSessionsListHref(basePath, queryState, search);
    window.history.replaceState(null, "", href);
  }, [basePath, queryState]);

  function updateQueryState(next: Partial<SessionListQueryState>) {
    const current = latestQueryRef.current;
    const merged: SessionListQueryState = {
      cursor: next.cursor !== undefined ? next.cursor : null,
      query: next.query !== undefined ? next.query : current.query,
      scope: next.scope !== undefined ? next.scope : current.scope,
      sort: next.sort !== undefined ? next.sort : current.sort,
      stageSlug: next.stageSlug !== undefined ? next.stageSlug : current.stageSlug,
      status: "status" in next ? next.status : current.status,
    };
    latestQueryRef.current = merged;
    if (factoryQuery === undefined) {
      writeSessionListPreferences(workspaceSlug, {
        scope: merged.scope,
        sort: merged.sort,
        stageSlug: merged.stageSlug,
      });
    }
    const href = withFactoryQuery(buildSessionsListHref(basePath, merged), factoryQuery);
    startNavigation(href);
    startTransition(() => {
      setOptimisticQuery(merged);
      router.push(href, { scroll: false });
    });
  }

  function handleSearchSubmit(value: string) {
    if (isPending || value === latestQueryRef.current.query.trim()) return;
    setSearch({ ...search, submitted: value });
    updateQueryState({ query: value });
  }

  function handleClearSearch() {
    const needsNavigation = Boolean(latestQueryRef.current.query.trim());
    setSearch({ ...search, draft: "", submitted: needsNavigation ? "" : null });
    if (needsNavigation) updateQueryState({ query: "" });
    searchInputRef.current?.focus();
  }

  function handleClear() {
    const needsNavigation = hasActiveFilters(latestQueryRef.current);
    setSearch({ ...search, draft: "", submitted: needsNavigation ? "" : null });
    if (needsNavigation) updateQueryState({ ...DEFAULT_QUERY_STATE });
    searchInputRef.current?.focus();
  }

  function handleScopeKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowDown", "ArrowLeft", "ArrowRight", "ArrowUp", "Home", "End"].includes(event.key)) {
      return;
    }
    if (!(event.target instanceof Element)) return;

    const radio = event.target.closest<HTMLElement>('[role="radio"]');
    if (!radio || !event.currentTarget.contains(radio)) return;

    event.preventDefault();
    const currentKey =
      (radio.dataset.sessionScope as SessionFilterKey | undefined) ?? optimisticQuery.scope;
    const currentIndex = SCOPE_OPTIONS.findIndex((option) => option.key === currentKey);
    if (currentIndex < 0) return;

    let nextIndex = currentIndex;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = Math.min(currentIndex + 1, SCOPE_OPTIONS.length - 1);
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = Math.max(currentIndex - 1, 0);
    }
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = SCOPE_OPTIONS.length - 1;

    const next = SCOPE_OPTIONS[nextIndex];
    if (!next || next.key === currentKey) return;

    const group = event.currentTarget;
    updateQueryState({ scope: next.key });
    queueMicrotask(() => {
      group
        .querySelector<HTMLElement>(`[data-session-scope="${next.key}"]`)
        ?.focus({ preventScroll: true });
    });
  }

  const stageGroups = useMemo(() => {
    const order = [...stageFacets].sort((a, b) =>
      aggregate
        ? a.slug.localeCompare(b.slug)
        : a.position - b.position || a.name.localeCompare(b.name),
    );
    const counts = new Map(order.map((stage) => [stage.slug, stage.count]));

    return { counts, order };
  }, [aggregate, stageFacets]);

  const stageValueLabel = useMemo(() => {
    if (!optimisticQuery.stageSlug) return aggregate ? "All stage keys" : "All stages";
    if (aggregate) return `Stage key: ${optimisticQuery.stageSlug}`;
    return (
      stageGroups.order.find((stage) => stage.slug === optimisticQuery.stageSlug)?.name ??
      "Selected stage"
    );
  }, [aggregate, optimisticQuery.stageSlug, stageGroups.order]);

  const sortValueLabel =
    SESSION_LIST_SORT_OPTIONS.find((option) => option.key === optimisticQuery.sort)?.label ??
    "Recently updated";

  const activeFilterChips: ActiveFilterChip[] = [];
  if (optimisticQuery.scope !== SESSION_LIST_DEFAULT_FILTERS.scope) {
    activeFilterChips.push({
      key: "scope",
      label: SCOPE_OPTIONS.find((option) => option.key === optimisticQuery.scope)?.label ?? "",
      reset: { scope: SESSION_LIST_DEFAULT_FILTERS.scope },
    });
  }
  if (optimisticQuery.stageSlug) {
    activeFilterChips.push({
      key: "stageSlug",
      label: stageValueLabel,
      reset: { stageSlug: null },
    });
  }
  if (optimisticQuery.status) {
    activeFilterChips.push({
      key: "status",
      label: STATUS_LABELS[optimisticQuery.status] ?? optimisticQuery.status,
      reset: { status: undefined },
    });
  }
  if (optimisticQuery.sort !== SESSION_LIST_DEFAULT_FILTERS.sort) {
    activeFilterChips.push({
      key: "sort",
      label: sortValueLabel,
      reset: { sort: SESSION_LIST_DEFAULT_FILTERS.sort },
    });
  }
  const activeFilterCount = activeFilterChips.length;

  function handleSheetApply(draft: SessionsFilterDraft) {
    const current = latestQueryRef.current;
    if (
      draft.scope === current.scope &&
      draft.sort === current.sort &&
      draft.stageSlug === current.stageSlug &&
      draft.status === current.status
    ) {
      return;
    }
    updateQueryState({ ...draft, status: draft.status });
  }

  return (
    <CommandBar aria-label="Sessions filters" className="mb-3 block border-0 py-1 sm:mb-4 sm:py-2">
      <div
        aria-label="Session scope"
        className="mb-1.5 flex flex-wrap gap-1 max-sm:hidden"
        onKeyDown={handleScopeKeyDown}
        role="radiogroup"
      >
        {SCOPE_OPTIONS.map((option) => {
          const selected = optimisticQuery.scope === option.key;
          return (
            <button
              aria-checked={selected}
              aria-label={`${option.label} ${scopeFacets[option.key]}`}
              className={cn(
                "ui-filter-chip min-h-11 shrink-0 border-transparent bg-transparent px-2 sm:px-2.5 md:min-h-9",
                selected && "ui-filter-chip-active border-border-control bg-control-muted",
              )}
              data-session-scope={option.key}
              key={option.key}
              onClick={() => {
                updateQueryState({ scope: option.key });
              }}
              role="radio"
              tabIndex={selected ? 0 : -1}
              type="button"
            >
              <span aria-hidden="true">{option.label}</span>
              <span aria-hidden="true" className="type-annotation tabular-nums text-muted">
                {scopeFacets[option.key]}
              </span>
            </button>
          );
        })}
      </div>

      <div
        aria-busy={isPending}
        className={cn(
          FILTER_BAR_CLASS,
          "items-stretch gap-1.5 border-0 py-1.5 max-sm:flex-nowrap max-sm:py-0 sm:items-end",
        )}
      >
        <SessionsSearchForm
          accessibleLabel="Search sessions by title, prompt, session number, or Linear issue key"
          appliedQuery={queryState.query}
          className="max-sm:basis-0"
          compactOnPhone
          description="For example: session #42 or Linear issue OP-517."
          draft={search.draft}
          inputId="sessions-search"
          inputRef={searchInputRef}
          onClear={handleClearSearch}
          onDraftChange={(draft) => setSearch({ ...search, draft })}
          onSearch={handleSearchSubmit}
          pending={isPending}
          placeholder="Title, prompt, session #, or Linear key…"
          showClear={Boolean(search.draft || optimisticQuery.query)}
        />

        <Button
          aria-controls={sheet.open ? sheetId : undefined}
          aria-expanded={sheet.open}
          aria-haspopup="dialog"
          aria-label={activeFilterCount > 0 ? `Filters, ${activeFilterCount} active` : "Filters"}
          className="ui-button h-11 shrink-0 gap-1.5 px-3 text-base sm:hidden"
          onClick={() => setSheet(({ opens }) => ({ open: true, opens: opens + 1 }))}
          ref={filtersButtonRef}
          type="button"
        >
          <SlidersIcon />
          <span aria-hidden="true">Filters</span>
          {activeFilterCount > 0 ? (
            <span
              aria-hidden="true"
              className="type-annotation inline-flex min-w-5 items-center justify-center rounded-full bg-[var(--primary)] px-1.5 font-semibold tabular-nums text-white"
            >
              {activeFilterCount}
            </span>
          ) : null}
        </Button>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5 max-sm:hidden">
          <Select
            value={optimisticQuery.stageSlug ?? "__all__"}
            onValueChange={(nextValue) =>
              updateQueryState({
                stageSlug: nextValue === "__all__" ? null : nextValue,
              })
            }
          >
            <FilterSelectTrigger
              accessibleLabel={aggregate ? "Filter by stage key" : "Filter by stage"}
              className="min-w-0 max-w-[10rem] px-2 text-sm md:max-w-[12rem] md:text-[13px]"
            >
              <span className="truncate">{stageValueLabel}</span>
            </FilterSelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">{aggregate ? "All stage keys" : "All stages"}</SelectItem>
              {stageGroups.order.map((stage) => {
                const count = stageGroups.counts.get(stage.slug) ?? 0;
                return (
                  <SelectItem key={stage.slug} value={stage.slug}>
                    <span className="flex w-full items-center justify-between gap-3">
                      <span className="min-w-0 break-words">
                        {aggregate ? stage.slug : stage.name}
                      </span>
                      <span className="type-annotation shrink-0 text-muted">{count}</span>
                    </span>
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>

          <Select
            value={optimisticQuery.status ?? "__all__"}
            onValueChange={(value) =>
              updateQueryState({
                status: SESSION_LIST_STATUS_OPTIONS.find((option) => option === value),
              })
            }
          >
            <FilterSelectTrigger
              accessibleLabel="Filter by status"
              className="min-w-0 max-w-[16rem] px-2 text-sm md:text-[13px]"
            >
              <span className="truncate">
                {optimisticQuery.status ? STATUS_LABELS[optimisticQuery.status] : "All statuses"}
              </span>
            </FilterSelectTrigger>
            <SelectContent className={SELECT_FIT_CONTENT_CLASS}>
              <SelectItem value="__all__">All statuses</SelectItem>
              {SESSION_LIST_STATUS_OPTIONS.map((status) => (
                <SelectItem key={status} value={status}>
                  {STATUS_LABELS[status]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={optimisticQuery.sort}
            onValueChange={(nextValue) =>
              updateQueryState({ sort: nextValue as SessionListSortKey })
            }
          >
            <FilterSelectTrigger
              accessibleLabel="Sort sessions"
              className="min-w-0 max-w-[10rem] px-2 text-sm md:max-w-[12rem] md:text-[13px]"
            >
              <span className="truncate">{sortValueLabel}</span>
            </FilterSelectTrigger>
            <SelectContent>
              {SESSION_LIST_SORT_OPTIONS.map((option) => (
                <SelectItem key={option.key} value={option.key}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {clearEnabled ? (
            <>
              <ClearFilters
                aria-describedby={resetDescriptionId}
                className="w-auto shrink-0 px-2 text-sm md:text-[13px]"
                onClick={handleClear}
              >
                Reset filters
              </ClearFilters>
              <span className="sr-only" id={resetDescriptionId}>
                Clears search and restores the default scope and sort.
              </span>
            </>
          ) : null}
        </div>
      </div>
      {activeFilterCount > 0 ? (
        <div
          aria-label="Active filters"
          className="mt-2 flex gap-1.5 overflow-x-auto [scrollbar-width:none] sm:hidden"
          role="group"
        >
          {activeFilterChips.map((chip) => (
            <button
              aria-label={`Remove filter: ${chip.label}`}
              className="ui-filter-chip ui-filter-chip-active shrink-0 whitespace-nowrap px-2.5"
              key={chip.key}
              onClick={() => updateQueryState(chip.reset)}
              type="button"
            >
              <span>{chip.label}</span>
              <XIcon className="h-3.5 w-3.5" />
            </button>
          ))}
          <button
            className="ui-filter-chip shrink-0 whitespace-nowrap border-transparent bg-transparent px-2.5"
            onClick={() => updateQueryState({ ...SESSION_LIST_DEFAULT_FILTERS, status: undefined })}
            type="button"
          >
            Clear all
          </button>
        </div>
      ) : null}
      <div
        role="status"
        aria-label="Sessions search status"
        aria-live="polite"
        aria-atomic="true"
        className="mt-1 min-h-4 text-xs text-muted [overflow-wrap:anywhere] max-sm:min-h-0"
      >
        {isPending ? <span>{search.submitted !== null ? "Searching…" : "Updating…"} </span> : null}
        {searchUnapplied ? (
          <span className="font-medium text-foreground">
            {isPending ? "Latest edits aren’t applied yet." : "Select Search or press Enter."}{" "}
          </span>
        ) : null}
        {!isPending ? <span>{appliedSearchSummary}</span> : null}
      </div>
      {sheet.opens > 0 ? (
        <SessionsFilterSheet
          aggregate={aggregate}
          id={sheetId}
          initial={{
            scope: optimisticQuery.scope,
            sort: optimisticQuery.sort,
            stageSlug: optimisticQuery.stageSlug,
            status: optimisticQuery.status,
          }}
          key={sheet.opens}
          onApply={handleSheetApply}
          onOpenChange={(open) => setSheet((current) => ({ ...current, open }))}
          open={sheet.open}
          returnFocusRef={filtersButtonRef}
          scopeFacets={scopeFacets}
          scopeOptions={SCOPE_OPTIONS}
          stages={stageGroups.order.map((stage) => ({
            count: stageGroups.counts.get(stage.slug) ?? 0,
            label: aggregate ? stage.slug : stage.name,
            slug: stage.slug,
          }))}
          statusLabels={STATUS_LABELS}
        />
      ) : null}
    </CommandBar>
  );
}

"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";

import { FilterBar, FilterChip, Freshness } from "@/components/insights/filter-bar";
import { FilterSelect } from "@/components/insights/filter-select";
import { formatUtcDateTime } from "@/components/insights/format";
import { SlidersIcon } from "@/components/shared/icons/sliders-icon";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonLink } from "@/components/ui/button";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";
import { GlassFill } from "@/components/ui/glass";
import type { RunCatalogQuery } from "@/features/wallie/run-catalog-contracts";
import { RunSessionFilter } from "@/features/wallie/run-session-filter";
import type { RunSessionOption, RunStageOption } from "@/features/wallie/runs-list-options";
import {
  RUN_PROVIDER_LABELS,
  runsListHasFilters,
  runsListPageHref,
} from "@/features/wallie/runs-list-state";
import { cn } from "@/lib/utils";

// The sheet only exists after a tap on "Filters", so its body stays out of the route's first load.
const RunsListFilterSheet = dynamic(() =>
  import("@/features/wallie/runs-list-filter-sheet").then((module) => module.RunsListFilterSheet),
);

const harnessOptions = [
  { label: "All", value: "" },
  ...Object.entries(RUN_PROVIDER_LABELS).map(([value, label]) => ({ label, value })),
];

const statusOptions = [
  { label: "All", value: "" },
  { label: "Queued", value: "queued" },
  { label: "Starting", value: "started" },
  { label: "Running", value: "running" },
  { label: "Complete", value: "success" },
  // Interrupted runs are failed runs with a timeout cause; the row's pill keeps the distinction.
  { label: "Failed", value: "error" },
  { label: "Canceled", value: "canceled" },
];

export function RunsListFilters({
  workspaceId,
  workspaceSlug,
  factoryQuery,
  query,
  sessionOption,
  stages,
  promptFilterLabel,
  invalidQuery,
  loadedAt,
  canRefresh = true,
}: {
  workspaceId: string;
  workspaceSlug: string;
  factoryQuery?: string;
  query: RunCatalogQuery;
  sessionOption?: RunSessionOption | null;
  stages?: RunStageOption[] | null;
  promptFilterLabel?: string | null;
  invalidQuery: boolean;
  /** When the server read the rows below; shown as the caption under the controls. */
  loadedAt?: string;
  canRefresh?: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, showFilters] = useOptimistic({ query, sessionOption });
  const [sheetOpen, setSheetOpen] = useState(false);
  const { status, provider, sessionId, stageId, agentId } = draft.query;
  const stageUnavailable = stageId && !stages?.some((option) => option.id === stageId);
  const stageOptions = [
    { label: "Any", value: "" },
    ...(stageUnavailable ? [{ label: "Stage unavailable", value: stageId }] : []),
    ...(stages ?? []).map((option) => ({ label: option.label, value: option.id })),
  ];
  const clearHref = runsListPageHref(
    workspaceSlug,
    { limit: query.limit },
    undefined,
    factoryQuery,
  );

  function apply(filters: Partial<RunCatalogQuery>, sessionOption = draft.sessionOption) {
    const next = { ...draft.query, ...filters, cursor: undefined };
    startTransition(() => {
      showFilters({ query: next, sessionOption });
      router.push(runsListPageHref(workspaceSlug, next, undefined, factoryQuery), {
        scroll: false,
      });
    });
  }

  function clearAll() {
    startTransition(() => {
      showFilters({ query: { limit: query.limit } as RunCatalogQuery, sessionOption: null });
      router.push(clearHref, { scroll: false });
    });
  }

  const stagesFailedNote =
    stages === null ? (
      <p className="text-xs text-muted">Stage choices couldn’t load. Refresh to try again.</p>
    ) : null;
  const freshness = loadedAt ? (
    <Freshness action={canRefresh ? <RunsListRefresh variant="link" /> : undefined}>
      Updated {formatUtcDateTime(loadedAt)}
    </Freshness>
  ) : null;
  // Phone chips: one per applied filter, each removes only its own filter.
  const applied = [
    status && {
      key: "status",
      name: "Status",
      label: statusOptions.find((option) => option.value === status)?.label ?? status,
      remove: () => apply({ status: undefined }),
    },
    stageId && {
      key: "stage",
      name: "Stage",
      label: stageOptions.find((option) => option.value === stageId)?.label ?? "Stage unavailable",
      remove: () => apply({ stageId: undefined }),
    },
    provider && {
      key: "provider",
      name: "Harness",
      label: RUN_PROVIDER_LABELS[provider] ?? provider,
      remove: () => apply({ provider: undefined }),
    },
    sessionId && {
      key: "session",
      name: "Session",
      label: draft.sessionOption?.label ?? "Session unavailable",
      remove: () => apply({ sessionId: undefined }, null),
    },
    agentId && {
      key: "agent",
      name: "agent prompt revision",
      label: promptFilterLabel ?? "Prompt revision unavailable",
      remove: () => apply({ agentId: undefined, agentPromptRevisionId: undefined }),
    },
  ].filter((chip) => !!chip);
  const clearable = invalidQuery || runsListHasFilters(draft.query);

  return (
    <>
      {/* Phones: one row (Filters + the Failed quick filter + Refresh), then applied filters as
          chips. Every control lives in the sheet. */}
      <div className="mb-4 space-y-2 sm:hidden">
        <div className="flex items-center gap-2">
          <Dialog onOpenChange={setSheetOpen} open={sheetOpen}>
            <DialogTrigger
              aria-label={`Filters, ${applied.length} applied`}
              className={cn("ui-button shrink-0 gap-1.5 px-3 py-0", FILTER_CONTROL_CLASS)}
            >
              <GlassFill />
              <SlidersIcon className="h-4 w-4" />
              <span>Filters</span>
              {applied.length ? (
                <span className="rounded-full bg-control-muted px-1.5 text-xs font-semibold tabular-nums text-foreground">
                  {applied.length}
                </span>
              ) : null}
            </DialogTrigger>
            {sheetOpen ? (
              <RunsListFilterSheet
                factory={factoryQuery ?? "all"}
                freshness={freshness}
                harnessOptions={harnessOptions}
                onApply={apply}
                onClear={clearAll}
                query={draft.query}
                sessionOption={draft.sessionOption}
                stageOptions={stageOptions}
                stagesFailed={stages === null}
                statusOptions={statusOptions}
                workspaceId={workspaceId}
              />
            ) : null}
          </Dialog>
          {status ? null : (
            <FilterChip onClick={() => apply({ status: "error" })} pressed={false}>
              Failed
            </FilterChip>
          )}
          {loadedAt && canRefresh ? (
            <span className="ms-auto">
              <RunsListRefresh variant="link" />
            </span>
          ) : null}
        </div>
        {applied.length || clearable ? (
          <div
            aria-label="Applied run filters"
            className="relative flex gap-2 overflow-x-auto [scrollbar-width:none]"
            role="group"
          >
            {applied.map((chip) => (
              <FilterChip
                className="shrink-0 whitespace-nowrap"
                key={chip.key}
                onClick={chip.remove}
                pressed
              >
                <span className="sr-only">Remove filter: {chip.name} </span>
                {chip.label}
                <span aria-hidden="true" className="ms-1.5 text-muted">
                  ×
                </span>
              </FilterChip>
            ))}
            {clearable ? (
              <ButtonLink
                className={cn(
                  "ui-button shrink-0 whitespace-nowrap px-3 py-0",
                  FILTER_CONTROL_CLASS,
                )}
                href={clearHref}
                prefetch={false}
                scroll={false}
              >
                Clear all
              </ButtonLink>
            ) : null}
          </div>
        ) : null}
      </div>
      <span className="sr-only" role="status">
        {pending ? "Loading filtered runs…" : ""}
      </span>
      <FilterBar
        className="max-sm:hidden"
        freshness={
          <>
            {stagesFailedNote}
            {freshness}
          </>
        }
        label="Run filters"
      >
        <FilterSelect
          className="max-sm:flex-1"
          label="Status"
          name="status"
          onValueChange={(value) => {
            if (value !== (status ?? ""))
              apply({ status: (value || undefined) as RunCatalogQuery["status"] });
          }}
          options={statusOptions}
          value={status ?? ""}
        />
        <FilterSelect
          className="max-w-full max-sm:flex-1 sm:max-w-[22rem]"
          label="Stage"
          name="stageId"
          onValueChange={(value) => {
            if (value !== (stageId ?? "")) apply({ stageId: value || undefined });
          }}
          options={stageOptions}
          value={stageId ?? ""}
        />
        <FilterSelect
          className="max-sm:flex-1"
          label="Harness"
          name="provider"
          onValueChange={(value) => {
            if (value !== (provider ?? ""))
              apply({ provider: (value || undefined) as RunCatalogQuery["provider"] });
          }}
          options={harnessOptions}
          value={provider ?? ""}
        />
        <RunSessionFilter
          factory={factoryQuery ?? "all"}
          onSelect={(option) => {
            if (option?.id !== sessionId) apply({ sessionId: option?.id }, option);
          }}
          selectedId={sessionId}
          selectedOption={draft.sessionOption}
          workspaceId={workspaceId}
        />
        {agentId ? (
          <FilterChip
            onClick={() => apply({ agentId: undefined, agentPromptRevisionId: undefined })}
            pressed
          >
            <span className="sr-only">Remove filter: agent prompt revision </span>
            {promptFilterLabel ?? "Prompt revision unavailable"}
            <span aria-hidden="true" className="ms-1.5 text-muted">
              ×
            </span>
          </FilterChip>
        ) : null}
        {clearable ? (
          <ButtonLink
            className={cn("ui-button shrink-0 px-3 py-0", FILTER_CONTROL_CLASS)}
            href={clearHref}
            prefetch={false}
            scroll={false}
          >
            Clear filters
          </ButtonLink>
        ) : null}
      </FilterBar>
    </>
  );
}

export function RunsListRefresh({
  label = "Refresh",
  variant = "button",
}: {
  label?: string;
  variant?: "button" | "link";
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      // `bg-transparent` tells `Button` to draw no glass on the text link.
      className={variant === "link" ? "ui-link-action bg-transparent text-xs" : "ui-button"}
      disabled={pending}
      onClick={() => startTransition(() => router.refresh())}
      type="button"
    >
      <ActionButtonLabel idle={label} pending={pending} pendingLabel="Refreshing…" />
    </Button>
  );
}

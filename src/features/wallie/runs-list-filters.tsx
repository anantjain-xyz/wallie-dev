"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";

import { FilterBar, FilterChip, Freshness } from "@/components/insights/filter-bar";
import { FilterSelect } from "@/components/insights/filter-select";
import { formatUtcDateTime } from "@/components/insights/format";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";
import type { RunCatalogQuery } from "@/features/wallie/run-catalog-contracts";
import { RunSessionFilter } from "@/features/wallie/run-session-filter";
import type { RunSessionOption, RunStageOption } from "@/features/wallie/runs-list-options";
import {
  RUN_PROVIDER_LABELS,
  runsListHasFilters,
  runsListPageHref,
} from "@/features/wallie/runs-list-state";
import { cn } from "@/lib/utils";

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
  const { status, provider, sessionId, stageId, agentId } = draft.query;
  const stageUnavailable = stageId && !stages?.some((option) => option.id === stageId);

  function apply(filters: Partial<RunCatalogQuery>, sessionOption = draft.sessionOption) {
    const next = { ...draft.query, ...filters, cursor: undefined };
    startTransition(() => {
      showFilters({ query: next, sessionOption });
      router.push(runsListPageHref(workspaceSlug, next, undefined, factoryQuery), {
        scroll: false,
      });
    });
  }

  return (
    <FilterBar
      freshness={
        <>
          {stages === null ? (
            <p className="text-xs text-muted">Stage choices couldn’t load. Refresh to try again.</p>
          ) : null}
          {loadedAt ? (
            <Freshness action={canRefresh ? <RunsListRefresh variant="link" /> : undefined}>
              Updated {formatUtcDateTime(loadedAt)}
            </Freshness>
          ) : null}
          <span className="sr-only" role="status">
            {pending ? "Loading filtered runs…" : ""}
          </span>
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
        options={[
          { label: "Any", value: "" },
          ...(stageUnavailable ? [{ label: "Stage unavailable", value: stageId }] : []),
          ...(stages ?? []).map((option) => ({ label: option.label, value: option.id })),
        ]}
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
        options={[
          { label: "All", value: "" },
          ...Object.entries(RUN_PROVIDER_LABELS).map(([value, label]) => ({ label, value })),
        ]}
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
      {invalidQuery || runsListHasFilters(draft.query) ? (
        <Link
          className={cn("ui-button shrink-0 px-3 py-0", FILTER_CONTROL_CLASS)}
          href={runsListPageHref(workspaceSlug, { limit: query.limit }, undefined, factoryQuery)}
          prefetch={false}
          scroll={false}
        >
          Clear filters
        </Link>
      ) : null}
    </FilterBar>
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
    <button
      className={variant === "link" ? "ui-link-action text-xs" : "ui-button"}
      disabled={pending}
      onClick={() => startTransition(() => router.refresh())}
      type="button"
    >
      <ActionButtonLabel idle={label} pending={pending} pendingLabel="Refreshing…" />
    </button>
  );
}

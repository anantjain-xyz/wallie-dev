import type { ReactNode } from "react";
import Link from "next/link";

import { formatUtcTimestamp } from "@/components/shared/time-format";
import { TimeDisplay } from "@/components/shared/time-display";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { Status, agentRunStatusValue } from "@/components/ui/status";
import { withFactoryQuery } from "@/features/factories/factory-selection";
import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import type { RunsListData } from "@/features/wallie/runs-list-data";
import { RunsListFilters, RunsListRefresh } from "@/features/wallie/runs-list-filters";
import {
  RUN_PROVIDER_LABELS,
  runCatalogCostLabel,
  runCatalogRowDetail,
  runFromListHref,
  runsListHasFilters,
  runsListPageHref,
} from "@/features/wallie/runs-list-state";
import { workspaceSessionsPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

import styles from "./runs-ledger.module.css";

export function RunsList({
  data,
  initialNow,
  factoryQuery,
  factoryName,
  factorySelector,
}: {
  data: RunsListData;
  initialNow: string;
  factoryQuery?: string;
  factoryName?: string;
  factorySelector?: ReactNode;
}) {
  const { workspaceSlug, query, state } = data;
  const runs = state.kind === "ready" ? state.page.runs : [];
  const latestHref = runsListPageHref(workspaceSlug, query, undefined, factoryQuery);
  const sessionsHref = withFactoryQuery(workspaceSessionsPath(workspaceSlug), factoryQuery);
  const filtered = runsListHasFilters(query);

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={
          <>
            {factorySelector}
            {state.kind === "error" ? null : <RunsListRefresh />}
          </>
        }
        actionsRightOnDesktop
        className="mb-4 sm:mb-5"
        title="Runs"
      />
      <RunsListFilters
        key={factoryQuery}
        factoryQuery={factoryQuery}
        invalidQuery={state.kind === "invalid-query"}
        query={query}
        sessionOption={data.sessionOption}
        stages={data.stages}
        promptFilterLabel={data.promptFilterLabel}
        workspaceId={data.workspaceId}
        workspaceSlug={workspaceSlug}
      />

      <p className="sr-only" role="status">
        {state.kind === "ready"
          ? `${runs.length} ${runs.length === 1 ? "run" : "runs"} on this page`
          : ""}
      </p>
      {state.kind !== "ready" ? (
        <section className="ui-sheet px-6 py-12 text-center" role="alert">
          <h2 className="text-sm font-semibold text-foreground">
            {state.kind === "error"
              ? "Runs couldn’t load"
              : state.kind === "invalid-query"
                ? "Invalid run filters"
                : "This page of runs is unavailable"}
          </h2>
          {state.kind !== "invalid-query" ? (
            <div className="mt-5">
              {state.kind === "error" ? (
                <RunsListRefresh label="Try again" />
              ) : (
                <Link className="ui-button" href={latestHref}>
                  View latest runs
                </Link>
              )}
            </div>
          ) : null}
        </section>
      ) : runs.length === 0 ? (
        <section className="ui-sheet border-dashed px-6 py-14 text-center">
          <h2 className="text-sm font-semibold text-foreground">
            {query.cursor ? "No older runs" : filtered ? "No matching runs" : "No runs yet"}
          </h2>
          {query.cursor ? (
            <Link className="ui-button mt-4" href={latestHref}>
              Latest runs
            </Link>
          ) : filtered ? null : (
            <>
              <p className="mt-2 text-sm text-muted">
                Runs appear here when a session starts work.
              </p>
              <Link className="ui-button mt-4" href={sessionsHref}>
                View sessions
              </Link>
            </>
          )}
        </section>
      ) : (
        <>
          <div className="ui-sheet">
            <div aria-hidden="true" className={cn(styles.columns, styles.columnLabels)}>
              <span>Status</span>
              <span>Work</span>
              <span>Harness</span>
              <span className="text-end">Created</span>
            </div>
            <ol
              aria-label={factoryName ? `Runs in ${factoryName}` : "Runs"}
              className="divide-y divide-border"
            >
              {runs.map((run) => (
                <RunListRow
                  key={run.id}
                  factoryName={data.factoryNames?.[run.factoryId]}
                  initialNow={initialNow}
                  run={run}
                  href={runFromListHref(workspaceSlug, run.id, query, factoryQuery)}
                />
              ))}
            </ol>
          </div>
          {query.cursor || state.page.nextCursor ? (
            <nav aria-label="Run list pages" className="mt-5 flex flex-wrap justify-end gap-2">
              {query.cursor ? (
                <Link className="ui-button" href={latestHref} prefetch={false}>
                  Latest runs
                </Link>
              ) : null}
              {state.page.nextCursor ? (
                <Link
                  className="ui-button"
                  href={runsListPageHref(workspaceSlug, query, state.page.nextCursor, factoryQuery)}
                  prefetch={false}
                >
                  Older runs
                </Link>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </PageContainer>
  );
}

function RunListRow({
  factoryName,
  run,
  href,
  initialNow,
}: {
  factoryName?: string;
  run: WorkspaceRunCatalogItem;
  href: string;
  initialNow: string;
}) {
  const attemptLabel = run.stageOrdinal === null ? null : `Attempt ${run.stageOrdinal}`;
  const detail = runCatalogRowDetail(run);
  const cost = runCatalogCostLabel(run);
  const hasDetail = Boolean(detail.cause || detail.action || detail.superseded);
  return (
    <li
      className={cn(
        styles.columns,
        "group min-w-0 py-3 first:rounded-t-md last:rounded-b-md focus-within:bg-control-hover hover:bg-control-hover",
      )}
    >
      <div className={styles.status}>
        <Status
          compact
          label={
            run.interrupted ? "Interrupted" : run.status === "started" ? "Starting" : undefined
          }
          value={agentRunStatusValue(run.status)}
        />
        {hasDetail ? (
          <p className={styles.detail}>
            {detail.cause ? <span className="text-foreground">{detail.cause}</span> : null}
            {detail.cause && (detail.action || detail.superseded) ? <span>{" · "}</span> : null}
            {detail.action ? (
              <span className="font-medium text-warning">
                {detail.action}
                {detail.retryAt ? (
                  <>
                    {" · "}
                    <TimeDisplay initialNow={initialNow} value={detail.retryAt} />
                  </>
                ) : null}
              </span>
            ) : null}
            {detail.superseded ? <span>Newer attempt exists</span> : null}
          </p>
        ) : null}
      </div>
      <div className={cn(styles.work, "min-w-0")}>
        <Link
          aria-label={`${run.sessionTitle} — ${run.stageName ?? "Session"}, ${attemptLabel?.toLowerCase() ?? `created ${formatUtcTimestamp(run.createdAt)}`}`}
          className="type-body rounded-sm font-semibold text-foreground [overflow-wrap:anywhere] group-hover:text-accent"
          href={href}
          prefetch={false}
        >
          {run.sessionTitle}
        </Link>
        <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-1 text-xs text-muted">
          <span className="inline-flex min-w-0 max-w-full items-baseline gap-x-1 whitespace-nowrap">
            <Link
              aria-label={`Session #${run.sessionNumber}`}
              className="shrink-0 rounded-sm hover:text-foreground"
              href={run.sessionRunHref}
            >
              #{run.sessionNumber}
            </Link>
            <span aria-hidden="true" className="shrink-0">
              ·
            </span>
            <span className="min-w-0 truncate">{run.stageName ?? "Session run"}</span>
            {attemptLabel ? (
              <>
                <span aria-hidden="true" className="shrink-0">
                  ·
                </span>
                <span className="shrink-0">{attemptLabel}</span>
              </>
            ) : null}
          </span>
          {factoryName ? (
            <span className="inline-flex min-w-0 max-w-full items-baseline gap-x-1">
              <span aria-hidden="true" className="shrink-0">
                ·
              </span>
              <span className="min-w-0 [overflow-wrap:anywhere]">{factoryName}</span>
            </span>
          ) : null}
        </div>
      </div>
      <div className="type-secondary flex min-w-0 flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere] lg:block">
        <span className="sr-only">Harness: </span>
        <span>{RUN_PROVIDER_LABELS[run.modelProvider] ?? run.modelProvider}</span>
        <span className="text-xs text-muted lg:block">{run.modelName}</span>
      </div>
      <div className="type-secondary min-w-0 text-end text-muted tabular-nums [overflow-wrap:anywhere]">
        <span className="sr-only">Created: </span>
        <TimeDisplay initialNow={initialNow} value={run.createdAt} variant="relative" />
        {cost ? <p className="text-xs">{cost}</p> : null}
      </div>
    </li>
  );
}

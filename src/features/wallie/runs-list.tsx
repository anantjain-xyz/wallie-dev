import type { ReactNode } from "react";
import Link from "next/link";

import { formatUtcDay, formatUtcTime } from "@/components/insights/format";
import { formatUtcTimestamp } from "@/components/shared/time-format";
import { TimeDisplay } from "@/components/shared/time-display";
import { ButtonLink } from "@/components/ui/button";
import { ContentSection, EmptyState } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { Status, agentRunStatusValue } from "@/components/ui/status";
import { withFactoryQuery } from "@/features/factories/factory-selection";
import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import type { RunsListData } from "@/features/wallie/runs-list-data";
import { RunsListFilters, RunsListRefresh } from "@/features/wallie/runs-list-filters";
import { LiveRunDuration } from "@/features/wallie/run-live-duration";
import {
  RunsInFlightCounts,
  RunsInFlightSection,
  RunsListVerdict,
} from "@/features/wallie/runs-list-in-flight";
import {
  RUN_PROVIDER_LABELS,
  isRunActive,
  runCatalogCostCell,
  runCatalogRowDetail,
  runDurationLabel,
  runFromListHref,
  runStatusLabel,
  runsListHasFilters,
  runsListPageHref,
} from "@/features/wallie/runs-list-state";
import { workspaceSessionsPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

// Below md each row becomes two lines: what ran and when; then #n, stage and attempt, status and
// duration; plus one cause line when there is one. The run and status cells dissolve
// (`display: contents`) so their parts sit on the row grid, and the whole row opens the run.
const TABLE_CLASS =
  "w-full border-collapse text-[13px] max-md:block max-md:[&_tbody]:block max-md:[&_thead]:sr-only";
const ROW_CLASS =
  "border-b border-border last:border-b-0 align-top hover:bg-control-hover focus-within:bg-control-hover max-md:relative max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto_auto] max-md:items-center max-md:gap-x-3 max-md:gap-y-0.5 max-md:px-4 max-md:py-2.5";
const CELL_CLASS = "min-w-0 px-3 py-3 max-md:p-0 [overflow-wrap:anywhere]";
// `overflow-wrap: anywhere` lets auto table layout shrink a column to one character, so the wide
// title column would squeeze short figures into mid-number breaks. Figures keep their own width.
const NUMERIC_CELL_CLASS = cn(CELL_CLASS, "tabular-nums md:whitespace-nowrap md:text-right");
// Phone rows drop the inline labels too; the figures keep their names for assistive tech.
const MOBILE_LABEL_CLASS = "sr-only";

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
  const clearHref = runsListPageHref(
    workspaceSlug,
    { limit: query.limit },
    undefined,
    factoryQuery,
  );
  const sessionsHref = withFactoryQuery(workspaceSessionsPath(workspaceSlug), factoryQuery);
  const filtered = runsListHasFilters(query);
  const firstRun = state.kind === "ready" && !runs.length && !filtered && !query.cursor;
  const scope = { workspaceSlug, query, factoryQuery, now: initialNow };

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={factorySelector}
        actionsRightOnDesktop
        className="mb-4 sm:mb-5"
        description={
          <span className="max-md:hidden">
            Every agent attempt, one row each. See what is in flight now, then open a run for its
            timeline, budget and transcript.
          </span>
        }
        title="Runs"
      />
      <RunsListFilters
        key={factoryQuery}
        canRefresh={state.kind !== "error"}
        factoryQuery={factoryQuery}
        invalidQuery={state.kind === "invalid-query"}
        loadedAt={state.kind === "ready" ? initialNow : undefined}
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
        <RunsListNotice
          action={
            state.kind === "error" ? (
              <RunsListRefresh label="Try again" />
            ) : state.kind === "invalid-query" ? (
              <ButtonLink className="ui-button" href={clearHref} prefetch={false}>
                Clear filters
              </ButtonLink>
            ) : (
              <ButtonLink className="ui-button" href={latestHref}>
                View latest runs
              </ButtonLink>
            )
          }
          alert
          description={
            state.kind === "error"
              ? "The run list could not be read. Nothing here means there are no runs."
              : state.kind === "invalid-query"
                ? "This address has a filter value Wallie doesn’t recognize."
                : "This page link is out of date or belongs to other filters."
          }
          title={
            state.kind === "error"
              ? "Runs couldn’t load"
              : state.kind === "invalid-query"
                ? "Invalid run filters"
                : "This page of runs is unavailable"
          }
        />
      ) : firstRun ? (
        <EmptyState
          action={
            <ButtonLink className="ui-button" href={sessionsHref}>
              View sessions
            </ButtonLink>
          }
          description="Each agent attempt shows up here once a session gets moving. Start from a prompt to put a run on the board."
          headingAs="h2"
          illustration="runs-idle"
          title="No runs on the board yet"
        />
      ) : (
        <div className="space-y-4 md:space-y-8">
          {data.inFlight?.kind === "ready" ? (
            <RunsListVerdict inFlight={data.inFlight} now={initialNow} />
          ) : null}
          {data.inFlight ? (
            <>
              <RunsInFlightSection
                className="max-md:hidden"
                factoryNames={data.factoryNames}
                inFlight={data.inFlight}
                scope={scope}
              />
              <RunsInFlightCounts className="md:hidden" inFlight={data.inFlight} scope={scope} />
            </>
          ) : null}
          <ContentSection
            description={
              <span className="max-md:hidden">
                One row per attempt, newest first. Open a run to see its timeline, budget and
                transcript.
              </span>
            }
            headingId="runs-table-heading"
            id="runs-table"
            title={query.cursor ? "Older runs" : "All runs"}
          >
            {runs.length === 0 ? (
              <EmptyState
                action={
                  query.cursor ? (
                    <ButtonLink className="ui-button" href={latestHref}>
                      Latest runs
                    </ButtonLink>
                  ) : (
                    <ButtonLink className="ui-button" href={clearHref} prefetch={false}>
                      Clear filters
                    </ButtonLink>
                  )
                }
                description={
                  query.cursor
                    ? "You’ve reached the bottom of the run history."
                    : "Try widening or clearing your filters to bring runs back into view."
                }
                headingAs="h2"
                illustration={query.cursor ? "page-end" : "search-empty"}
                title={query.cursor ? "No older runs" : "No runs match these filters"}
              />
            ) : (
              <div className="ui-sheet min-w-0">
                <div className="md:overflow-x-auto">
                  <table
                    aria-label={factoryName ? `Runs in ${factoryName}` : "Runs"}
                    className={TABLE_CLASS}
                  >
                    <thead>
                      <tr className="type-annotation border-b border-border text-left font-semibold uppercase tracking-[0.06em] text-muted">
                        <th className="px-3 py-2.5 ps-4 sm:ps-5" scope="col">
                          Run
                        </th>
                        <th className="px-3 py-2.5" scope="col">
                          Status
                        </th>
                        <th className="px-3 py-2.5" scope="col">
                          Harness
                        </th>
                        <th className="px-3 py-2.5 text-right" scope="col">
                          Duration
                        </th>
                        <th className="px-3 py-2.5 text-right" scope="col">
                          Cost
                        </th>
                        <th className="px-3 py-2.5 pe-4 text-right sm:pe-5" scope="col">
                          Started
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.map((run) => (
                        <RunListRow
                          key={run.id}
                          factoryName={data.factoryNames?.[run.factoryId]}
                          initialNow={initialNow}
                          run={run}
                          href={runFromListHref(workspaceSlug, run.id, query, factoryQuery)}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 sm:px-5">
                  <p className="type-annotation text-muted">
                    {runs.length} {runs.length === 1 ? "run" : "runs"} on this page. Times are UTC.
                  </p>
                  {query.cursor || state.page.nextCursor ? (
                    <nav aria-label="Run list pages" className="flex flex-wrap gap-2">
                      {query.cursor ? (
                        <ButtonLink className="ui-button" href={latestHref} prefetch={false}>
                          Latest runs
                        </ButtonLink>
                      ) : null}
                      {state.page.nextCursor ? (
                        <ButtonLink
                          className="ui-button"
                          href={runsListPageHref(
                            workspaceSlug,
                            query,
                            state.page.nextCursor,
                            factoryQuery,
                          )}
                          prefetch={false}
                        >
                          Older runs
                        </ButtonLink>
                      ) : null}
                    </nav>
                  ) : null}
                </div>
              </div>
            )}
          </ContentSection>
        </div>
      )}
    </PageContainer>
  );
}

function RunsListNotice({
  action,
  alert = false,
  description,
  title,
}: {
  action?: ReactNode;
  alert?: boolean;
  description?: ReactNode;
  title: string;
}) {
  return (
    <section className="ui-sheet space-y-3 p-4 sm:p-5" role={alert ? "alert" : undefined}>
      <h2 className="type-section-title">{title}</h2>
      {description ? <p className="type-secondary max-w-[65ch] text-muted">{description}</p> : null}
      {action ? <div className="flex flex-wrap gap-2">{action}</div> : null}
    </section>
  );
}

function startedLabel(value: string, now: string) {
  return formatUtcDay(value) === formatUtcDay(now)
    ? formatUtcTime(value)
    : `${formatUtcDay(value)}, ${formatUtcTime(value)}`;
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
  const cost = runCatalogCostCell(run);
  const hasDetail = Boolean(detail.cause || detail.action || detail.superseded);
  const duration = runDurationLabel(run, initialNow);
  return (
    <tr className={ROW_CLASS}>
      <td className={cn(CELL_CLASS, "ps-4 max-md:contents sm:ps-5")}>
        {/* Unlayered coarse-pointer CSS gives labelled links 44px; the stretched row is the target. */}
        <Link
          aria-label={`${run.sessionTitle} — ${run.stageName ?? "Session"}, ${attemptLabel?.toLowerCase() ?? `created ${formatUtcTimestamp(run.createdAt)}`}`}
          className="type-body rounded-content font-semibold text-foreground hover:text-accent max-md:col-span-2 max-md:row-start-1 max-md:block max-md:min-h-0! max-md:min-w-0! max-md:truncate max-md:after:absolute max-md:after:inset-0"
          href={href}
          prefetch={false}
        >
          {run.sessionTitle}
        </Link>
        <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-1 text-xs text-muted max-md:col-start-1 max-md:row-start-2 max-md:mt-0 max-md:flex-nowrap">
          <span className="inline-flex min-w-0 max-w-full items-baseline gap-x-1 whitespace-nowrap">
            {/* On a phone the whole row opens the run; its session is one tap further. */}
            <Link
              aria-label={`Session #${run.sessionNumber}`}
              className="shrink-0 rounded-content hover:text-foreground max-md:hidden"
              href={run.sessionRunHref}
            >
              #{run.sessionNumber}
            </Link>
            <span aria-hidden="true" className="shrink-0 font-mono md:hidden">
              #{run.sessionNumber}
            </span>
            <span aria-hidden="true" className="shrink-0">
              ·
            </span>
            {/* On a narrow phone row the stage keeps its name; the attempt gives way first. */}
            <span className="min-w-0 truncate max-md:max-w-[50%] max-md:shrink-0">
              {run.stageName ?? "Session run"}
            </span>
            {attemptLabel ? (
              <>
                <span aria-hidden="true" className="shrink-0">
                  ·
                </span>
                <span className="shrink-0 max-md:min-w-0 max-md:shrink max-md:truncate">
                  {attemptLabel}
                </span>
              </>
            ) : null}
          </span>
          {factoryName ? (
            <span className="inline-flex min-w-0 max-w-full items-baseline gap-x-1 max-md:hidden">
              <span aria-hidden="true" className="shrink-0">
                ·
              </span>
              <span className="min-w-0 [overflow-wrap:anywhere]">{factoryName}</span>
            </span>
          ) : null}
        </div>
      </td>
      <td className={cn(CELL_CLASS, "max-md:contents")}>
        <Status
          className="max-md:col-start-2 max-md:row-start-2 max-md:justify-self-end"
          compact
          label={runStatusLabel(run)}
          value={agentRunStatusValue(run.status)}
        />
        {hasDetail ? (
          <p className="mt-1 text-xs text-muted max-md:col-span-3 max-md:row-start-3 max-md:mt-0 max-md:truncate">
            {detail.cause ? <span className="text-foreground">{detail.cause}</span> : null}
            {detail.causeText ? <span className="md:hidden">: {detail.causeText}</span> : null}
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
      </td>
      <td className={cn(CELL_CLASS, "max-md:hidden")}>
        <span className={MOBILE_LABEL_CLASS}>Harness</span>
        <span>{RUN_PROVIDER_LABELS[run.modelProvider] ?? run.modelProvider}</span>
        <span className="block text-xs text-muted">{run.modelName}</span>
      </td>
      <td
        className={cn(
          NUMERIC_CELL_CLASS,
          "max-md:col-start-3 max-md:row-start-2 max-md:text-right max-md:font-mono max-md:text-xs max-md:text-muted",
          // A queued row already says so in its status; "not started" stays a desktop cell.
          !run.startedAt && "max-md:hidden",
        )}
      >
        <span className={MOBILE_LABEL_CLASS}>Duration</span>
        <span className={cn(!run.startedAt || duration === "unavailable" ? "text-muted" : "")}>
          {run.startedAt && !run.finishedAt && isRunActive(run.status) ? (
            <LiveRunDuration initialNow={initialNow} startedAt={run.startedAt} style="short" />
          ) : (
            duration
          )}
        </span>
      </td>
      <td className={cn(NUMERIC_CELL_CLASS, "max-md:hidden")}>
        <span className={MOBILE_LABEL_CLASS}>Cost</span>
        <span className={cost.known ? undefined : "text-muted"}>{cost.value}</span>
        {cost.note ? <span className="block text-xs text-muted">{cost.note}</span> : null}
      </td>
      <td
        className={cn(
          NUMERIC_CELL_CLASS,
          "pe-4 max-md:col-start-3 max-md:row-start-1 max-md:text-right sm:pe-5",
        )}
      >
        <span className={MOBILE_LABEL_CLASS}>Started</span>
        {/* A phone row keeps only the age; the absolute start is on the run page. */}
        {run.startedAt ? (
          <span className="max-md:hidden">{startedLabel(run.startedAt, initialNow)}</span>
        ) : (
          <span className="text-muted max-md:hidden">not started</span>
        )}
        <span className="block text-xs text-muted">
          {run.startedAt ? null : (
            <span className="max-md:hidden">
              {run.status === "queued" ? "queued " : "created "}
            </span>
          )}
          <TimeDisplay
            initialNow={initialNow}
            value={run.startedAt ?? run.createdAt}
            variant="relative"
          />
        </span>
      </td>
    </tr>
  );
}

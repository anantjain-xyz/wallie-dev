import { Suspense, type ReactNode } from "react";

import { formatUtcDateTime, formatUtcRange } from "@/components/insights/format";
import { BackLink } from "@/components/ui/back-link";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { ScoreTrendPanelData } from "@/lib/factory-evaluations/score-trends";
import { workspaceAnalyticsPath, workspaceInboxPath } from "@/lib/routes";
import { cn } from "@/lib/utils";

import type { loadAnalyticsEvidence, loadAnalyticsPeriods } from "./analytics-data";
import { AnalyticsCost } from "./analytics-cost";
import type { AnalyticsExportFilters } from "./analytics-export-contracts";
import { AnalyticsExportMenu } from "./analytics-export-controls";
import { AnalyticsFilterBar, type AnalyticsPreset } from "./analytics-filter-bar";
import { DEFAULT_ANALYTICS_DAYS, DEFAULT_ANALYTICS_PRESET } from "./analytics-filter-model";
import { type AnalyticsLabels, throughputLabel } from "./analytics-labels";
import { analyticsNextSteps, flowOf, periodDays, type Periods } from "./analytics-model";
import {
  analyticsCoreFields,
  analyticsEvidenceFields,
  analyticsFieldsHref,
  applyAnalyticsFields,
} from "./analytics-navigation";
import { AnalyticsNextSteps } from "./analytics-next-steps";
import { AnalyticsOutcomes, AnalyticsVerdict } from "./analytics-outcomes";
import { AnalyticsQuality, scorerSignal, type ScorerPanel } from "./analytics-quality";
import type { AnalyticsQuery } from "./analytics-query";
import { AnalyticsSpeed } from "./analytics-speed";
import { AnalyticsThroughput } from "./analytics-throughput";
import type { AnalyticsSectionProps } from "./analytics-ui";
import { AnalyticsEvidence, evidenceBackHref, evidenceTitles } from "./analytics-view-evidence";
import { type AnalyticsHref, analyticsCohortHref } from "./analytics-view-shared";

type PeriodsRead = ReturnType<typeof loadAnalyticsPeriods>;
type Fields = Record<string, string | undefined>;

const DAY_MS = 86_400_000;
const PRESET_DAYS = [7, 30, 90] as const;

export const ANALYTICS_DESCRIPTION =
  "What this factory delivered, how fast, at what cost, and whether the work held up.";

/** Links and filter state shared by the page frame and its sections. */
export function analyticsLinks({
  workspaceSlug,
  factoryId,
  query,
  scorerFields,
}: {
  workspaceSlug: string;
  factoryId: string;
  query: AnalyticsQuery;
  scorerFields: Fields;
}) {
  const action = workspaceAnalyticsPath(workspaceSlug);
  const core = analyticsCoreFields(factoryId, query);
  const evidence = analyticsEvidenceFields(query.evidence);
  const href: AnalyticsHref = (selection) =>
    analyticsCohortHref(workspaceSlug, factoryId, query, selection, scorerFields);
  const fieldsHref: AnalyticsSectionProps["fieldsHref"] = (changes) =>
    analyticsFieldsHref(action, applyAnalyticsFields(changes, core, {}, scorerFields));
  const retry = analyticsFieldsHref(action, { ...core, ...evidence, ...scorerFields });
  return { action, core, href, fieldsHref, retry };
}

/** 7d / 30d / 90d end on the default end (today, UTC); 7d is the default and needs no dates. */
export function analyticsPresets(
  query: AnalyticsQuery,
  fieldsHref: AnalyticsSectionProps["fieldsHref"],
  search: { from?: unknown; to?: unknown },
  now = new Date(),
): { presets: AnalyticsPreset[]; preset: string } {
  const end = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const presets = PRESET_DAYS.map((days) => {
    const from = day(end - days * DAY_MS);
    const to = day(end);
    const changes =
      days === DEFAULT_ANALYTICS_DAYS ? { from: undefined, to: undefined } : { from, to };
    return {
      value: `${days}d`,
      label: `${days}d`,
      href: fieldsHref(changes),
      days,
      changes,
      rangeLabel: formatUtcRange(from, to, { endExclusive: true }),
    };
  });
  const explicit = search.from !== undefined || search.to !== undefined;
  const days = periodDays(query);
  const preset = !explicit
    ? DEFAULT_ANALYTICS_PRESET
    : Date.parse(query.to) === end && PRESET_DAYS.some((value) => value === days)
      ? `${days}d`
      : "custom";
  return { presets, preset };
}

const freshnessDots = {
  bad: "bg-viz-bad",
  good: "bg-viz-good",
  idle: "bg-viz-idle",
  warn: "bg-viz-warn",
} as const;

const FRESHNESS_LINK =
  "inline-flex min-h-11 items-center gap-1.5 text-xs leading-4 text-muted underline-offset-2 hover:text-foreground hover:underline md:min-h-9";

/**
 * How current the numbers are, beside Export: a short muted link to Data
 * health. Ready data says only when it was updated; any other state keeps the
 * fuller sentence and a warning colour, because the numbers may be behind.
 */
async function FreshnessStatus({ periodsRead }: { periodsRead: PeriodsRead }) {
  const { primary } = await periodsRead;
  const flow = flowOf(primary);
  const link = (tone: keyof typeof freshnessDots, text: string) => (
    // An explicit name: a visually hidden suffix span is laid out apart from
    // the text, so browsers would read "UTC . See Data health".
    <a aria-label={`${text}. See Data health`} className={FRESHNESS_LINK} href="#data-health">
      <i aria-hidden="true" className={cn("h-2 w-2 shrink-0 rounded-full", freshnessDots[tone])} />
      <span>{text}</span>
    </a>
  );
  if (!flow) return link("warn", "Flow and delivery timing couldn’t load");
  const { status, sourceSnapshotAt } = flow.freshness;
  const asOf = sourceSnapshotAt ? formatUtcDateTime(sourceSnapshotAt) : null;
  if (status === "ready" && asOf) return link("good", `Updated ${asOf}`);
  const state = {
    building: "updating",
    paused: "processing paused",
    failed: "update failed",
    unavailable: "not processed yet",
    ready: "not processed yet",
  }[status];
  return link(
    status === "failed" ? "bad" : status === "building" ? "idle" : "warn",
    asOf ? `Flow and delivery ${state}; showing data as of ${asOf}` : `Flow and delivery ${state}`,
  );
}

async function FilterRow({
  environmentsRead,
  ...props
}: Omit<Parameters<typeof AnalyticsFilterBar>[0], "environments"> & {
  environmentsRead: Promise<string[] | null>;
}) {
  const environments = await environmentsRead;
  return <AnalyticsFilterBar {...props} environments={environments} />;
}

function SectionFallback({ title, collapsed = false }: { title: string; collapsed?: boolean }) {
  return (
    <div aria-busy="true" className={cn("space-y-4", collapsed && "max-sm:py-3.5")}>
      <h2 className="type-section-title text-muted">{title}</h2>
      {/* A section that loads closed on phones keeps to its summary row's height. */}
      <div className={cn("ui-sheet h-40 animate-pulse", collapsed && "max-sm:hidden")} />
    </div>
  );
}

function exportFilters(query: AnalyticsQuery): AnalyticsExportFilters {
  return {
    from: query.from.slice(0, 10),
    to: query.to.slice(0, 10),
    compare: query.comparison ? "previous" : undefined,
    dimension: query.dimension,
    environment: query.environment ?? undefined,
  };
}

function ExportMenu({
  workspaceId,
  factoryId,
  query,
}: {
  workspaceId: string;
  factoryId: string;
  query: AnalyticsQuery;
}) {
  const filters = exportFilters(query);
  return (
    <AnalyticsExportMenu
      factoryId={factoryId}
      filters={filters}
      key={JSON.stringify([workspaceId, factoryId, filters])}
      workspaceId={workspaceId}
    />
  );
}

/**
 * The header both views share. The report and an evidence view render the
 * same element structure here, so moving between them with the same filters
 * keeps the Export control mounted along with its receipt or pending request.
 */
function AnalyticsHeader({
  back,
  selector,
  status = null,
  exportMenu,
  title,
  description,
  compactOnPhone = false,
}: {
  back: ReactNode;
  selector: ReactNode;
  /** How current the data is, shown just before Export. */
  status?: ReactNode;
  exportMenu: ReactNode;
  title: string;
  description: string;
  /**
   * Below sm the active Analytics tab already names the page: keep the title
   * for assistive tech only, drop the description, and put the actions on
   * the title row.
   */
  compactOnPhone?: boolean;
}) {
  return (
    <>
      {back}
      <PageHeader
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {selector}
            {status}
            {/* On phones the report's filter summary row carries Export instead. */}
            <div className={cn(compactOnPhone && "max-sm:hidden")}>{exportMenu}</div>
          </div>
        }
        actionsRightOnDesktop
        className={cn(
          "mb-5",
          compactOnPhone &&
            "max-sm:mb-4 max-sm:justify-end max-sm:[&_h1]:sr-only max-sm:[&>div:first-child>p]:hidden",
          // Nothing is left to show on the phone header row.
          compactOnPhone && !selector && !status && "max-sm:mb-0",
        )}
        description={description}
        title={title}
      />
    </>
  );
}

type SectionReads = {
  periodsRead: PeriodsRead;
  labelsRead: Promise<AnalyticsLabels>;
  scorerRead: Promise<ScoreTrendPanelData | null>;
  /** Null when the viewer can't read the routing canary or none is running. */
  canary: ReactNode;
  canaryAlertHref: Promise<string | undefined>;
  dataHealth: ReactNode;
};

export function AnalyticsView({
  workspaceId,
  workspaceSlug,
  factory,
  factorySelector,
  query,
  search,
  scorerFields,
  environmentsRead,
  reads,
}: {
  workspaceId: string;
  workspaceSlug: string;
  factory: FactorySelectionOption;
  factorySelector?: ReactNode;
  query: AnalyticsQuery;
  search: { from?: unknown; to?: unknown };
  scorerFields: Fields;
  environmentsRead: Promise<string[] | null>;
  reads: SectionReads;
}) {
  const links = analyticsLinks({ workspaceSlug, factoryId: factory.id, query, scorerFields });
  const { presets, preset } = analyticsPresets(query, links.fieldsHref, search);
  const days = periodDays(query);
  const exportMenu = <ExportMenu factoryId={factory.id} query={query} workspaceId={workspaceId} />;
  const filterProps = {
    action: links.action,
    core: links.core,
    scorer: scorerFields,
    presets,
    preset,
    rangeLabel: formatUtcRange(query.from, query.to, { endExclusive: true }),
    days,
    comparing: Boolean(query.comparison),
  };
  const inbox = (kind: "clarification" | "review") =>
    workspaceInboxPath(workspaceSlug, { factory: factory.id, kind });
  const sectionBase = { query, href: links.href, fieldsHref: links.fieldsHref };
  const scorerPanel = (data: ScoreTrendPanelData | null): ScorerPanel => ({
    data,
    revisionHref: (revisionId) =>
      `${analyticsFieldsHref(links.action, { ...links.core, scorerRevision: revisionId })}#scorer-trends`,
  });

  return (
    <PageContainer>
      <AnalyticsHeader
        back={null}
        compactOnPhone
        description={
          factorySelector ? ANALYTICS_DESCRIPTION : `${factory.name}. ${ANALYTICS_DESCRIPTION}`
        }
        exportMenu={exportMenu}
        selector={factorySelector}
        status={
          // Its own boundary, so the header never waits on the report.
          <Suspense
            fallback={
              <span className="inline-flex min-h-11 items-center text-xs leading-4 text-muted md:min-h-9">
                Checking data…
              </span>
            }
          >
            <FreshnessStatus periodsRead={reads.periodsRead} />
          </Suspense>
        }
        title="Analytics"
      />
      {/* One control row: 44px on touch, 36px from md. */}
      <Suspense fallback={<div className="mb-6 h-11 md:h-9" />}>
        <FilterRow {...filterProps} exportMenu={exportMenu} environmentsRead={environmentsRead} />
      </Suspense>
      <Suspense
        fallback={
          <div className="mb-8 h-[74px] animate-pulse rounded-content border border-border" />
        }
      >
        <Await read={reads.periodsRead}>
          {(periods) => (
            <AnalyticsVerdict
              links={{ reviews: inbox("review"), retry: links.retry }}
              periods={periods}
              query={query}
            />
          )}
        </Await>
      </Suspense>
      {/*
        Daily glance first (outcomes, what to do next, whether the work holds
        up), then the deep analysis, which collapses to summary rows on phones.
      */}
      <div className="space-y-10">
        <Suspense fallback={<SectionFallback title="Outcomes" />}>
          <Await read={reads.periodsRead}>
            {(periods) => <AnalyticsOutcomes periods={periods} query={query} />}
          </Await>
        </Suspense>
        <Suspense fallback={null}>
          <Await read={Promise.all([reads.periodsRead, reads.scorerRead, reads.canaryAlertHref])}>
            {([periods, scorer, routingAlertHref]) => (
              <AnalyticsNextSteps
                steps={analyticsNextSteps({
                  periods,
                  links: {
                    reviews: inbox("review"),
                    clarifications: inbox("clarification"),
                    reverts: links.href({ metric: "revert", period: "primary", facet: "verified" }),
                  },
                  scorer: scorerSignal(scorer, workspaceSlug, query),
                  routingAlertHref,
                })}
              />
            )}
          </Await>
        </Suspense>
        <Suspense fallback={<SectionFallback title="Is the work holding up" />}>
          <Await read={Promise.all([reads.periodsRead, reads.scorerRead])}>
            {([periods, scorer]) => (
              <AnalyticsQuality
                {...sectionBase}
                factoryId={factory.id}
                labels={EMPTY_LABELS}
                periods={periods}
                scorer={scorerPanel(scorer)}
                workspaceSlug={workspaceSlug}
              />
            )}
          </Await>
        </Suspense>
        {reads.canary}
        <div className="space-y-10 max-sm:space-y-0 max-sm:divide-y max-sm:divide-border max-sm:border-y max-sm:border-border max-sm:[&>details[open]]:pb-6">
          <Suspense fallback={<SectionFallback collapsed title="What produced the merges" />}>
            <Await read={Promise.all([reads.periodsRead, reads.labelsRead])}>
              {([periods, labels]) => (
                <AnalyticsThroughput {...sectionBase} labels={labels} periods={periods} />
              )}
            </Await>
          </Suspense>
          <Suspense fallback={<SectionFallback collapsed title="Where the time goes" />}>
            <Await read={reads.periodsRead}>
              {(periods) => (
                <AnalyticsSpeed {...sectionBase} labels={EMPTY_LABELS} periods={periods} />
              )}
            </Await>
          </Suspense>
          <Suspense fallback={<SectionFallback collapsed title="What it costs" />}>
            <Await read={reads.periodsRead}>
              {(periods) => (
                <AnalyticsCost {...sectionBase} labels={EMPTY_LABELS} periods={periods} />
              )}
            </Await>
          </Suspense>
          {reads.dataHealth}
        </div>
      </div>
    </PageContainer>
  );
}

const EMPTY_LABELS: AnalyticsLabels = { buckets: new Map(), runStages: new Map() };

/** Renders its children once a read settles; each use sits in its own Suspense boundary. */
async function Await<T>({
  read,
  children,
}: {
  read: Promise<T>;
  children: (value: T) => ReactNode;
}) {
  return children(await read);
}

/** The focused view behind one number. Reads only what the evidence needs. */
export function AnalyticsEvidenceView({
  workspaceId,
  workspaceSlug,
  factory,
  query,
  scorerFields,
  periodsRead,
  evidenceRead,
  labelsRead,
}: {
  workspaceId: string;
  workspaceSlug: string;
  factory: FactorySelectionOption;
  query: AnalyticsQuery & { evidence: NonNullable<AnalyticsQuery["evidence"]> };
  scorerFields: Fields;
  periodsRead: PeriodsRead;
  evidenceRead: ReturnType<typeof loadAnalyticsEvidence>;
  labelsRead: Promise<AnalyticsLabels>;
}) {
  const links = analyticsLinks({ workspaceSlug, factoryId: factory.id, query, scorerFields });
  const selection = query.evidence;
  return (
    <PageContainer>
      <AnalyticsHeader
        back={
          <BackLink
            className="mb-2 text-[13px] text-muted hover:text-foreground"
            href={evidenceBackHref(links.href, selection.metric)}
            prefetch={false}
          >
            Analytics
          </BackLink>
        }
        description={`${factory.name}. The records behind this number, 25 at a time.`}
        exportMenu={<ExportMenu factoryId={factory.id} query={query} workspaceId={workspaceId} />}
        selector={null}
        title={evidenceTitles[selection.metric]}
      />
      <Suspense fallback={<SectionFallback title="Loading evidence…" />}>
        <Await read={Promise.all([periodsRead, evidenceRead, labelsRead])}>
          {([periods, evidence, labels]) => (
            <AnalyticsEvidence
              bucketLabel={bucketLabel(query, periods, labels)}
              evidence={evidence}
              href={links.href}
              labels={labels}
              periods={periods}
              query={query}
              workspaceSlug={workspaceSlug}
            />
          )}
        </Await>
      </Suspense>
    </PageContainer>
  );
}

function bucketLabel(query: AnalyticsQuery, periods: Periods, labels: AnalyticsLabels) {
  const bucket = query.evidence?.metric === "throughput" ? query.evidence.bucket : null;
  if (!bucket) return undefined;
  const recorded = [periods.primary, periods.comparison]
    .flatMap((period) =>
      period?.throughput.status === "ready" ? period.throughput.data.buckets : [],
    )
    .find(({ key }) => key === bucket)?.label;
  return recorded ? throughputLabel(labels.buckets, query.dimension, bucket, recorded) : undefined;
}

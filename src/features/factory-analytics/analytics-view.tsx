import { Suspense, type ReactNode } from "react";

import { Freshness } from "@/components/insights/filter-bar";
import { formatUtcDateTime, formatUtcRange } from "@/components/insights/format";
import { BackLink } from "@/components/ui/back-link";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { ScoreTrendPanelData } from "@/lib/factory-evaluations/score-trends";
import { workspaceAnalyticsPath, workspaceInboxPath } from "@/lib/routes";

import type { loadAnalyticsEvidence, loadAnalyticsPeriods } from "./analytics-data";
import { AnalyticsCost } from "./analytics-cost";
import type { AnalyticsExportFilters } from "./analytics-export-contracts";
import { AnalyticsExportMenu } from "./analytics-export-controls";
import { AnalyticsFilterBar, type AnalyticsPreset } from "./analytics-filter-bar";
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

/** 7d / 30d / 90d end on the default end (today, UTC); 30d is the default and needs no dates. */
export function analyticsPresets(
  query: AnalyticsQuery,
  fieldsHref: AnalyticsSectionProps["fieldsHref"],
  search: { from?: unknown; to?: unknown },
  now = new Date(),
): { presets: AnalyticsPreset[]; preset: string } {
  const end = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const presets = PRESET_DAYS.map((days) => ({
    value: `${days}d`,
    label: `${days}d`,
    href:
      days === 30
        ? fieldsHref({ from: undefined, to: undefined })
        : fieldsHref({ from: day(end - days * DAY_MS), to: day(end) }),
  }));
  const explicit = search.from !== undefined || search.to !== undefined;
  const days = periodDays(query);
  const preset = !explicit
    ? "30d"
    : Date.parse(query.to) === end && PRESET_DAYS.some((value) => value === days)
      ? `${days}d`
      : "custom";
  return { presets, preset };
}

/** The caption under the filter row: how current the numbers are, linking to Data health. */
async function FreshnessCaption({ periodsRead }: { periodsRead: PeriodsRead }) {
  const { primary } = await periodsRead;
  const flow = flowOf(primary);
  const link = (
    <a className="underline underline-offset-2 hover:text-foreground" href="#data-health">
      Data health
    </a>
  );
  if (!flow)
    return (
      <Freshness action={link} tone="warn">
        Flow and delivery timing couldn’t load
      </Freshness>
    );
  const { status, sourceSnapshotAt } = flow.freshness;
  const asOf = sourceSnapshotAt ? formatUtcDateTime(sourceSnapshotAt) : null;
  if (status === "ready" && asOf)
    return (
      <Freshness action={link} tone="good">
        {`Flow and delivery current as of ${asOf}`}
      </Freshness>
    );
  const state = {
    building: "updating",
    paused: "processing paused",
    failed: "update failed",
    unavailable: "not processed yet",
    ready: "not processed yet",
  }[status];
  return (
    <Freshness
      action={link}
      tone={status === "failed" ? "bad" : status === "building" ? "idle" : "warn"}
    >
      {asOf
        ? `Flow and delivery ${state}; showing data as of ${asOf}`
        : `Flow and delivery ${state}`}
    </Freshness>
  );
}

async function FilterRow({
  environmentsRead,
  periodsRead,
  ...props
}: Omit<Parameters<typeof AnalyticsFilterBar>[0], "environments" | "freshness"> & {
  environmentsRead: Promise<string[] | null>;
  periodsRead: PeriodsRead;
}) {
  const environments = await environmentsRead;
  return (
    <AnalyticsFilterBar
      {...props}
      environments={environments}
      freshness={
        <Suspense fallback={<p className="text-xs leading-4 text-muted">Checking data…</p>}>
          <FreshnessCaption periodsRead={periodsRead} />
        </Suspense>
      }
    />
  );
}

function SectionFallback({ title }: { title: string }) {
  return (
    <div aria-busy="true" className="space-y-4">
      <h2 className="type-section-title text-muted">{title}</h2>
      <div className="ui-sheet h-40 animate-pulse" />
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
  exportMenu,
  title,
  description,
}: {
  back: ReactNode;
  selector: ReactNode;
  exportMenu: ReactNode;
  title: string;
  description: string;
}) {
  return (
    <>
      {back}
      <PageHeader
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {selector}
            {exportMenu}
          </div>
        }
        actionsRightOnDesktop
        className="mb-5"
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
        description={
          factorySelector ? ANALYTICS_DESCRIPTION : `${factory.name}. ${ANALYTICS_DESCRIPTION}`
        }
        exportMenu={<ExportMenu factoryId={factory.id} query={query} workspaceId={workspaceId} />}
        selector={factorySelector}
        title="Analytics"
      />
      <Suspense fallback={<div className="mb-6 h-[74px] border-y border-border" />}>
        <FilterRow
          {...filterProps}
          environmentsRead={environmentsRead}
          periodsRead={reads.periodsRead}
        />
      </Suspense>
      <Suspense
        fallback={
          <div className="mb-8 h-[74px] animate-pulse rounded-[6px] border border-border" />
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
      <div className="space-y-10">
        <Suspense fallback={<SectionFallback title="Outcomes" />}>
          <Await read={reads.periodsRead}>
            {(periods) => <AnalyticsOutcomes periods={periods} query={query} />}
          </Await>
        </Suspense>
        <Suspense fallback={<SectionFallback title="What produced the merges" />}>
          <Await read={Promise.all([reads.periodsRead, reads.labelsRead])}>
            {([periods, labels]) => (
              <AnalyticsThroughput {...sectionBase} labels={labels} periods={periods} />
            )}
          </Await>
        </Suspense>
        <Suspense fallback={<SectionFallback title="Where the time goes" />}>
          <Await read={reads.periodsRead}>
            {(periods) => (
              <AnalyticsSpeed {...sectionBase} labels={EMPTY_LABELS} periods={periods} />
            )}
          </Await>
        </Suspense>
        <Suspense fallback={<SectionFallback title="What it costs" />}>
          <Await read={reads.periodsRead}>
            {(periods) => (
              <AnalyticsCost {...sectionBase} labels={EMPTY_LABELS} periods={periods} />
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
        {reads.dataHealth}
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

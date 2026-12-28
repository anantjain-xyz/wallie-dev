import { ColumnChart } from "@/components/insights/charts";
import {
  formatCount,
  formatPercent,
  formatUtcDay,
  capitalize,
  plural,
} from "@/components/insights/format";
import { Legend } from "@/components/insights/legend";
import { RankedBars, SegmentBar, type Segment } from "@/components/insights/marks";
import { ContentSection } from "@/components/ui/page-sections";
import type { ScoreTrendPanelData } from "@/lib/factory-evaluations/score-trends";
import { workspaceScorerDetailPath, workspaceScorersPath } from "@/lib/routes";

import { AnalyticsLinkSelect } from "./analytics-link-select";
import {
  previousLabel,
  revertBreakdown,
  revertOf,
  revertTile,
  type RevertSummary,
  type ScorerSignal,
} from "./analytics-model";
import {
  NoteButtonLink,
  Panel,
  SectionDisclosure,
  SheetFoot,
  SheetNote,
  summaryNote,
  TextLink,
  type AnalyticsSectionProps,
} from "./analytics-ui";

export type ScorerPanel = {
  /** null: the read failed. */
  data: ScoreTrendPanelData | null;
  /** The page with a different scorer revision chosen (cohort and paging cleared). */
  revisionHref: (revisionId: string) => string;
};

type Trend = NonNullable<ScoreTrendPanelData["trend"]>;

function scorerLinks(workspaceSlug: string, trend: Trend, query: AnalyticsSectionProps["query"]) {
  const scorerId = trend.cohort.scorer_id;
  return {
    details: workspaceScorerDetailPath(workspaceSlug, scorerId),
    failed:
      workspaceScorerDetailPath(workspaceSlug, scorerId, {
        from: query.from.slice(0, 10),
        to: query.to.slice(0, 10),
        scorerRevision: trend.cohort.scorer_revision_id,
        cohort: trend.cohort.policy_id,
        evaluationStatus: "fail",
      }) + "#scorer-cohort-results",
  };
}

/** The scorer numbers the "What to do next" list uses, from the same read as the chart. */
export function scorerSignal(
  data: ScoreTrendPanelData | null,
  workspaceSlug: string,
  query: AnalyticsSectionProps["query"],
): ScorerSignal | null {
  const trend = data?.trend;
  if (!trend) return null;
  return {
    scorerName: trend.cohort.scorer_name,
    failed: trend.totals.fail_count,
    decided: trend.totals.decided_count,
    failedRunsHref: scorerLinks(workspaceSlug, trend, query).failed,
  };
}

/** The closed section's one line: the scorer pass rate, else the reverted PRs. */
export function qualitySummary(periods: AnalyticsSectionProps["periods"], scorer: ScorerPanel) {
  const totals = scorer.data?.trend?.totals;
  if (totals && totals.decided_count > 0)
    return `${formatPercent(totals.pass_count / totals.decided_count)} passed, ${formatCount(totals.pass_count)} of ${formatCount(totals.decided_count)} decided runs`;
  const tile = revertTile(periods);
  return tile.value !== null && tile.unit
    ? `${tile.value} ${tile.unit} merged PRs reverted`
    : summaryNote(tile.note, "Reverts unavailable");
}

/** "Is the work holding up": scorer verdicts on sampled runs, and PRs reverted after they merged. */
export function AnalyticsQuality({
  periods,
  query,
  href,
  scorer,
  workspaceSlug,
  factoryId,
}: AnalyticsSectionProps & { scorer: ScorerPanel; workspaceSlug: string; factoryId: string }) {
  return (
    <SectionDisclosure
      defaultOpen
      summary={qualitySummary(periods, scorer)}
      title="Is the work holding up"
    >
      <ContentSection
        description="Scorer verdicts on sampled runs, and PRs reverted after they merged."
        headingId="quality-heading"
        id="quality"
        title="Is the work holding up"
      >
        <div className="ui-sheet min-w-0 divide-y divide-border">
          <ScorerVerdicts
            factoryId={factoryId}
            query={query}
            scorer={scorer}
            workspaceSlug={workspaceSlug}
          />
          <Reverts href={href} periods={periods} query={query} />
        </div>
      </ContentSection>
    </SectionDisclosure>
  );
}

function ScorerVerdicts({
  scorer,
  query,
  workspaceSlug,
  factoryId,
}: {
  scorer: ScorerPanel;
  query: AnalyticsSectionProps["query"];
  workspaceSlug: string;
  factoryId: string;
}) {
  const { data } = scorer;
  const addScorer = (
    <NoteButtonLink href={workspaceScorersPath(workspaceSlug, { factory: factoryId })}>
      Add a scorer
    </NoteButtonLink>
  );
  if (!data)
    return (
      <div className="scroll-mt-4" id="scorer-trends">
        <SheetNote>
          Scorer verdicts couldn’t load. Reload the page to try again; the numbers above don’t
          depend on them.
        </SheetNote>
      </div>
    );
  if (!data.revisions.length)
    return (
      <div className="scroll-mt-4" id="scorer-trends">
        <SheetNote action={addScorer}>
          No scorer checks this factory’s runs yet, so there are no verdicts to show. Add a scorer
          to sample finished runs and grade them.
        </SheetNote>
      </div>
    );
  const revisionSelect = data.revisionId ? (
    <div className="space-y-1">
      <AnalyticsLinkSelect
        label="Scorer"
        options={data.revisions.map((revision) => ({
          label: `${revision.scorer_name} · revision ${revision.scorer_revision_number}`,
          value: revision.scorer_revision_id,
          href: scorer.revisionHref(revision.scorer_revision_id),
        }))}
        value={data.revisionId}
      />
      {data.olderRevisionsOmitted ? (
        <p className="text-xs text-muted">Older scorer revisions aren’t listed.</p>
      ) : null}
    </div>
  ) : null;
  const trend = data.trend;
  if (!trend)
    return (
      <div className="scroll-mt-4 space-y-3 p-4 sm:p-5" id="scorer-trends">
        {revisionSelect}
        <p className="type-secondary text-muted">
          {data.limitExceeded
            ? "This period has too many scored runs to chart at once. Choose a shorter period."
            : "This scorer has no verdicts in this period. Choose a longer period or another scorer."}
        </p>
      </div>
    );
  const totals = trend.totals;
  const links = scorerLinks(workspaceSlug, trend, query);
  const passRate = totals.decided_count > 0 ? totals.pass_count / totals.decided_count : null;
  const sampling = formatPercent(trend.cohort.rate_bps / 10_000);
  return (
    <div className="scroll-mt-4" id="scorer-trends">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 sm:px-5">
        <h3 className="text-sm font-semibold">Scorer verdicts</h3>
        {revisionSelect}
      </div>
      <div className="grid min-w-0 divide-y divide-border lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:divide-x lg:divide-y-0">
        <Panel
          caption={`${
            passRate === null
              ? "No decided runs yet"
              : `${formatPercent(passRate)} passed, ${formatCount(totals.pass_count)} of ${formatCount(totals.decided_count)} decided`
          } · policy ${trend.cohort.policy_revision_number}, ${sampling} sampling`}
          title="Scorer verdicts per day"
        >
          {trend.points.length ? (
            <ColumnChart
              categories={trend.points.map((point) => formatUtcDay(point.bucket_at))}
              categoryTitle="Day"
              description="Count of decided runs, by the day the run finished"
              height={180}
              series={[
                {
                  name: "Passed",
                  color: "good",
                  values: trend.points.map((point) => point.pass_count),
                },
                {
                  name: "Failed",
                  color: "bad",
                  values: trend.points.map((point) => point.fail_count),
                },
              ]}
              stacked
              title="Runs scored per day, by verdict"
            />
          ) : (
            <p className="text-[13px] text-muted">No runs finished in this period.</p>
          )}
        </Panel>
        <Panel
          caption="Of the runs that finished in this period"
          title="How many runs the scorer saw"
        >
          <div className="relative overflow-x-auto">
            <RankedBars
              label="How many runs the scorer saw"
              max={totals.candidate_count}
              nameHeader="Step"
              rows={[
                { key: "finished", label: "Finished runs", value: totals.candidate_count },
                {
                  key: "eligible",
                  label: "Eligible",
                  value: totals.eligible_count,
                  note:
                    totals.excluded_count > 0
                      ? `${formatCount(totals.excluded_count)} excluded by policy`
                      : undefined,
                },
                {
                  key: "sampled",
                  label: "Sampled",
                  value: totals.sampled_count,
                  note:
                    totals.eligible_count > 0
                      ? `${formatPercent(totals.sampled_count / totals.eligible_count)} of eligible`
                      : undefined,
                },
                {
                  key: "decided",
                  label: "Decided",
                  value: totals.decided_count,
                  note:
                    [
                      totals.inconclusive_count > 0
                        ? `${formatCount(totals.inconclusive_count)} inconclusive`
                        : null,
                      totals.unsettled_count > 0
                        ? `${formatCount(totals.unsettled_count)} still running`
                        : null,
                      totals.error_count > 0 ? `${formatCount(totals.error_count)} errored` : null,
                    ]
                      .filter(Boolean)
                      .join(", ") || undefined,
                },
              ]}
              valueHeader="Runs"
            />
          </div>
        </Panel>
      </div>
      <SheetFoot
        links={
          <>
            {totals.fail_count > 0 ? (
              <TextLink href={links.failed}>
                {`Open the ${plural(totals.fail_count, "failed run")}`}
              </TextLink>
            ) : null}
            <TextLink href={links.details}>Scorer details</TextLink>
          </>
        }
      >
        <p>
          Each scorer revision grades a sample of runs; the full run list is on the scorer page.
        </p>
      </SheetFoot>
    </div>
  );
}

const revertColors = {
  reverted: "bad",
  held: "good",
  open: "muted",
  incomplete: "warn",
} as const;

function revertSegments(summary: RevertSummary) {
  const counts = revertBreakdown(summary);
  const open = Math.min(counts.windowOpen, counts.unsettled);
  const parts: (Segment & { key: keyof typeof revertColors })[] = [
    { key: "reverted", label: "Reverted", value: counts.reverted },
    { key: "held", label: `Held ${counts.days} days`, value: counts.held },
    { key: "open", label: "Window still open", value: open },
    { key: "incomplete", label: "Incomplete evidence", value: counts.unsettled - open },
  ];
  return {
    counts,
    segments: parts
      .filter((part) => part.key === "reverted" || (part.value ?? 0) > 0)
      .map((part) => ({ ...part, color: revertColors[part.key] })),
  };
}

function RevertRow({ title, summary }: { title: string; summary: RevertSummary }) {
  const { counts, segments } = revertSegments(summary);
  return (
    <div className="grid min-w-0 gap-x-6 gap-y-2 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-center">
      <div>
        <p className="text-[13px] text-muted">{title}</p>
        <p className="text-[13px]">
          {counts.rate !== null ? (
            <>
              <strong className="font-semibold tabular-nums">
                {formatPercent(counts.rate, { digits: 1 })}
              </strong>{" "}
              <span className="text-muted">
                {formatCount(counts.reverted)} of {formatCount(counts.merged)}
              </span>
            </>
          ) : (
            <>
              <strong className="font-semibold tabular-nums">
                {formatCount(counts.reverted)} of {formatCount(counts.merged)}
              </strong>{" "}
              <span className="text-muted">reverted so far</span>
            </>
          )}
        </p>
      </div>
      <div className="min-w-0 space-y-2">
        <SegmentBar label={`${title}: merged PRs by revert outcome`} segments={segments} />
        <Legend
          items={segments.map((segment) => ({
            label: segment.label,
            value: formatCount(segment.value),
            color: segment.color,
          }))}
          label={`${title}: revert outcomes`}
        />
      </div>
    </div>
  );
}

function Reverts({
  periods,
  query,
  href,
}: {
  periods: AnalyticsSectionProps["periods"];
  query: AnalyticsSectionProps["query"];
  href: AnalyticsSectionProps["href"];
}) {
  const current = revertOf(periods.primary);
  const previous = periods.comparison ? revertOf(periods.comparison) : null;
  const days = current ? revertBreakdown(current).days : null;
  return (
    <div className="scroll-mt-4" id="revert-rate">
      <Panel caption={days ? `Within ${days} days of merge` : undefined} title="Reverts">
        {!current ? (
          <p className="text-[13px] text-muted">
            Reverts couldn’t load. Reload the page to try again.
          </p>
        ) : current.observedMergeCount === 0 ? (
          <p className="text-[13px] text-muted">
            {current.coverage.partial
              ? "Revert recording doesn’t cover this period yet. Data health below shows when it began."
              : "No PRs merged in this period, so nothing could be reverted. Choose a longer period to see earlier merges."}
          </p>
        ) : (
          <div className="space-y-5">
            <RevertRow summary={current} title="This period" />
            {revertBreakdown(current).rate === null ? (
              <p className="text-xs text-muted">
                {`A rate shows once every merge’s ${days}-day window has closed with complete evidence.`}
              </p>
            ) : null}
            {previous && previous.observedMergeCount > 0 ? (
              <RevertRow summary={previous} title={capitalize(previousLabel(query))} />
            ) : null}
          </div>
        )}
      </Panel>
      {current && current.verifiedRevertedCount > 0 ? (
        <SheetFoot
          links={
            <TextLink href={href({ metric: "revert", period: "primary", facet: "verified" })}>
              {current.verifiedRevertedCount === 1
                ? "Open the reverted PR"
                : `Open the ${formatCount(current.verifiedRevertedCount)} reverted PRs`}
            </TextLink>
          }
        />
      ) : null}
    </div>
  );
}

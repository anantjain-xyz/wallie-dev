import Link from "next/link";
import type { ReactNode } from "react";

import { ButtonLink } from "@/components/ui/button";
import type {
  AnalyticsEvidence as Evidence,
  loadAnalyticsEvidence,
} from "@/features/factory-analytics/analytics-data";
import type { AnalyticsQuery } from "@/features/factory-analytics/analytics-query";
import { FilterChip, SegmentedControl } from "@/components/insights/filter-bar";
import {
  formatCount,
  formatDuration,
  formatUsd,
  formatUtcDateTime,
  formatUtcRange,
} from "@/components/insights/format";
import { Meter } from "@/components/insights/marks";
import { compareMeasures, StatTile, StatTiles } from "@/components/insights/stat-tiles";
import { Verdict } from "@/components/insights/verdict";
import { EmptyState } from "@/components/ui/page-sections";
import { workspaceRunDetailPath, workspaceSessionDetailPath } from "@/lib/routes";

import { type AnalyticsLabels, throughputLabel } from "./analytics-labels";
import {
  compareFlow,
  costAttempts,
  costOf,
  flowOf,
  phaseLabels,
  phases,
  previousLabel,
  revertOf,
  throughputOf,
  type Periods,
} from "./analytics-model";
import { type AnalyticsHref, metricPanelIds } from "./analytics-view-shared";

type Detail = readonly [label: string, value: ReactNode];
type EvidenceRow = {
  key: string;
  sessionId: string;
  runId?: string | null;
  attempt?: number | null;
  runContext?: string;
  title: string;
  /** Typed cells, one per column after the session. */
  cells: ReactNode[];
  details: Detail[];
  extra?: ReactNode;
};
type EvidenceItem<T extends Evidence["metric"]> = Evidence extends infer Page
  ? Page extends Evidence
    ? T extends Page["metric"]
      ? Page["items"][number]
      : never
    : never
  : never;

function Details({ values }: { values: readonly Detail[] }) {
  const readable = values.filter(([, value]) => value != null);
  return readable.length > 0 ? <DetailList values={readable} /> : null;
}

export function DetailList({ values }: { values: readonly Detail[] }) {
  return (
    <dl className="space-y-1">
      {values.map(([label, value]) =>
        value == null ? null : (
          <div
            className="grid gap-x-2 sm:grid-cols-[minmax(8rem,0.45fr)_minmax(0,1fr)]"
            key={label}
          >
            <dt className="text-muted">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ),
      )}
    </dl>
  );
}

function RunLink({
  runId,
  attempt,
  stage,
  context,
  workspaceSlug,
}: {
  runId: string;
  attempt?: number | null;
  stage?: string;
  context?: string;
  workspaceSlug: string;
}) {
  const recordedAttempt = attempt != null && attempt > 0 ? attempt : undefined;
  return (
    <Link
      className="break-words underline underline-offset-4"
      href={workspaceRunDetailPath(workspaceSlug, runId, { attempt: recordedAttempt })}
      prefetch={false}
    >
      {["Open run", recordedAttempt ? `attempt ${recordedAttempt}` : null, stage, context]
        .filter(Boolean)
        .join(" · ")}
    </Link>
  );
}

const time = (value: string) => formatUtcDateTime(value);
const money = (value: number) => formatUsd(value, { precision: "cents" });

const statusLabels: Record<string, string> = {
  ambiguous: "Ambiguous relationship",
  verified: "Reverted",
  "covered-verified": "Reverted, window closed",
  known: "Known cost",
  candidate: "Candidate",
  censored: "Not reached yet",
  confirmed: "Confirmed",
  covered: "Window closed",
  estimated: "Estimated",
  exact_publication_receipt: "Exact publication receipt",
  immature: "Window still open",
  invalidated: "Invalidated",
  measured: "Measured",
  partial: "Partial coverage",
  pending: "No cost yet",
  settled_session_window: "Settled session window",
  unavailable: "Unavailable",
  unknown: "Unknown timing",
  unlinked: "Unlinked",
  unresolved: "Unresolved",
};

function evidenceStatus(status: string) {
  return statusLabels[status] ?? status;
}

function flowRow(
  item: EvidenceItem<"flow">,
  workspaceSlug: string,
  labels: AnalyticsLabels,
  scale: DurationScale,
): EvidenceRow {
  return {
    key: `${item.sessionId}-${item.phase}-${item.sourceStartedAt}-${item.sourceEndedAt}`,
    sessionId: item.sessionId,
    title: `${phaseLabels[item.phase]} · ${formatDuration(item.seconds)}`,
    cells: [
      phaseLabels[item.phase],
      time(item.startedAt),
      time(item.endedAt),
      <Duration key="time" scale={scale} seconds={item.seconds} />,
    ],
    details: [
      ["Phase state", evidenceStatus(item.status)],
      ["Counted from", time(item.startedAt)],
      ["Counted through", time(item.endedAt)],
      ["Segment started", time(item.sourceStartedAt)],
      ["Segment ended", time(item.sourceEndedAt)],
    ],
    extra: item.observations && item.observations.length > 0 && (
      <details className="mt-2">
        <summary className="cursor-pointer font-medium">Lifecycle observations</summary>
        <ul className="mt-2 space-y-2">
          {item.observations.map((observation) => (
            <li className="border-t border-border pt-2" key={observation.id}>
              <Details
                values={[
                  ["Event type", observation.eventType],
                  ["Occurred", time(observation.occurredAt)],
                  ["Observed", time(observation.observedAt)],
                  [
                    "Run",
                    observation.runId && (
                      <RunLink
                        attempt={observation.attemptCount}
                        context={time(observation.occurredAt)}
                        runId={observation.runId}
                        stage={labels.runStages.get(observation.runId)}
                        workspaceSlug={workspaceSlug}
                      />
                    ),
                  ],
                ]}
              />
            </li>
          ))}
        </ul>
      </details>
    ),
  };
}

function deliveryRow(item: EvidenceItem<"merge">, scale: DurationScale): EvidenceRow {
  return {
    key: item.sessionId,
    sessionId: item.sessionId,
    title:
      item.seconds === null
        ? evidenceStatus(item.status)
        : `${formatDuration(item.seconds)} · Measured`,
    cells: [
      time(item.requestedAt),
      item.deliveredAt ? (
        time(item.deliveredAt)
      ) : (
        <Muted key="at">{evidenceStatus(item.status)}</Muted>
      ),
      item.seconds === null ? (
        <Muted key="time">{evidenceStatus(item.status)}</Muted>
      ) : (
        <Duration key="time" scale={scale} seconds={item.seconds} />
      ),
    ],
    details: [
      ["Requested", time(item.requestedAt)],
      ["Delivered", item.deliveredAt && time(item.deliveredAt)],
      ["Environment", item.deploymentEnvironment],
    ],
  };
}

function costRow(item: EvidenceItem<"delivery-cost">): EvidenceRow {
  return {
    key: item.runId,
    sessionId: item.sessionId,
    runId: item.runId,
    attempt: item.attemptCount,
    runContext: evidenceStatus(item.runStatus),
    title:
      item.costUsd === null
        ? evidenceStatus(item.costState)
        : `${money(item.costUsd)} · ${evidenceStatus(item.costState)}`,
    cells: [
      time(item.startedAt),
      `Attempt ${item.attemptCount} · ${evidenceStatus(item.runStatus)}`,
      evidenceStatus(item.costState),
      item.costUsd === null ? <Muted key="cost">unavailable</Muted> : money(item.costUsd),
    ],
    details: [
      ["Attempt", item.attemptCount],
      ["Run status", item.runStatus],
      ["Run started", time(item.startedAt)],
      ["Run finished", item.finishedAt && time(item.finishedAt)],
      ["Attribution", evidenceStatus(item.attribution)],
      ["Usage recorded", item.usageRecordedAt && time(item.usageRecordedAt)],
      ["Usage finalized", item.usageFinalizedAt && time(item.usageFinalizedAt)],
      ["Estimation revision", item.usageEstimationRevision],
    ],
  };
}

function costMergeRow(item: EvidenceItem<"cost-merges">): EvidenceRow {
  return {
    key: item.mergeId,
    sessionId: item.sessionId,
    title: `PR #${item.pullRequestNumber}`,
    cells: [`#${item.pullRequestNumber}`, time(item.mergedAt)],
    details: [["Provider merge time", time(item.mergedAt)]],
  };
}

function throughputRow(
  item: EvidenceItem<"throughput">,
  dimension: AnalyticsQuery["dimension"],
  labels: AnalyticsLabels,
): EvidenceRow {
  const actorKey = item.invokingActorServicePrincipalId
    ? `service:${item.invokingActorServicePrincipalId}`
    : item.invokingActorMemberId
      ? `member:${item.invokingActorMemberId}`
      : null;
  return {
    key: `${item.mergeId}-${item.runId}-${item.attemptCount}`,
    sessionId: item.sessionId,
    runId: item.runId,
    attempt: item.attemptCount,
    title: `PR #${item.pullRequestNumber} · ${throughputLabel(labels.buckets, dimension, item.bucketKey, item.bucketLabel)}`,
    cells: [
      `#${item.pullRequestNumber}`,
      throughputLabel(labels.buckets, dimension, item.bucketKey, item.bucketLabel),
      time(item.mergedAt),
    ],
    details: [
      ["Provider merge time", time(item.mergedAt)],
      ["Attempt", item.attemptCount],
      ["Request source", item.requestSource],
      ["Requested by", actorKey && throughputLabel(labels.buckets, "person", actorKey, "Unknown")],
      ["Model", item.modelName],
      ["Harness", item.harness],
      ["Worker runtime", item.workerRuntime],
      [
        "Release",
        item.definitionRevisionId &&
          throughputLabel(labels.buckets, "definition", item.definitionRevisionId, "Unknown"),
      ],
    ],
  };
}

function revertRow(item: EvidenceItem<"revert">): EvidenceRow {
  return {
    key: item.originalMergeId,
    sessionId: item.sessionId,
    title: `PR #${item.pullRequestNumber} · ${evidenceStatus(item.status)}`,
    cells: [
      `#${item.pullRequestNumber}`,
      time(item.originalMergedAt),
      time(item.windowEndsAt),
      item.hasVerifiedRevert ? "Reverted" : evidenceStatus(item.status),
    ],
    details: [
      ["Original provider merge", time(item.originalMergedAt)],
      ["Revert window ends", time(item.windowEndsAt)],
      ["Base branch", item.baseBranch],
      ["Complete coverage", item.hasCompleteCoverage ? "Yes" : "No"],
      ["Verified revert", item.hasVerifiedRevert ? "Yes" : "No"],
      ["Unresolved relationships", item.unresolvedRelationshipCount],
      ["Coverage receipts", item.coverageCount],
    ],
    extra: item.relationships.length > 0 && (
      <details className="mt-2">
        <summary className="cursor-pointer font-medium">Revert relationship observations</summary>
        <ul className="mt-2 space-y-2">
          {item.relationships.map((relationship) => (
            <li className="border-t border-border pt-2" key={relationship.observationId}>
              <Details
                values={[
                  ["Revert PR", `#${relationship.revertPrNumber}`],
                  ["Relationship state", evidenceStatus(relationship.status)],
                  ["Evidence state", evidenceStatus(relationship.evidenceState)],
                  ["Revision", relationship.revision],
                  ["Current relationship", relationship.current ? "Yes" : "No"],
                  ["Original merge time at verification", time(relationship.originalMergedAt)],
                  ["Stale original evidence", relationship.stale ? "Yes" : "No"],
                  [
                    "Revert merged",
                    relationship.revertMergedAt && time(relationship.revertMergedAt),
                  ],
                  [
                    "Provider updated",
                    relationship.providerUpdatedAt && time(relationship.providerUpdatedAt),
                  ],
                  ["Observed", time(relationship.observedAt)],
                  [
                    "Verified within window",
                    relationship.withinWindow == null
                      ? null
                      : relationship.withinWindow
                        ? "Yes"
                        : "No",
                  ],
                ]}
              />
            </li>
          ))}
        </ul>
        {item.relationshipsTruncated && (
          <p className="mt-2 text-muted">Showing up to 50 relationship observations.</p>
        )}
      </details>
    ),
  };
}

function getRows(
  evidence: Evidence,
  workspaceSlug: string,
  dimension: AnalyticsQuery["dimension"],
  labels: AnalyticsLabels,
  scale: DurationScale,
) {
  switch (evidence.metric) {
    case "flow":
      return evidence.items.map((item) => flowRow(item, workspaceSlug, labels, scale));
    case "merge":
    case "deployment":
      return evidence.items.map((item) => deliveryRow(item, scale));
    case "delivery-cost":
    case "operating-cost":
      return evidence.items.map(costRow);
    case "cost-merges":
      return evidence.items.map(costMergeRow);
    case "throughput":
      return evidence.items.map((item) => throughputRow(item, dimension, labels));
    case "revert":
      return evidence.items.map(revertRow);
  }
}

type DurationScale = { median: number | null; max: number | null };

function Muted({ children }: { children: ReactNode }) {
  return <span className="text-muted">{children}</span>;
}

/** A time with a bar against the slowest, and a tick at the median. */
function Duration({ seconds, scale }: { seconds: number; scale: DurationScale }) {
  return (
    <span className="grid min-w-44 grid-cols-[minmax(96px,1fr)_auto] items-center gap-3">
      {scale.max ? (
        <Meter
          label="Time against the slowest"
          max={scale.max}
          size="thin"
          target={scale.median ?? undefined}
          value={seconds}
          valueText={formatDuration(seconds)}
        />
      ) : (
        <span />
      )}
      <b className="text-right font-semibold whitespace-nowrap tabular-nums">
        {formatDuration(seconds)}
      </b>
    </span>
  );
}

type Selection = NonNullable<AnalyticsQuery["evidence"]>;
type Metric = Selection["metric"];

export const evidenceTitles = {
  flow: "Recorded time by phase",
  merge: "Time to merge",
  deployment: "Time to deploy",
  "delivery-cost": "Delivery cost",
  "operating-cost": "Operating cost",
  "cost-merges": "Merged PRs behind cost per PR",
  throughput: "Merged PRs",
  revert: "Reverted PRs",
} satisfies Record<Metric, string>;

const evidenceDescriptions = {
  flow: "Each interval a session spent in a phase inside the period, newest first.",
  merge:
    "Every session started in the period: when it started, when its PR merged, and how long that took.",
  deployment:
    "Every session started in the period: when it started, when it deployed, and how long that took.",
  "delivery-cost":
    "Every attempt in the sessions behind the merged PRs, including failed tries, with its cost.",
  "operating-cost": "Every attempt started in the period, merged or not, with its cost.",
  "cost-merges": "The merged PRs that cost per merged PR divides by.",
  throughput: "Each merged PR, with the run attribute it was counted under.",
  revert: "Each PR merged in the period and whether it was reverted within the window.",
} satisfies Record<Metric, string>;

const columnHeaders = {
  flow: ["Phase", "From", "Through", "Time"],
  merge: ["Started", "Merged", "Time to merge"],
  deployment: ["Started", "Deployed", "Time to deploy"],
  "delivery-cost": ["Started", "Run", "Cost record", "Cost"],
  "operating-cost": ["Started", "Run", "Cost record", "Cost"],
  "cost-merges": ["PR", "Merged"],
  throughput: ["PR", "Counted under", "Merged"],
  revert: ["PR", "Merged", "Window ends", "Outcome"],
} satisfies Record<Metric, string[]>;

type Facet = { value: string | undefined; label: string; count?: number };

/** The facet chips for a metric, with counts from the same period summary as the Analytics page. */
function evidenceFacets(selection: Selection, periods: Periods): Facet[] {
  const period =
    selection.period === "compare" && periods.comparison ? periods.comparison : periods.primary;
  switch (selection.metric) {
    case "merge":
    case "deployment": {
      const flow = flowOf(period);
      const d = flow?.[selection.metric];
      return [
        { value: undefined, label: "All", count: d?.total },
        {
          value: "measured",
          label: selection.metric === "merge" ? "Merged" : "Deployed",
          count: d?.measured,
        },
        {
          value: "censored",
          label: selection.metric === "merge" ? "Not merged yet" : "Not deployed yet",
          count: d?.censored,
        },
        { value: "unknown", label: "Unknown timing", count: d?.unknown },
      ];
    }
    case "flow": {
      const flow = flowOf(period);
      return [
        { value: undefined, label: "All phases" },
        ...phases.map((phase) => ({
          value: phase,
          label: phaseLabels[phase],
          count: flow?.flow[phase].segments,
        })),
      ];
    }
    case "delivery-cost":
    case "operating-cost": {
      const measure =
        costOf(period)?.costs[selection.metric === "delivery-cost" ? "delivery" : "operating"];
      return [
        { value: undefined, label: "All", count: measure && costAttempts(measure) },
        { value: "measured", label: "Measured", count: measure?.measuredAttempts },
        { value: "estimated", label: "Estimated", count: measure?.estimatedAttempts },
        { value: "pending", label: "No cost yet", count: measure?.pendingAttempts },
        { value: "unavailable", label: "Unavailable", count: measure?.unavailableAttempts },
        ...(selection.metric === "operating-cost"
          ? [
              {
                value: "unlinked",
                label: "Not tied to a merged PR",
                count: measure?.unlinkedAttempts,
              },
            ]
          : []),
      ];
    }
    case "revert": {
      const revert = revertOf(period);
      return [
        { value: undefined, label: "All", count: revert?.observedMergeCount },
        { value: "verified", label: "Reverted", count: revert?.verifiedRevertedCount },
        { value: "covered", label: "Window closed", count: revert?.coveredMatureCount },
        { value: "immature", label: "Window still open", count: revert?.immatureCount },
        { value: "partial", label: "Partial coverage", count: revert?.partialCount },
        { value: "ambiguous", label: "Ambiguous", count: revert?.ambiguousCount },
      ];
    }
    default:
      return [];
  }
}

function evidenceVerdict(selection: Selection, periods: Periods, query: AnalyticsQuery) {
  const period =
    selection.period === "compare" && periods.comparison ? periods.comparison : periods.primary;
  switch (selection.metric) {
    case "merge":
    case "deployment": {
      const d = flowOf(period)?.[selection.metric];
      if (!d) return null;
      const verb = selection.metric === "merge" ? "merged" : "deployed";
      const spread = d.distribution;
      return {
        // Unknown-timing sessions may or may not have got there, so they are counted apart.
        headline: `${formatCount(d.measured)} of ${formatCount(d.total)} sessions ${verb} with a recorded time${
          d.unknown > 0
            ? `; ${formatCount(d.unknown)} ${d.unknown === 1 ? "has" : "have"} unknown timing`
            : ""
        }.`,
        detail: spread
          ? `Half got there within ${formatDuration(spread.p50Seconds)}; the slowest took ${formatDuration(spread.maxSeconds)}.`
          : undefined,
      };
    }
    case "throughput": {
      const throughput = throughputOf(period);
      return throughput
        ? { headline: `${formatCount(throughput.observedMergeCount)} PRs merged in this period.` }
        : null;
    }
    case "revert": {
      const revert = revertOf(period);
      return revert
        ? {
            headline: `${formatCount(revert.verifiedRevertedCount)} of ${formatCount(revert.observedMergeCount)} merged PRs reverted so far.`,
            detail:
              revert.immatureCount > 0
                ? `${formatCount(revert.immatureCount)} still inside the revert window.`
                : undefined,
          }
        : null;
    }
    case "delivery-cost":
    case "operating-cost": {
      const measure =
        costOf(period)?.costs[selection.metric === "delivery-cost" ? "delivery" : "operating"];
      if (!measure) return null;
      return {
        headline:
          measure.knownCostUsd === null
            ? `${formatCount(costAttempts(measure))} attempts; cost isn’t recorded yet.`
            : `${money(measure.knownCostUsd)} known spend across ${formatCount(costAttempts(measure))} attempts.`,
        detail:
          measure.pendingAttempts + measure.unavailableAttempts > 0
            ? `${formatCount(measure.pendingAttempts + measure.unavailableAttempts)} have no cost yet and are left out of the total.`
            : undefined,
      };
    }
    default:
      void query;
      return null;
  }
}

/**
 * The focused evidence view behind one number: what it counts, its spread, and
 * the sessions, runs or PRs that make it up, 25 at a time.
 */
export function AnalyticsEvidence({
  bucketLabel,
  query,
  evidence,
  href,
  labels,
  periods,
  workspaceSlug,
}: {
  bucketLabel: string | undefined;
  query: AnalyticsQuery;
  evidence: Awaited<ReturnType<typeof loadAnalyticsEvidence>>;
  href: AnalyticsHref;
  labels: AnalyticsLabels;
  periods: Periods;
  workspaceSlug: string;
}) {
  const selection = query.evidence;
  if (!selection) return null;
  const result = evidence?.status === "ready" ? evidence.data : null;
  const period =
    selection.period === "compare" && periods.comparison ? periods.comparison : periods.primary;
  const flow = flowOf(period);
  const distribution =
    selection.metric === "merge" || selection.metric === "deployment"
      ? (flow?.[selection.metric].distribution ?? null)
      : null;
  const scale: DurationScale = {
    median: distribution?.p50Seconds ?? null,
    max:
      distribution?.maxSeconds ??
      (result?.metric === "flow"
        ? Math.max(0, ...result.items.map((item) => item.seconds)) || null
        : null),
  };
  const rows = result ? getRows(result, workspaceSlug, query.dimension, labels, scale) : [];
  const window = selection.period === "compare" && query.comparison ? query.comparison : query;
  const facet = "facet" in selection ? selection.facet : undefined;
  const selectedBucket = selection.metric === "throughput" ? selection.bucket : undefined;
  const retainedBucket = result?.metric === "throughput" ? result.items[0] : undefined;
  const bucket = selectedBucket
    ? (bucketLabel ??
      (retainedBucket
        ? throughputLabel(
            labels.buckets,
            query.dimension,
            retainedBucket.bucketKey,
            retainedBucket.bucketLabel,
          )
        : "Selected group no longer available"))
    : null;
  const facets = evidenceFacets(selection, periods);
  if (facet && !facets.some((item) => item.value === facet))
    facets.push({ value: facet, label: evidenceStatus(facet) });
  const facetHref = (value: string | undefined) => {
    const { cursor: _cursor, ...rest } = selection;
    void _cursor;
    const next = { ...rest } as Record<string, unknown>;
    if (value === undefined) delete next.facet;
    else next.facet = value;
    return href(next as Parameters<AnalyticsHref>[0]);
  };
  // "Show all" drops the facet and the throughput group, keeping metric and period.
  const showAllHref = (() => {
    const {
      cursor: _cursor,
      facet: _facet,
      bucket: _bucket,
      ...rest
    } = selection as Record<string, unknown>;
    void [_cursor, _facet, _bucket];
    return href(rest as Parameters<AnalyticsHref>[0]);
  })();
  const verdict = evidenceVerdict(selection, periods, query);
  const comparison =
    selection.metric === "merge" || selection.metric === "deployment"
      ? compareFlow(periods, selection.metric)
      : null;
  const before =
    comparison?.comparable && periods.comparison && selection.period === "primary"
      ? (flowOf(periods.comparison)?.[selection.metric as "merge"].distribution ?? null)
      : null;
  const headers = columnHeaders[selection.metric];

  return (
    <section
      aria-label="Evidence"
      className="min-w-0 scroll-mt-4 space-y-6"
      id="analytics-evidence"
      tabIndex={-1}
    >
      <div
        aria-label="Evidence filters"
        className="space-y-2 rounded-panel border border-(--panel-edge) bg-panel p-3 shadow-(--shadow-panel)"
        role="group"
      >
        <div className="flex flex-wrap items-center gap-2">
          {query.comparison ? (
            <SegmentedControl
              items={[
                {
                  value: "primary",
                  label: "This period",
                  href: href({ ...selection, period: "primary", cursor: undefined }),
                },
                {
                  value: "compare",
                  label: capitalizeFirst(previousLabel(query)),
                  href: href({ ...selection, period: "compare", cursor: undefined }),
                },
              ]}
              label="Period"
              value={selection.period}
            />
          ) : null}
          <span className="type-secondary whitespace-nowrap text-muted">
            {formatUtcRange(window.from, window.to, { endExclusive: true })}
          </span>
          {facets.map((item) => (
            <FilterChip
              count={item.count}
              href={facetHref(item.value)}
              key={item.value ?? "all"}
              pressed={item.value === facet}
            >
              {item.label}
            </FilterChip>
          ))}
          {bucket ? (
            <FilterChip href={href({ metric: "throughput", period: selection.period })} pressed>
              {bucket}
            </FilterChip>
          ) : null}
        </div>
        {result?.metric === "throughput" && result.rolesVisibility === "redacted" ? (
          <p className="text-xs text-muted">
            Credential and budget details are restricted to factory managers.
          </p>
        ) : null}
      </div>
      {verdict ? (
        <Verdict detail={verdict.detail} headline={verdict.headline} tone="neutral" />
      ) : null}
      {distribution ? (
        <section aria-labelledby="analytics-evidence-spread" className="space-y-3">
          <header className="space-y-1">
            <h2 className="type-section-title" id="analytics-evidence-spread">
              Spread
            </h2>
            <p className="type-secondary text-muted">
              The same four numbers the Analytics page summarises, for the sessions that got there.
            </p>
          </header>
          <div className="ui-sheet overflow-hidden">
            <StatTiles label="Spread">
              <StatTile label="Fastest" value={formatDuration(distribution.minSeconds)} />
              <StatTile
                delta={spreadDelta(distribution.p50Seconds, before?.p50Seconds, query)}
                label="Median"
                value={formatDuration(distribution.p50Seconds)}
              />
              <StatTile
                delta={spreadDelta(distribution.p95Seconds, before?.p95Seconds, query)}
                label="Slowest 5%"
                value={formatDuration(distribution.p95Seconds)}
              />
              <StatTile label="Slowest" value={formatDuration(distribution.maxSeconds)} />
            </StatTiles>
          </div>
        </section>
      ) : null}
      <section aria-labelledby="analytics-evidence-heading" className="space-y-3">
        <header className="space-y-1">
          <h2 className="type-section-title" id="analytics-evidence-heading">
            {selection.metric === "throughput" ||
            selection.metric === "revert" ||
            selection.metric === "cost-merges"
              ? "Pull requests"
              : selection.metric.endsWith("cost")
                ? "Attempts"
                : "Sessions"}
          </h2>
          <p className="type-secondary text-muted">
            {evidenceDescriptions[selection.metric]}
            {scale.median !== null
              ? ` The line on each bar is the ${formatDuration(scale.median)} median.`
              : ""}
            {result && "metricRevision" in result
              ? ` Measure revision ${result.metricRevision}.`
              : ""}
          </p>
        </header>
        <div className="ui-sheet min-w-0 overflow-hidden">
          {!result ? (
            <p className="type-secondary p-4 text-muted sm:px-5">
              Couldn’t load this evidence.{" "}
              <Link
                className="text-accent underline underline-offset-4"
                href={href(selection)}
                prefetch={false}
              >
                Try again
              </Link>
            </p>
          ) : rows.length === 0 ? (
            <EmptyState
              action={
                <ButtonLink className="ui-button" href={showAllHref} prefetch={false}>
                  Show all
                </ButtonLink>
              }
              density="compact"
              description="Nothing was recorded for this metric in this period. Try widening the filters to bring evidence back."
              illustration="search-empty"
              surface="embedded"
              title="Nothing matches these filters"
            />
          ) : (
            <div className="relative overflow-x-auto">
              <table className="w-full text-left text-[13px] leading-5">
                <caption className="sr-only">{evidenceTitles[selection.metric]}</caption>
                <thead>
                  <tr className="border-b border-border">
                    {["Session", ...headers, "Recorded"].map((header) => (
                      <th
                        className="type-label px-4 py-2.5 font-semibold tracking-[0.06em] whitespace-nowrap text-muted uppercase first:pl-4 sm:first:pl-5"
                        key={header}
                        scope="col"
                      >
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((row) => {
                    const number = result.sessionNumbers[row.sessionId];
                    const title = result.sessionTitles[row.sessionId];
                    return (
                      <tr className="align-top" key={row.key}>
                        <th className="max-w-72 px-4 py-3 font-normal sm:pl-5" scope="row">
                          {title ? (
                            <span className="block font-medium [overflow-wrap:anywhere]">
                              {title}
                            </span>
                          ) : null}
                          {number === undefined ? (
                            <Muted>Session details unavailable</Muted>
                          ) : (
                            <Link
                              className="text-xs text-muted underline underline-offset-4 hover:text-accent"
                              href={workspaceSessionDetailPath(workspaceSlug, number)}
                              prefetch={false}
                            >
                              Session #{number}
                            </Link>
                          )}
                          {row.runId ? (
                            <span className="block text-xs">
                              <RunLink
                                attempt={row.attempt}
                                context={row.runContext}
                                runId={row.runId}
                                stage={labels.runStages.get(row.runId)}
                                workspaceSlug={workspaceSlug}
                              />
                            </span>
                          ) : null}
                        </th>
                        {row.cells.map((cell, index) => (
                          <td className="px-4 py-3 whitespace-nowrap tabular-nums" key={index}>
                            {cell}
                          </td>
                        ))}
                        <td className="min-w-48 px-4 py-3 text-xs">
                          <details>
                            <summary className="cursor-pointer text-muted hover:text-foreground">
                              Details
                            </summary>
                            <div className="mt-2 space-y-2">
                              <p className="font-medium">{row.title}</p>
                              <Details values={row.details} />
                              {row.extra}
                            </div>
                          </details>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {result ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted sm:px-5">
              <span>
                {`${selection.cursor ? "Later rows" : "First rows"}, up to 25 at a time. Times are UTC.`}
              </span>
              <span className="flex gap-3">
                {selection.cursor ? (
                  <ButtonLink
                    className="ui-button px-3 py-1.5 text-sm"
                    href={href({ ...selection, cursor: undefined })}
                    prefetch={false}
                  >
                    First 25
                  </ButtonLink>
                ) : null}
                {result.nextCursor ? (
                  <ButtonLink
                    className="ui-button px-3 py-1.5 text-sm"
                    href={href({ ...selection, cursor: result.nextCursor })}
                    prefetch={false}
                  >
                    Next 25
                  </ButtonLink>
                ) : null}
              </span>
            </div>
          ) : null}
        </div>
      </section>
    </section>
  );
}

function spreadDelta(now: number, before: number | undefined, query: AnalyticsQuery) {
  if (before === undefined) return undefined;
  const change = compareMeasures(now, before, { better: "lower", format: "dur" });
  return change ? { ...change, versus: `vs ${previousLabel(query)}` } : undefined;
}

function capitalizeFirst(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Where "Analytics" goes back to: the section the metric belongs to. */
export function evidenceBackHref(href: AnalyticsHref, metric: Metric) {
  return `${href()}#${metricPanelIds[metric]}`;
}

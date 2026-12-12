import {
  formatCount,
  formatDuration,
  formatPercent,
  formatUsd,
  formatUtcDate,
  formatUtcDay,
} from "@/components/insights/format";
import { compareMeasures, type DeltaProps } from "@/components/insights/stat-tiles";

import type { AnalyticsPeriodData } from "./analytics-data";
import {
  analyticsFlowPhaseSchema,
  type AnalyticsQuery,
  type AnalyticsWindow,
} from "./analytics-query";

/*
 * Pure readings of the period summaries the outcome RPCs return. Every value
 * here is computed over a whole period summary, never over a page of evidence.
 * The comparability rules are the ones the previous tables applied; they now
 * explain themselves ("Not compared: …") instead of dropping the change.
 */

/** The viewer's live Inbox counts for the factory: what they can act on now. */
export type ReviewQueue = { review: number; clarification: number };
export type Periods = {
  primary: AnalyticsPeriodData;
  comparison: AnalyticsPeriodData | null;
  /** Null or absent when the viewer's Inbox counts could not be read. */
  reviewQueue?: ReviewQueue | null;
};
type Result<T> = { status: "ready"; data: T } | { status: "unavailable" };

export function ready<T>(result: Result<T>): T | null {
  return result.status === "ready" ? result.data : null;
}

export type FlowSummary = NonNullable<ReturnType<typeof flowOf>>;
export type CostSummary = NonNullable<ReturnType<typeof costOf>>;
export type ThroughputSummary = NonNullable<ReturnType<typeof throughputOf>>;
export type RevertSummary = NonNullable<ReturnType<typeof revertOf>>;
export type Phase = (typeof analyticsFlowPhaseSchema.options)[number];
export type DeliveryKind = "merge" | "deployment";

export const flowOf = (period: AnalyticsPeriodData) => ready(period.flow);
export const costOf = (period: AnalyticsPeriodData) => ready(period.cost);
export const throughputOf = (period: AnalyticsPeriodData) => ready(period.throughput);
export const revertOf = (period: AnalyticsPeriodData) => ready(period.revert);
export const deploymentTrackingOf = (period: AnalyticsPeriodData) =>
  period.deploymentTracking ? ready(period.deploymentTracking) : null;

export const phases = analyticsFlowPhaseSchema.options;

/**
 * The phases a session's time is placed in. `unknown` is time between
 * recorded events that no phase covers: a data-quality signal shown in Data
 * health, never a phase row, a share or the phase that holds the most time.
 */
export const classifiedPhases = phases.filter(
  (phase): phase is Exclude<Phase, "unknown"> => phase !== "unknown",
);

/** The flow reducer's phases in the admin's words, in the order a session moves through them. */
export const phaseLabels = {
  queued: "Queued",
  active: "Agent working",
  failed: "Failed, waiting for retry",
  blocked: "Waiting on clarification",
  review: "Waiting on review",
  delivery: "Approved, waiting to merge",
  unknown: "Unaccounted gaps",
} satisfies Record<Phase, string>;

export const phaseDescriptions = {
  queued: "Waiting for a worker",
  active: "A run is in progress",
  failed: "A run failed and needs a person",
  blocked: "The agent asked a question",
  review: "An artifact needs a decision",
  delivery: "Final approval to merged PR",
  unknown: "Gaps between recorded events",
} satisfies Record<Phase, string>;

const DAY_MS = 86_400_000;

export function periodDays(window: AnalyticsWindow) {
  return Math.max(1, Math.round((Date.parse(window.to) - Date.parse(window.from)) / DAY_MS));
}

/** "previous 30 days" */
export function previousLabel(window: AnalyticsWindow) {
  const days = periodDays(window);
  return `previous ${days} ${days === 1 ? "day" : "days"}`;
}

export function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function plural(count: number, one: string, many = `${one}s`) {
  return `${formatCount(count)} ${count === 1 ? one : many}`;
}

/* --------------------------------------------------------------- coverage */

/** The period has ended, the snapshot is current and lifecycle recording covers it. */
export function flowZeroCovered(summary: FlowSummary) {
  return (
    summary.freshness.status === "ready" &&
    Boolean(summary.freshness.sourceSnapshotAt) &&
    summary.coverage.lifecycleWindowCovered &&
    Date.parse(summary.window.to) <= Date.parse(summary.freshness.evaluatedAt)
  );
}

/** Time or segments across the classified phases; unaccounted gaps are left out. */
export function flowTotal(summary: FlowSummary, key: "segments" | "seconds") {
  return classifiedPhases.reduce((sum, phase) => sum + summary.flow[phase][key], 0);
}

/**
 * Whether this factory records deployments. The deployment tracking read
 * decides; without it, the flow summary's coverage does.
 */
export function deploymentsConnected(period: AnalyticsPeriodData) {
  const tracking = deploymentTrackingOf(period);
  return tracking ? tracking.connected : Boolean(flowOf(period)?.coverage.deploymentsFrom);
}

/** When this factory began recording deployments; null without a deployment source. */
export function deploymentsRecordedFrom(period: AnalyticsPeriodData) {
  const tracking = deploymentTrackingOf(period);
  return tracking ? tracking.coverageFrom : (flowOf(period)?.coverage.deploymentsFrom ?? null);
}

/** What the admin does about it, in one line. */
export const deploymentSetupHint =
  "Give the GitHub App “Deployments: read” and subscribe it to deployment_status events.";

/**
 * Merges landed in the period but no deployment linked to them: the source is
 * connected yet silent or mismatched. Only merges since deployment coverage
 * started count, since no deployment can link to an earlier one. Null when
 * there is nothing to warn about.
 */
export function deploymentGapWarning(period: AnalyticsPeriodData) {
  const tracking = deploymentTrackingOf(period);
  const merged = tracking?.trackedMergesInWindow ?? 0;
  if (!tracking?.connected || merged === 0 || tracking.linkedDeploymentsInWindow > 0) return null;
  const merges = plural(merged, "merge");
  return tracking.deploymentsInWindow === 0
    ? `${merges}, 0 deployments received — check the deployment source.`
    : `${merges}, ${plural(tracking.deploymentsInWindow, "deployment")} received but none linked to a merged session — check the deployment source.`;
}

export function deliveryCoverageIncomplete(
  summary: FlowSummary,
  kind: DeliveryKind,
  deploymentsFrom: string | null = summary.coverage.deploymentsFrom,
) {
  const captureFrom = kind === "deployment" ? deploymentsFrom : summary.coverage.pullRequestsFrom;
  return (
    !flowZeroCovered(summary) ||
    !captureFrom ||
    Date.parse(summary.window.from) < Date.parse(captureFrom) ||
    summary[kind].unknown > 0
  );
}

export function partialCostCoverage(period: AnalyticsPeriodData, summary: CostSummary) {
  return (
    summary.mergeCohort.partialCoverage ||
    Date.parse(period.window.to) > Date.parse(summary.observedAt)
  );
}

export function partialThroughputCoverage(period: AnalyticsPeriodData, summary: ThroughputSummary) {
  return summary.coverage.partial || Date.parse(period.window.to) > Date.parse(summary.evaluatedAt);
}

/** A phase's recorded time, or null when nothing was recorded and coverage cannot prove a zero. */
export function phaseSeconds(summary: FlowSummary | null, phase: Phase): number | null {
  const cell = summary?.flow[phase];
  if (!summary || !cell) return null;
  if (cell.segments === 0 && !flowZeroCovered(summary)) return null;
  return cell.seconds;
}

export function dominantPhase(summary: FlowSummary) {
  let top: Phase | null = null;
  for (const phase of classifiedPhases) {
    const seconds = summary.flow[phase].seconds;
    if (seconds > 0 && (top === null || seconds > summary.flow[top].seconds)) top = phase;
  }
  return top;
}

export function share(part: number, total: number): number | null {
  return total > 0 ? part / total : null;
}

/** "Updating", "Paused", … or null when the flow snapshot is current. */
export function flowStaleness(summary: FlowSummary | null) {
  if (!summary) return null;
  return (
    {
      building: "Updating",
      failed: "Update failed",
      paused: "Paused",
      unavailable: "Not built yet",
      ready: null,
    } as const
  )[summary.freshness.status];
}

/* ---------------------------------------------------------- comparability */

export type Comparison = { comparable: true } | { comparable: false; reason: string };
const yes: Comparison = { comparable: true };
const no = (reason: string): Comparison => ({ comparable: false, reason });

function flowPeriodReason(period: AnalyticsPeriodData, summary: FlowSummary, which: string) {
  if (!summary.coverage.lifecycleWindowCovered) return `recording began after ${which} started`;
  if (summary.freshness.status !== "ready") return "the numbers are still being processed";
  if (Date.parse(period.window.to) > Date.parse(summary.freshness.evaluatedAt))
    return `${which} has not ended`;
  return null;
}

/**
 * Whether a flow measure can be compared between the two periods. Null when
 * comparison is off.
 */
export function compareFlow(
  periods: Periods,
  metric: "workflow_flow" | DeliveryKind,
): Comparison | null {
  if (!periods.comparison) return null;
  const current = flowOf(periods.primary);
  const previous = flowOf(periods.comparison);
  if (!current) return no("this period did not load");
  if (!previous) return no("the previous period did not load");
  const reason =
    flowPeriodReason(periods.primary, current, "this period") ??
    flowPeriodReason(periods.comparison, previous, "the previous period");
  if (reason) return no(reason);
  const revision =
    metric === "workflow_flow"
      ? "workflow_flow"
      : metric === "merge"
        ? "request_to_merge"
        : "request_to_deployment";
  if (current.metricRevisions[revision] !== previous.metricRevisions[revision])
    return no("the measure changed between the periods");
  if (metric !== "workflow_flow") {
    const ending = metric === "merge" ? "merged" : "deployed";
    if (current[metric].measured !== current[metric].total)
      return no(`some sessions in this period have not ${ending} yet`);
    if (previous[metric].measured !== previous[metric].total)
      return no(`some sessions in the previous period had not ${ending}`);
  }
  return yes;
}

export function compareThroughput(periods: Periods): Comparison | null {
  if (!periods.comparison) return null;
  const current = throughputOf(periods.primary);
  const previous = throughputOf(periods.comparison);
  if (!current) return no("this period did not load");
  if (!previous) return no("the previous period did not load");
  if (partialThroughputCoverage(periods.primary, current))
    return no("PR recording does not cover all of this period");
  if (partialThroughputCoverage(periods.comparison, previous))
    return no("PR recording does not cover all of the previous period");
  if (current.metricRevision !== previous.metricRevision)
    return no("the measure changed between the periods");
  return yes;
}

export function attemptsWithoutCost(measure: CostSummary["costs"]["delivery"]) {
  return measure.pendingAttempts + measure.unavailableAttempts;
}

export function costAttempts(measure: CostSummary["costs"]["delivery"]) {
  return (
    measure.measuredAttempts +
    measure.estimatedAttempts +
    measure.pendingAttempts +
    measure.unavailableAttempts
  );
}

function costRatioReason(measure: CostSummary["costs"]["delivery"], which: string) {
  switch (measure.ratioState) {
    case "measured":
      return null;
    case "no_observed_merges":
      return `no PRs merged in ${which}`;
    case "estimated":
      return `some costs in ${which} are estimates`;
    case "unavailable":
      return `cost is unavailable for ${which}`;
    case "partial": {
      const missing = attemptsWithoutCost(measure);
      return missing > 0
        ? `${plural(missing, "attempt")} in ${which} ${missing === 1 ? "has" : "have"} no cost yet`
        : `some attempts in ${which} are not tied to a merged PR`;
    }
  }
}

export function compareCost(periods: Periods, basis: "delivery" | "operating"): Comparison | null {
  if (!periods.comparison) return null;
  const current = costOf(periods.primary);
  const previous = costOf(periods.comparison);
  if (!current) return no("this period did not load");
  if (!previous) return no("the previous period did not load");
  const reason =
    costRatioReason(current.costs[basis], "this period") ??
    costRatioReason(previous.costs[basis], "the previous period");
  if (reason) return no(reason);
  if (current.costs[basis].metricRevision !== previous.costs[basis].metricRevision)
    return no("the measure changed between the periods");
  if (partialCostCoverage(periods.primary, current))
    return no("PR recording does not cover all of this period");
  if (partialCostCoverage(periods.comparison, previous))
    return no("PR recording does not cover all of the previous period");
  return yes;
}

/* -------------------------------------------------------------- outcomes */

export type OutcomeKey = "merged" | "merge" | "deployment" | "cost" | "revert";
export type OutcomeTile = {
  key: OutcomeKey;
  label: string;
  /** Formatted value; null renders "Unavailable" and `note` says why. */
  value: string | null;
  /** Replaces "Unavailable" when the reason fits in a word or two. */
  unavailableLabel?: string;
  unit?: string;
  badge?: string;
  delta?: DeltaProps;
  note?: string;
  href: string;
};

function notCompared(comparison: Comparison | null) {
  return comparison && !comparison.comparable ? `Not compared: ${comparison.reason}.` : undefined;
}

function joinNotes(...notes: (string | false | null | undefined)[]) {
  const text = notes.filter(Boolean).join(" ");
  return text || undefined;
}

export function mergedTile(periods: Periods, query: AnalyticsQuery): OutcomeTile {
  const base = { key: "merged", label: "Merged PRs", href: "#throughput" } as const;
  const current = throughputOf(periods.primary);
  if (!current) return { ...base, value: null, note: "Merged PRs couldn’t load." };
  const partial = partialThroughputCoverage(periods.primary, current);
  if (partial && current.observedMergeCount === 0)
    return {
      ...base,
      value: null,
      note: "PR recording doesn’t cover the full date range, so no count is shown.",
    };
  const comparison = compareThroughput(periods);
  const previous = periods.comparison && throughputOf(periods.comparison);
  const change =
    comparison?.comparable && previous
      ? compareMeasures(current.observedMergeCount, previous.observedMergeCount, {
          better: "higher",
        })
      : null;
  return {
    ...base,
    value: formatCount(current.observedMergeCount),
    badge: partial ? "Partial" : undefined,
    delta:
      change && previous
        ? {
            ...change,
            versus: `vs ${previousLabel(query)} (${formatCount(previous.observedMergeCount)})`,
          }
        : undefined,
    note: joinNotes(
      current.observedMergeCount === 0 && "None merged in this period.",
      notCompared(comparison),
    ),
  };
}

export function deliveryTile(
  periods: Periods,
  query: AnalyticsQuery,
  kind: DeliveryKind,
): OutcomeTile {
  const base = {
    key: kind,
    label: kind === "merge" ? "Median time to merge" : "Median time to deploy",
    href: "#speed",
  } as const;
  if (kind === "deployment" && deploymentTrackingOf(periods.primary)?.connected === false)
    return {
      ...base,
      value: null,
      unavailableLabel: "Not connected",
      note: `No deployment source connected. ${deploymentSetupHint}`,
    };
  const current = flowOf(periods.primary);
  if (!current) return { ...base, value: null, note: "Timing couldn’t load." };
  const environment = kind === "deployment" ? (query.environment ?? "all environments") : undefined;
  const median = current[kind].distribution?.p50Seconds ?? null;
  const stale = flowStaleness(current);
  if (median === null) {
    const recordingFrom =
      kind === "deployment"
        ? deploymentsRecordedFrom(periods.primary)
        : current.coverage.pullRequestsFrom;
    const reason =
      kind === "deployment" && !recordingFrom
        ? "No deployments are being recorded."
        : current[kind].total === 0
          ? flowZeroCovered(current)
            ? "No sessions started in this period."
            : "Recording doesn’t cover this period."
          : kind === "merge"
            ? "Needs one merged session."
            : `Needs one deployed session${query.environment ? ` in ${query.environment}` : ""}.`;
    return { ...base, value: null, badge: stale ? "Stale" : undefined, note: reason };
  }
  const comparison = compareFlow(periods, kind);
  const previous = periods.comparison && flowOf(periods.comparison);
  const before = previous?.[kind].distribution?.p50Seconds ?? null;
  const change =
    comparison?.comparable && before !== null
      ? compareMeasures(median, before, { better: "lower", format: "dur" })
      : null;
  return {
    ...base,
    value: formatDuration(median),
    badge: stale
      ? "Stale"
      : deliveryCoverageIncomplete(current, kind, deploymentsRecordedFrom(periods.primary))
        ? "Partial"
        : undefined,
    delta: change
      ? {
          ...change,
          versus: `vs ${previousLabel(query)}${environment ? ` · ${environment}` : ""}`,
        }
      : undefined,
    note: joinNotes(
      // The measured count is sessions with a recorded time; a session with
      // unknown timing may also have got there, so the count says which it is.
      `${formatCount(current[kind].measured)} of ${formatCount(current[kind].total)} sessions ${kind === "merge" ? "merged" : "deployed"} with a recorded time${environment && !change ? ` · ${environment}` : ""}.`,
      notCompared(comparison),
    ),
  };
}

const costBadges = { partial: "Partial", estimated: "Estimated" } as const;

/**
 * A cost per merged PR. A partial ratio leaves out attempts with no cost yet,
 * so it is a lower bound and reads "$8.33+"; measured and estimated amounts
 * are shown as they are (estimates carry their own badge).
 */
export function formatCostRatio(
  value: number,
  ratioState: CostSummary["costs"]["delivery"]["ratioState"],
) {
  const amount = formatUsd(value, { precision: "cents" });
  return ratioState === "partial" ? `${amount}+` : amount;
}

export function costTile(periods: Periods, query: AnalyticsQuery): OutcomeTile {
  const base = { key: "cost", label: "Cost per merged PR", href: "#cost" } as const;
  const current = costOf(periods.primary);
  if (!current) return { ...base, value: null, note: "Cost couldn’t load." };
  const measure = current.costs.delivery;
  const value = measure.knownCostPerObservedMergeUsd;
  if (value === null) {
    return {
      ...base,
      value: null,
      note:
        measure.ratioState === "no_observed_merges"
          ? measure.knownCostUsd
            ? `No PRs merged yet. ${formatUsd(measure.knownCostUsd, { precision: "cents" })} of agent spend so far.`
            : "Appears after the first merged PR."
          : "Cost isn’t recorded for these attempts.",
    };
  }
  const comparison = compareCost(periods, "delivery");
  const previous = periods.comparison && costOf(periods.comparison);
  const before = previous?.costs.delivery.knownCostPerObservedMergeUsd ?? null;
  const change =
    comparison?.comparable && before !== null
      ? compareMeasures(value, before, { better: "lower", format: "usd" })
      : null;
  const missing = attemptsWithoutCost(measure);
  return {
    ...base,
    value: formatCostRatio(value, measure.ratioState),
    badge:
      measure.ratioState === "partial" || measure.ratioState === "estimated"
        ? costBadges[measure.ratioState]
        : partialCostCoverage(periods.primary, current)
          ? "Partial"
          : undefined,
    delta: change ? { ...change, versus: `vs ${previousLabel(query)}` } : undefined,
    note: joinNotes(
      missing > 0 && `${plural(missing, "attempt")} ${missing === 1 ? "has" : "have"} no cost yet.`,
      notCompared(comparison),
    ),
  };
}

export function revertWindowDays(summary: RevertSummary) {
  return Math.round(summary.window.observationWindowSeconds / 86_400);
}

export function revertTile(periods: Periods): OutcomeTile {
  const base = { key: "revert", label: "Reverted PRs", href: "#quality" } as const;
  const current = revertOf(periods.primary);
  if (!current) return { ...base, value: null, note: "Reverts couldn’t load." };
  const days = revertWindowDays(current);
  // One rule for the tile, the breakdown and the evidence view.
  const { rate } = revertBreakdown(current);
  if (current.observedMergeCount === 0) {
    return current.coverage.partial
      ? { ...base, value: null, note: "Revert recording doesn’t cover this period." }
      : { ...base, value: "0", note: "No PRs merged in this period." };
  }
  return {
    ...base,
    value: formatCount(current.verifiedRevertedCount),
    unit: `of ${formatCount(current.observedMergeCount)}`,
    badge: current.coverage.partial ? "Partial" : undefined,
    note:
      current.immatureCount > 0
        ? `${formatCount(current.immatureCount)} still inside the ${days}-day window.`
        : rate !== null
          ? `${formatPercent(rate, { digits: 1 })} reverted within ${days} days.`
          : undefined,
  };
}

export function outcomeTiles(periods: Periods, query: AnalyticsQuery): OutcomeTile[] {
  return [
    mergedTile(periods, query),
    deliveryTile(periods, query, "merge"),
    deliveryTile(periods, query, "deployment"),
    costTile(periods, query),
    revertTile(periods),
  ];
}

/** Which reads failed, for the one "Try again" on the page. */
export function failedReads(period: AnalyticsPeriodData | null) {
  if (!period) return [];
  return (
    [
      ["flow", "timing"],
      ["throughput", "merged PRs"],
      ["cost", "cost"],
      ["revert", "reverts"],
    ] as const
  )
    .filter(([key]) => period[key].status !== "ready")
    .map(([, label]) => label);
}

/* --------------------------------------------------------------- verdict */

export type VerdictModel = {
  tone: "bad" | "good" | "neutral" | "warn";
  headline: string;
  detail?: string;
  action?: { label: string; href: string };
};

export type VerdictLinks = { reviews: string; retry: string };

function phaseShareSentence(periods: Periods) {
  const current = flowOf(periods.primary);
  if (!current) return null;
  const total = flowTotal(current, "seconds");
  const top = dominantPhase(current);
  if (!top || total <= 0) return null;
  const now = share(current.flow[top].seconds, total);
  let change = "";
  const comparison = compareFlow(periods, "workflow_flow");
  const previous = periods.comparison && flowOf(periods.comparison);
  if (comparison?.comparable && previous) {
    const before = share(previous.flow[top].seconds, flowTotal(previous, "seconds"));
    if (before !== null && formatPercent(before) !== formatPercent(now))
      change = `, ${(now ?? 0) > before ? "up" : "down"} from ${formatPercent(before)}`;
  }
  return `${phaseLabels[top]} holds ${formatPercent(now)} of recorded time${change}.`;
}

/**
 * Who can clear the sessions from this period that are waiting on review now.
 * `viewer` when the viewer has reviews in their Inbox, `others` when only
 * other approvers can decide them, `unknown` when the Inbox counts didn't load.
 */
export function reviewWait(periods: Periods) {
  const waiting = flowOf(periods.primary)?.coverage.openRequests.review ?? 0;
  if (waiting === 0) return null;
  const queue = periods.reviewQueue;
  const reviewer = !queue ? "unknown" : queue.review > 0 ? "viewer" : "others";
  return { waiting, reviewer } as const;
}

function waitingSentence(periods: Periods) {
  const wait = reviewWait(periods);
  if (!wait) return null;
  const verb = wait.waiting === 1 ? "is" : "are";
  return wait.reviewer === "others"
    ? `${plural(wait.waiting, "session")} started in this period ${verb} waiting on other approvers.`
    : `${plural(wait.waiting, "session")} started in this period ${verb} waiting on review now.`;
}

export function analyticsVerdict(
  periods: Periods,
  query: AnalyticsQuery,
  links: VerdictLinks,
): VerdictModel {
  const flow = flowOf(periods.primary);
  const throughput = throughputOf(periods.primary);
  const reviewAction =
    reviewWait(periods)?.reviewer === "viewer"
      ? { label: "Open the review queue", href: links.reviews }
      : undefined;
  const failed = failedReads(periods.primary);
  if (!throughput) {
    return {
      tone: "warn",
      headline:
        failed.length === 4
          ? "Outcome reports couldn’t load."
          : `Some outcome reports couldn’t load: ${failed.join(", ")}.`,
      detail: "Session work and data recording continue. Try again in a moment.",
      action: { label: "Try again", href: links.retry },
    };
  }
  const partial = partialThroughputCoverage(periods.primary, throughput);
  const merged = throughput.observedMergeCount;
  if (merged === 0) {
    const started = flow?.merge.total ?? 0;
    const before =
      !partial && compareThroughput(periods)?.comparable && periods.comparison
        ? (throughputOf(periods.comparison)?.observedMergeCount ?? 0)
        : 0;
    return {
      tone: before > 0 && !flowStaleness(flow) ? "warn" : "neutral",
      headline: partial
        ? "PR recording doesn’t cover these dates, so merged PRs can’t be counted yet."
        : before > 0
          ? `No PRs merged in this period, ${formatCount(before)} fewer than the ${previousLabel(query)}.`
          : "Nothing merged in this period, so there are no outcomes to compare.",
      detail:
        [
          flow && started > 0
            ? `${plural(started, "session")} started in this period.`
            : flow
              ? "No sessions started in this period."
              : null,
          waitingSentence(periods),
        ]
          .filter(Boolean)
          .join(" ") || undefined,
      action: reviewAction,
    };
  }

  const previousLabelText = previousLabel(query);
  const mergedComparison = compareThroughput(periods);
  const previous = periods.comparison && throughputOf(periods.comparison);
  const parts = [`${plural(merged, "PR")} merged`];
  let worse = false;
  let better = false;
  if (mergedComparison?.comparable && previous) {
    const diff = merged - previous.observedMergeCount;
    parts[0] +=
      diff === 0
        ? `, the same as the ${previousLabelText}`
        : `, ${formatCount(Math.abs(diff))} ${diff > 0 ? "more" : "fewer"} than the ${previousLabelText}`;
    if (diff < 0) worse = true;
    else if (diff > 0) better = true;
  }
  const mergeComparison = compareFlow(periods, "merge");
  const nowMedian = flow?.merge.distribution?.p50Seconds;
  const beforeMedian =
    periods.comparison && flowOf(periods.comparison)?.merge.distribution?.p50Seconds;
  if (
    mergeComparison?.comparable &&
    typeof nowMedian === "number" &&
    typeof beforeMedian === "number"
  ) {
    const diff = nowMedian - beforeMedian;
    if (Math.abs(diff) >= 60) {
      parts.push(
        `sessions reach merge ${formatDuration(Math.abs(diff))} ${diff < 0 ? "sooner" : "later"}`,
      );
      if (diff > 0) worse = true;
      else better = true;
    }
  }
  const headline = `${parts.join(", and ")}.`;
  const stale = flowStaleness(flow);
  const detail = [
    stale ? `The numbers are not current (${stale.toLowerCase()}).` : null,
    phaseShareSentence(periods),
    waitingSentence(periods),
  ]
    .filter(Boolean)
    .join(" ");
  // The verdict never reads as good on stale or partial data.
  const trustworthy = !stale && !partial;
  return {
    tone: !trustworthy ? "neutral" : worse ? "warn" : better ? "good" : "neutral",
    headline,
    detail: detail || undefined,
    action: reviewAction,
  };
}

/* ------------------------------------------------------- throughput rows */

export const dimensionNouns = {
  model: "model",
  harness: "harness",
  agent: "agent",
  person: "person",
  definition: "release",
  source: "source",
} satisfies Record<AnalyticsQuery["dimension"], string>;

export const dimensionOptions = {
  model: "Model",
  harness: "Harness",
  agent: "Agent",
  person: "Person",
  definition: "Release",
  source: "Source",
} satisfies Record<AnalyticsQuery["dimension"], string>;

const attributionKeys = new Set(["mixed", "partial", "unknown", "unlinked"]);

/** True for the buckets that hold PRs whose attribute isn't one known value. */
export function isAttributionBucket(key: string) {
  return attributionKeys.has(key);
}

/** The words for buckets that aren't one recorded value: "More than one model". */
export function attributionLabel(dimension: AnalyticsQuery["dimension"], key: string) {
  const noun = dimensionNouns[dimension];
  switch (key) {
    case "mixed":
      return `More than one ${noun}`;
    case "partial":
      return `${capitalize(noun)} partly recorded`;
    case "unknown":
      return `${capitalize(noun)} not recorded`;
    case "unlinked":
      return "No linked run";
    default:
      return null;
  }
}

export type ThroughputRow = {
  key: string;
  label: string;
  merged: number;
  /** Null when the previous period can't be compared or the bucket wasn't listed. */
  previous: number | null;
  runsPerMerge: number | null;
  attribution: boolean;
};

/** Buckets ranked by merged PRs, with the previous period's count where it is comparable. */
export function throughputRows(
  periods: Periods,
  label: (key: string, recorded: string) => string,
): ThroughputRow[] {
  const current = throughputOf(periods.primary);
  if (!current) return [];
  const comparable = compareThroughput(periods)?.comparable === true;
  const previous = comparable && periods.comparison ? throughputOf(periods.comparison) : null;
  return current.buckets
    .map((bucket) => {
      const before = previous?.buckets.find(({ key }) => key === bucket.key);
      return {
        key: bucket.key,
        label: label(bucket.key, bucket.label),
        merged: bucket.mergeCount,
        previous: before ? before.mergeCount : previous && !previous.bucketsTruncated ? 0 : null,
        runsPerMerge: bucket.mergeCount > 0 ? bucket.runCount / bucket.mergeCount : null,
        attribution: isAttributionBucket(bucket.key),
      };
    })
    .sort(
      (left, right) =>
        Number(left.attribution) - Number(right.attribution) ||
        right.merged - left.merged ||
        left.label.localeCompare(right.label),
    );
}

/* ------------------------------------------------------------- reverts */

export type RevertBreakdown = {
  merged: number;
  reverted: number;
  held: number;
  unsettled: number;
  windowOpen: number;
  incomplete: number;
  /** Shown only once every merge's window has closed with complete evidence. */
  rate: number | null;
  days: number;
};

export function revertBreakdown(summary: RevertSummary): RevertBreakdown {
  const held = Math.max(0, summary.coveredMatureCount - summary.revertedCoveredCount);
  const reverted = summary.verifiedRevertedCount;
  return {
    merged: summary.observedMergeCount,
    reverted,
    held,
    unsettled: Math.max(0, summary.observedMergeCount - reverted - held),
    windowOpen: summary.immatureCount,
    incomplete: summary.partialCount + summary.ambiguousCount,
    rate:
      summary.coveredMatureCount === summary.observedMergeCount && !summary.coverage.partial
        ? summary.revertRate
        : null,
    days: revertWindowDays(summary),
  };
}

/* ------------------------------------------------------------ next steps */

export type NextStepModel = {
  key: string;
  title: string;
  detail: string;
  action: { label: string; href: string };
};

export type ScorerSignal = {
  scorerName: string;
  failed: number;
  decided: number;
  failedRunsHref: string;
};

export function analyticsNextSteps({
  periods,
  links,
  scorer,
  routingAlertHref,
}: {
  periods: Periods;
  links: { reviews: string; clarifications: string; reverts: string };
  scorer: ScorerSignal | null;
  routingAlertHref?: string;
}): NextStepModel[] {
  const steps: NextStepModel[] = [];
  const flow = flowOf(periods.primary);
  const revert = revertOf(periods.primary);
  if (routingAlertHref)
    steps.push({
      key: "routing-alert",
      title: "Review the routing alert",
      detail: "The routing change under test raised a degradation alert.",
      action: { label: "Open alert evidence", href: routingAlertHref },
    });
  if (revert && revert.verifiedRevertedCount > 0)
    steps.push({
      key: "reverts",
      title:
        revert.verifiedRevertedCount === 1
          ? "Check the reverted PR"
          : `Check the ${formatCount(revert.verifiedRevertedCount)} reverted PRs`,
      detail: `${formatCount(revert.verifiedRevertedCount)} of ${formatCount(revert.observedMergeCount)} PRs merged in this period ${revert.verifiedRevertedCount === 1 ? "was" : "were"} reverted within ${revertWindowDays(revert)} days.`,
      action: { label: "Open reverted PRs", href: links.reverts },
    });
  const wait = reviewWait(periods);
  // Only a viewer with reviews in their Inbox can clear the queue.
  if (flow && wait?.reviewer === "viewer") {
    const total = flowTotal(flow, "seconds");
    const reviewShare = share(flow.flow.review.seconds, total);
    steps.push({
      key: "reviews",
      title: "Clear the review queue",
      detail: `${reviewShare !== null ? `Waiting on review is ${formatPercent(reviewShare)} of recorded time and ` : ""}${plural(wait.waiting, "session")} started in this period ${wait.waiting === 1 ? "is" : "are"} there now.`,
      action: { label: "Open Inbox", href: links.reviews },
    });
  }
  const blocked = flow?.coverage.openRequests.blocked ?? 0;
  if (blocked > 0)
    steps.push({
      key: "clarifications",
      title: "Answer the agent’s questions",
      detail: `${plural(blocked, "session")} started in this period ${blocked === 1 ? "is" : "are"} waiting on clarification.`,
      action: { label: "Open Inbox", href: links.clarifications },
    });
  if (scorer && scorer.failed > 0)
    steps.push({
      key: "scorer",
      title: `Look at the ${plural(scorer.failed, "failed scorer verdict")}`,
      detail: `${scorer.scorerName} failed ${formatCount(scorer.failed)} of ${formatCount(scorer.decided)} decided runs in this period.`,
      action: { label: "Open failed runs", href: scorer.failedRunsHref },
    });
  return steps.slice(0, 4);
}

/* ---------------------------------------------------------- data health */

export type CoverageLane = {
  key: string;
  label: string;
  from: string | null;
  /** Nothing can record this lane yet (deployments without a source). */
  notConnected?: boolean;
};

export function coverageLanes(period: AnalyticsPeriodData): CoverageLane[] | null {
  const flow = flowOf(period);
  const cost = costOf(period);
  const revert = revertOf(period);
  if (!flow) return null;
  return [
    { key: "lifecycle", label: "Sessions and phases", from: flow.coverage.lifecycleFrom },
    { key: "pull-requests", label: "Pull requests", from: flow.coverage.pullRequestsFrom },
    {
      key: "deployments",
      label: "Deployments",
      from: deploymentsRecordedFrom(period),
      notConnected: !deploymentsConnected(period),
    },
    ...(revert
      ? [
          {
            key: "reverts",
            label: "Reverts",
            from: revert.coverage.revertEvidenceStartedAt,
          },
        ]
      : []),
    ...(cost
      ? [{ key: "cost", label: "Agent cost", from: cost.mergeCohort.captureStartedAt }]
      : []),
  ];
}

export type DataQualityNote = { key: string; label: string; value: string };

/**
 * Data-quality warnings for the selected period: time no phase accounts for,
 * and sessions created before lifecycle recording that have no phase at all.
 */
export function flowDataQuality(period: AnalyticsPeriodData): DataQualityNote[] {
  const flow = flowOf(period);
  if (!flow) return [];
  const notes: DataQualityNote[] = [];
  const gaps = flow.flow.unknown;
  if (gaps.seconds > 0)
    notes.push({
      key: "unaccounted",
      label: phaseLabels.unknown,
      value: `${formatDuration(gaps.seconds)} across ${plural(gaps.sessions, "session")}, left out of phase shares`,
    });
  const unplaced = flow.coverage.unplacedSessions;
  if (unplaced > 0)
    notes.push({
      key: "unplaced",
      label: "Before recording",
      value: `${plural(unplaced, "session")} ${unplaced === 1 ? "was" : "were"} created before recording started${
        flow.coverage.lifecycleFrom ? ` (${formatUtcDate(flow.coverage.lifecycleFrom)})` : ""
      }`,
    });
  return notes;
}

/** "since 27 Nov", "whole period", "not recorded" */
export function coverageText(window: AnalyticsWindow, from: string | null) {
  if (!from) return "not recorded";
  const start = Date.parse(from);
  if (start <= Date.parse(window.from)) return "whole period";
  if (start >= Date.parse(window.to)) return "not in this period";
  return `since ${formatUtcDay(from)}`;
}

/**
 * The first whole UTC day of lifecycle recording inside the period, when the
 * period starts before it: the target of "Show since …".
 */
export function recordingStartDay(window: AnalyticsWindow, lifecycleFrom: string | null) {
  if (!lifecycleFrom) return null;
  const start = Date.parse(lifecycleFrom);
  if (!(start > Date.parse(window.from))) return null;
  const day = Math.ceil(start / DAY_MS) * DAY_MS;
  if (day >= Date.parse(window.to)) return null;
  return new Date(day).toISOString().slice(0, 10);
}

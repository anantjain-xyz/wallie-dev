import Link from "next/link";
import type { ReactNode } from "react";

import { ScatterChart, type ScatterPoint } from "@/components/insights/charts";
import {
  formatCount,
  formatDurationMs,
  formatPercent,
  formatPoints,
  formatUsd,
  toMeasure,
  plural,
} from "@/components/insights/format";
import { Legend } from "@/components/insights/legend";
import { NextSteps, Stepper, type NextStep } from "@/components/insights/lists";
import { RangeMark, SegmentBar } from "@/components/insights/marks";
import { compareMeasures, StatTile, StatTiles } from "@/components/insights/stat-tiles";
import { Verdict, type VerdictTone } from "@/components/insights/verdict";
import { ButtonAnchor, ButtonLink } from "@/components/ui/button";
import { ContentSection } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import type { BenchmarkComparison } from "@/lib/factory-benchmarks/comparison-contracts";
import type {
  BenchmarkFrontier,
  BenchmarkFrontierCandidate,
} from "@/lib/factory-benchmarks/frontier-contracts";
import { cn, joinWithAnd } from "@/lib/utils";

import {
  baselineOf,
  costRangeText,
  exclusionLabel,
  frontierIsComplete,
  lastingExclusions,
  modelIdentityNote,
  passRate,
  qualityDifference,
  qualityRange,
  qualityRangeText,
  recommendedOf,
  relativeCost,
  standing,
  trialsToRun,
  type ConfigurationNamer,
  type Standing,
} from "./benchmark-comparison-model";
import {
  costNote,
  costProvenanceLabel,
  hasUnavailableCost,
  pricedExplanation,
} from "./benchmark-model-price-model";
import { BenchmarkRoutingDraft, DraftRoutingChangeButton } from "./benchmark-routing-draft";

type Candidate = BenchmarkFrontierCandidate;
type Latency = BenchmarkComparison["candidates"][number]["latency"];

const link =
  "rounded-content font-medium text-accent underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export function rowId(key: string) {
  return `frontier-configuration-${key}`;
}

function latencyByKey(comparison: Pick<BenchmarkComparison, "candidates">) {
  return new Map(comparison.candidates.map(({ candidateKey, latency }) => [candidateKey, latency]));
}

function anyPriced(frontier: Pick<BenchmarkFrontier, "items">) {
  return frontier.items.some(({ cost }) => cost.pricedTrials > 0);
}

/** Points a reader at price entry, when the page offers it. */
function PricesPointer({ href }: { href: string }) {
  return (
    <a className={link} href={href}>
      Enter a model price
    </a>
  );
}

/** Labels a provider-unpinned model wherever a configuration is listed. */
function ModelIdentityNote({ item }: { item: BenchmarkFrontierCandidate }) {
  const note = modelIdentityNote(item);
  return note ? <span className="block text-muted [overflow-wrap:anywhere]">{note}</span> : null;
}

function durationText(latency: Latency | undefined) {
  if (!latency?.sampleCount) return null;
  return {
    median:
      latency.medianMs === null ? null : formatDurationMs(latency.medianMs, { style: "precise" }),
    p95: latency.p95Ms === null ? null : formatDurationMs(latency.p95Ms, { style: "precise" }),
  };
}

/* ---------------------------------------------------------------- verdict */

export type ComparisonMode = "choose" | "progress" | "result";

export function comparisonMode(
  frontier: BenchmarkFrontier,
  { counts, scheduleState }: Pick<BenchmarkComparison, "counts" | "scheduleState">,
  requiresScorerChoice: boolean,
): ComparisonMode {
  if (requiresScorerChoice) return "choose";
  const { status, reason } = frontier.recommendation;
  if (reason === "comparison_in_progress") return "progress";
  const unfinished = trialsToRun(counts) + (scheduleState === "canceled" ? counts.canceled : 0);
  return status === "unavailable" && unfinished > 0 ? "progress" : "result";
}

export function ComparisonVerdict({
  comparison,
  frontier,
  mode,
  names,
  pricesHref,
  routingAvailable,
  scheduleAction,
  scheduleNote,
  suiteHref,
}: {
  comparison: Pick<BenchmarkComparison, "counts" | "scheduleState">;
  frontier: BenchmarkFrontier;
  mode: ComparisonMode;
  names: ConfigurationNamer;
  /** Where a member can see or enter model prices, when the page shows them. */
  pricesHref?: string;
  routingAvailable: boolean;
  /** Start or resume, when the schedule route would accept it from this member. */
  scheduleAction?: ReactNode;
  /** Why trials can't be started from here, when they can't. */
  scheduleNote?: ReactNode;
  suiteHref: string;
}) {
  const { recommendation, policy, cohort } = frontier;
  const floor = passRate(policy.qualityFloorBps, 2);
  let tone: VerdictTone = "neutral";
  let headline: ReactNode;
  let detail: ReactNode = null;
  let action: ReactNode = null;
  const routeAction = routingAvailable ? (
    <ButtonAnchor className="ui-button ui-button-primary" href="#route-work">
      Draft routing change
    </ButtonAnchor>
  ) : null;

  if (mode === "choose") {
    headline = "Choose the scorer for this decision";
    detail = (
      <>
        Several scorer revisions were frozen with this comparison. Pick one in the Scorer filter
        above before comparing cost and quality or drafting a routing change.
        {scheduleNote ? <span className="mt-1 block">{scheduleNote}</span> : null}
      </>
    );
    // Starting or resuming trials doesn't depend on the scorer.
    action = scheduleAction;
  } else if (mode === "progress") {
    const left = trialsToRun(comparison.counts);
    const eligible = comparison.counts.eligible;
    if (comparison.scheduleState === "unconfigured" && comparison.counts.terminal === 0) {
      headline = `No trials have run: this comparison has not been started.`;
      detail =
        scheduleNote ??
        `${plural(eligible, "trial")} are planned. Nothing runs until trials are started.`;
      action = scheduleAction;
    } else if (comparison.scheduleState === "paused") {
      tone = "warn";
      headline = left
        ? `Paused with ${plural(left, "trial")} left to run.`
        : "Paused: every trial has finished and scoring is still in progress.";
      detail =
        scheduleNote ??
        (left
          ? "No new trials start while paused. The recommendation appears once every trial has finished."
          : "The recommendation appears once scoring finishes.");
      action = scheduleAction;
    } else if (comparison.scheduleState === "canceled") {
      tone = "warn";
      headline = `No recommendation: the schedule was canceled with ${plural(left + comparison.counts.canceled, "trial")} not run.`;
      detail =
        "A canceled schedule can’t be resumed. Freeze a new comparison from the suite to finish the work.";
      action = (
        <ButtonLink className="ui-button" href={suiteHref}>
          Open the suite
        </ButtonLink>
      );
    } else {
      headline = left
        ? `No recommendation yet: ${formatCount(left)} of ${plural(eligible, "trial")} are still to run.`
        : "No recommendation yet: scoring is still in progress.";
      detail = `Configurations are ranked only when each has finished the same ${plural(cohort.eligibleSlotCount, "trial")} with measured or priced cost. Numbers below are counts so far, not results.`;
      action =
        comparison.counts.terminal > 0 ? (
          <ButtonAnchor className="ui-button" href="#comparison-trials">
            Inspect finished trials
          </ButtonAnchor>
        ) : null;
    }
  } else if (recommendation.status === "recommended") {
    tone = "good";
    const recommended = recommendedOf(frontier);
    const identity = recommendation.candidates[0];
    const name = names.get(identity).name;
    headline = `Route this work to ${name}: ${passRate(recommendation.passRateBps, 0)} pass rate at ${formatUsd(recommendation.meanCostUsd)} per trial${recommendation.costProvenance === "priced" ? " (priced)" : ""}, the cheapest configuration above the ${floor} floor.`;
    const baseline = baselineOf(frontier);
    if (recommended && baseline && baseline.candidateKey !== recommended.candidateKey) {
      const cost = relativeCost(recommended.cost.meanCostUsd, baseline.cost.meanCostUsd);
      const difference = qualityDifference(recommended, baseline, names);
      detail = `Against the baseline ${names.get(baseline).name} it passed ${formatCount(recommended.counts.pass)} of ${plural(cohort.eligibleSlotCount, "trial")} to the baseline’s ${formatCount(baseline.counts.pass)}${cost ? ` and ${cost}` : ""}. ${difference.text}`;
    } else if (recommended?.position === 1) {
      detail = "The baseline is already the cheapest configuration above the floor.";
    }
    action = routeAction;
  } else if (recommendation.status === "tied") {
    tone = "good";
    const tied = recommendation.candidates.map((candidate) => names.get(candidate).name);
    const more = recommendation.candidateCount - tied.length;
    headline = `${formatCount(recommendation.candidateCount)} configurations tie at ${formatUsd(recommendation.meanCostUsd)} per trial${recommendation.costProvenance === "priced" ? " (priced)" : ""} and ${passRate(recommendation.passRateBps, 0)} pass rate: ${joinWithAnd(more > 0 ? [...tied, `${formatCount(more)} more`] : tied)}.`;
    detail = `They are the cheapest configurations above the ${floor} floor. Either can take this work.`;
    action = routeAction;
  } else {
    tone = "warn";
    switch (recommendation.reason) {
      case "no_scorer":
        headline = "No recommendation: this comparison was frozen without a scorer.";
        detail = "Freeze a new comparison with the scorer you want to judge quality by.";
        action = (
          <ButtonLink className="ui-button" href={suiteHref}>
            Open the suite
          </ButtonLink>
        );
        break;
      case "no_eligible_trials":
        headline = "No recommendation: no trial is shared by every configuration.";
        detail =
          "Every trial was left out for at least one configuration, so nothing can be compared like for like. Review the suite revision’s excluded tasks.";
        action = (
          <ButtonLink className="ui-button" href={suiteHref}>
            Open the suite revision
          </ButtonLink>
        );
        break;
      case "mixed_judge_profile":
        headline = "No recommendation: trials were scored with different judge profiles.";
        detail = "Comparable scoring needs the same verified judge profile on every trial.";
        action = (
          <ButtonAnchor className="ui-button" href="#comparison-trials">
            Inspect trials
          </ButtonAnchor>
        );
        break;
      default:
        headline = `No clear winner: no configuration meets the ${floor} floor with complete measured or priced cost.`;
        detail = (
          <>
            Each configuration needs at least {plural(policy.minimumResolved, "resolved trial")}, a
            pass rate at or above the floor, and measured or priced cost for every trial.
            {pricesHref && hasUnavailableCost(frontier) ? (
              <span className="mt-1 block">
                Some configurations have no cost, so Draft routing change isn’t offered for them. A
                model price applies to comparisons frozen after it is saved.{" "}
                <PricesPointer href={pricesHref} />
              </span>
            ) : null}
          </>
        );
        action = (
          <ButtonAnchor className="ui-button" href="#cost-quality-frontier">
            See why each was left out
          </ButtonAnchor>
        );
    }
  }
  return <Verdict action={action} detail={detail} headline={headline} tone={tone} />;
}

/* ------------------------------------------------------- what you give up */

/** Step 1 needs a single recommendation that is not the baseline itself. */
export function hasGiveUp(frontier: BenchmarkFrontier) {
  const recommended = recommendedOf(frontier);
  const baseline = baselineOf(frontier);
  return (
    frontier.recommendation.status === "recommended" &&
    recommended !== null &&
    baseline !== null &&
    recommended.candidateKey !== baseline.candidateKey
  );
}

export function GiveUpSection({
  comparison,
  frontier,
  names,
  number,
}: {
  comparison: Pick<BenchmarkComparison, "candidates">;
  frontier: BenchmarkFrontier;
  names: ConfigurationNamer;
  number: number;
}) {
  const recommended = recommendedOf(frontier);
  const baseline = baselineOf(frontier);
  if (!hasGiveUp(frontier) || !recommended || !baseline) return null;
  const latency = latencyByKey(comparison);
  const ours = latency.get(recommended.candidateKey);
  const theirs = latency.get(baseline.candidateKey);
  const rate = (bps: number | null) => (bps === null ? null : bps / 10_000);
  const quality = compareMeasures(
    rate(recommended.quality.passRateBps),
    rate(baseline.quality.passRateBps),
    { better: "higher", mode: "points" },
  );
  const cost = compareMeasures(
    toMeasure(recommended.cost.meanCostUsd),
    toMeasure(baseline.cost.meanCostUsd),
    { better: "lower", mode: "relative" },
  );
  const duration = compareMeasures(ours?.medianMs ?? null, theirs?.medianMs ?? null, {
    better: "lower",
    mode: "relative",
  });
  const ourDuration = durationText(ours);
  const theirDuration = durationText(theirs);
  const name = names.get(recommended).name;
  const baselineName = names.get(baseline).name;
  return (
    <ContentSection
      description={`${name} against the baseline ${baselineName}, on the same ${plural(frontier.cohort.taskRevisionCount, "task")} and ${plural(frontier.cohort.repetitions, "repeat")}.`}
      headingId="give-up-heading"
      id="give-up"
      number={number}
      title="What you give up"
    >
      <div className="ui-sheet overflow-hidden">
        <StatTiles label={`${name} against the baseline`}>
          <StatTile
            delta={
              quality
                ? { ...quality, versus: `vs baseline ${passRate(baseline.quality.passRateBps)}` }
                : undefined
            }
            label="Pass rate"
            note={`${formatCount(recommended.counts.pass)} of ${plural(frontier.cohort.eligibleSlotCount, "trial")} passed`}
            value={
              recommended.quality.passRateBps === null
                ? null
                : passRate(recommended.quality.passRateBps)
            }
          />
          <StatTile
            delta={
              cost
                ? { ...cost, versus: `vs baseline ${formatUsd(baseline.cost.meanCostUsd)}` }
                : undefined
            }
            label="Cost per trial"
            note={costNote(recommended.cost)}
            value={
              recommended.cost.meanCostUsd === null ? null : formatUsd(recommended.cost.meanCostUsd)
            }
          />
          <StatTile
            delta={
              duration && theirDuration?.median
                ? { ...duration, versus: `vs baseline ${theirDuration.median}` }
                : undefined
            }
            label="Median trial duration"
            note={
              ourDuration?.median
                ? ourDuration.p95
                  ? `95th percentile ${ourDuration.p95}`
                  : undefined
                : "No trial timings were recorded for this configuration on this page."
            }
            value={ourDuration?.median ?? null}
          />
        </StatTiles>
      </div>
    </ContentSection>
  );
}

/* ------------------------------------------------------ quality vs cost */

function StandingBadge({ standing }: { standing: Standing }) {
  if (standing.kind === "not-ranked") {
    return <Status compact label={standing.label} value="needs_attention" />;
  }
  return (
    <Status
      compact
      label={standing.label}
      value={standing.kind === "recommended" ? "healthy" : "not_started"}
    />
  );
}

function axisFloor(values: readonly number[]) {
  const lowest = Math.min(...values);
  if (!Number.isFinite(lowest)) return 0;
  return Math.max(0, Math.floor(lowest * 10) / 10 - 0.1);
}

function HowSure({ frontier, names }: { frontier: BenchmarkFrontier; names: ConfigurationNamer }) {
  const recommended = recommendedOf(frontier);
  const baseline = baselineOf(frontier);
  const { cohort, items } = frontier;
  const complete = frontierIsComplete(frontier);
  const difference =
    recommended && baseline && recommended.candidateKey !== baseline.candidateKey
      ? qualityDifference(recommended, baseline, names)
      : null;
  const resolved = items.reduce((sum, item) => sum + item.counts.resolved, 0);
  const scored = items.reduce((sum, item) => sum + item.counts.scored, 0);
  const runFailures = items.reduce((sum, item) => sum + item.counts.nonPassFailure, 0);
  const shared = cohort.eligibleSlotCount * items.length;
  const costGaps = items.filter(
    ({ cost }) => cost.estimatedTrials > 0 || cost.unavailableTrials > 0,
  ).length;
  const priced = items.filter(({ cost }) => cost.pricedTrials > 0).length;
  return (
    <div className="min-w-0 space-y-3 p-4 sm:p-5">
      <h3 className="type-label">How sure is this</h3>
      {difference ? (
        <p
          className={cn(
            "type-secondary rounded-content border px-3 py-2",
            difference.established
              ? "border-border bg-control-hover"
              : "border-warning/40 bg-warning-soft text-foreground",
          )}
        >
          <strong>
            {difference.established
              ? "Quality difference holds across repeats."
              : "Quality difference not established."}
          </strong>{" "}
          {difference.text}
        </p>
      ) : null}
      <ul className="type-secondary space-y-2">
        <li>
          <strong>{plural(cohort.eligibleSlotCount, "trial")} per configuration.</strong>{" "}
          <span className="text-muted">
            {plural(cohort.taskRevisionCount, "task")} × {plural(cohort.repetitions, "repeat")}.
            {cohort.eligibleSlotCount > 0
              ? ` One trial moves a pass rate by ${formatPoints(1 / cohort.eligibleSlotCount)}.`
              : null}
          </span>
        </li>
        {complete && shared > 0 ? (
          <li>
            <strong>
              {resolved === shared
                ? `All ${formatCount(shared)} resolved.`
                : `${formatCount(resolved)} of ${formatCount(shared)} resolved.`}
            </strong>{" "}
            <span className="text-muted">
              {plural(scored, "run")} scored
              {runFailures
                ? `; ${plural(runFailures, "failed or timed-out run")} ${runFailures === 1 ? "counts" : "count"} as not passed.`
                : "."}
            </span>
          </li>
        ) : null}
        {complete ? (
          <li>
            <strong>
              {costGaps
                ? priced
                  ? "Cost not fully measured or priced."
                  : "Cost not fully measured."
                : priced
                  ? "Cost measured or priced."
                  : "Cost fully measured."}
            </strong>{" "}
            <span className="text-muted">
              {costGaps
                ? `${plural(costGaps, "configuration")} ${costGaps === 1 ? "has" : "have"} estimated or unavailable cost and ${costGaps === 1 ? "is" : "are"} not ranked.`
                : "No estimated or unavailable cost in any configuration."}
              {priced
                ? ` ${plural(priced, "configuration")} ${priced === 1 ? "uses" : "use"} priced cost: tokens measured in each trial × the model price pinned when this comparison was frozen.`
                : null}
            </span>
          </li>
        ) : null}
        {cohort.excludedTrialCount ? (
          <li>
            <strong>
              {formatCount(cohort.excludedTrialCount)} of{" "}
              {plural(cohort.plannedTrialCount, "planned trial")} left out.
            </strong>{" "}
            <span className="text-muted">The Trials table gives the reason for each.</span>
          </li>
        ) : null}
      </ul>
      <p className="type-secondary text-muted">
        Ranges are the lowest and highest repeat, not confidence intervals.
      </p>
    </div>
  );
}

export function QualityCostSection({
  comparison,
  definitionLabels,
  firstHref,
  frontier,
  names,
  nextHref,
  number,
  pricesHref,
}: {
  comparison: Pick<BenchmarkComparison, "candidates">;
  /** The factory definition revision each configuration pins, by candidate key. */
  definitionLabels?: ReadonlyMap<string, string>;
  firstHref?: string;
  frontier: BenchmarkFrontier;
  names: ConfigurationNamer;
  nextHref?: string;
  number?: number;
  /** Where a member can see or enter model prices, when the page shows them. */
  pricesHref?: string;
}) {
  const latency = latencyByKey(comparison);
  const costBasis = anyPriced(frontier) ? "measured or priced" : "measured";
  const floorBps = frontier.policy.qualityFloorBps;
  const floor = passRate(floorBps, 2);
  const standings = new Map(
    frontier.items.map((item) => [item.candidateKey, standing(item, frontier, names)]),
  );
  const pointLabel = (item: Candidate) => {
    const { name } = names.get(item);
    return item.position === 1 && !name.includes("Baseline") ? `${name} (baseline)` : name;
  };
  const points: ScatterPoint[] = frontier.items.flatMap((item) => {
    const cost = toMeasure(item.cost.meanCostUsd);
    if (cost === null || item.quality.passRateBps === null) return [];
    return [
      {
        emphasis: item.isRecommended,
        frontier: item.status === "frontier",
        label: pointLabel(item),
        note: `${standings.get(item.candidateKey)?.label} · ${qualityRangeText(item)}`,
        showLabel: true,
        x: cost,
        y: item.quality.passRateBps / 10_000,
      },
    ];
  });
  // The table's range marks share this scale, so it reaches every value they draw.
  const yMin = axisFloor([
    ...points.map(({ y }) => y),
    ...frontier.items.flatMap((item) => {
      const range = qualityRange(item);
      return [
        ...(item.quality.passRateBps === null ? [] : [item.quality.passRateBps / 10_000]),
        ...(range ? [range.low / 10_000] : []),
      ];
    }),
    floorBps / 10_000,
  ]);
  return (
    <ContentSection
      description="Every configuration on the same axes. The line joins the ones nothing else beats on both."
      headingId="cost-quality-frontier-heading"
      id="cost-quality-frontier"
      number={number}
      title="Quality against cost"
    >
      <div className="ui-sheet min-w-0">
        <div className="grid min-w-0 divide-y divide-border lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:divide-x lg:divide-y-0">
          <div className="min-w-0 p-4 sm:p-5">
            {points.length ? (
              <ScatterChart
                description="Up and to the left is better"
                height={260}
                legend={[
                  { color: 1, label: "Nothing beats it on both", shape: "dot" },
                  { color: "muted", label: "Beaten or not ranked", shape: "dot" },
                ]}
                pointTitle="Configuration"
                points={points}
                reference={
                  floorBps > 0 ? { label: `${floor} floor`, value: floorBps / 10_000 } : undefined
                }
                title={`Pass rate against ${costBasis} cost per trial (USD)`}
                xFormat="usd"
                xLabel="Cost per trial"
                yFormat="pct"
                yLabel="Pass rate"
                yMax={1}
                yMin={yMin}
              />
            ) : (
              <p className="type-secondary text-muted">
                No configuration on this page has both a measured or priced cost and a pass rate on
                this basis, so there is nothing to plot. The table below says what each one is
                missing.
              </p>
            )}
          </div>
          <HowSure frontier={frontier} names={names} />
        </div>
        {frontier.items.length ? (
          <div className="relative min-w-0 overflow-x-auto border-t border-border">
            <table className="type-secondary w-full min-w-[860px] text-left tabular-nums">
              <caption className="sr-only">Configurations, ranked on this basis</caption>
              <thead className="type-annotation text-muted">
                <tr>
                  {[
                    ["Configuration", ""],
                    ["Standing", ""],
                    ["Pass rate", "text-right"],
                    [`Repeat range, ${formatPercent(yMin)}–100%`, ""],
                    ["Cost per trial", "text-right"],
                    ["Median · p95 duration", "text-right"],
                    ["Resolved", "text-right"],
                  ].map(([label, align]) => (
                    <th
                      className={cn("px-4 py-2.5 font-medium first:pl-4 sm:first:pl-5", align)}
                      key={label}
                      scope="col"
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {frontier.items.map((item) => {
                  const name = names.get(item);
                  const itemStanding = standings.get(item.candidateKey)!;
                  const range = qualityRange(item);
                  const costRange = costRangeText(item);
                  const duration = durationText(latency.get(item.candidateKey));
                  const provenance = costProvenanceLabel(item.cost);
                  return (
                    <tr
                      className={cn(
                        "scroll-mt-10 border-t border-border align-top focus-visible:outline-2 focus-visible:-outline-offset-2! focus-visible:outline-accent",
                        item.isRecommended && "bg-accent-soft/40",
                      )}
                      id={rowId(item.candidateKey)}
                      key={item.candidateKey}
                      tabIndex={-1}
                    >
                      <th className="min-w-0 px-4 py-3 font-normal sm:pl-5" scope="row">
                        <span className="block font-semibold text-foreground [overflow-wrap:anywhere]">
                          {name.name}
                        </span>
                        <span className="block text-muted">{name.detail}</span>
                        <ModelIdentityNote item={item} />
                        {definitionLabels?.get(item.candidateKey) ? (
                          <span className="block text-muted [overflow-wrap:anywhere]">
                            {definitionLabels.get(item.candidateKey)}
                          </span>
                        ) : null}
                      </th>
                      <td className="max-w-64 space-y-1 px-4 py-3">
                        <StandingBadge standing={itemStanding} />
                        <span className="block text-muted">{itemStanding.detail}</span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <strong className="block">{passRate(item.quality.passRateBps)}</strong>
                        <span className="block text-muted">
                          {formatCount(item.counts.pass)} of{" "}
                          {formatCount(frontier.cohort.eligibleSlotCount)}
                        </span>
                      </td>
                      <td className="min-w-48 px-4 py-3">
                        {item.quality.passRateBps === null ? null : (
                          <RangeMark
                            high={range ? range.high / 10_000 : null}
                            label={`${name.name} pass rate`}
                            low={range ? range.low / 10_000 : null}
                            min={yMin}
                            reference={floorBps > 0 ? floorBps / 10_000 : undefined}
                            tone={item.status === "frontier" ? "accent" : "muted"}
                            value={item.quality.passRateBps / 10_000}
                          />
                        )}
                        <span className="mt-1 block text-muted">{qualityRangeText(item)}</span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <strong className="block">
                          {item.cost.meanCostUsd === null
                            ? "Cost unavailable"
                            : formatUsd(item.cost.meanCostUsd)}
                        </strong>
                        {provenance ? (
                          <span className="type-annotation mt-0.5 inline-flex rounded-full bg-control-muted px-2 py-0.5 font-medium text-muted">
                            {provenance}
                          </span>
                        ) : null}
                        {item.cost.provenance === "priced" ? (
                          <span className="ms-auto block max-w-56 text-muted">
                            {pricedExplanation(item.priceRevision)}
                          </span>
                        ) : null}
                        {costRange ? <span className="block text-muted">{costRange}</span> : null}
                        {item.cost.estimatedTrials ? (
                          <span className="block text-muted">
                            {plural(item.cost.estimatedTrials, "trial")} estimated
                          </span>
                        ) : null}
                        {item.cost.unavailableTrials ? (
                          <span className="block text-muted">
                            {plural(item.cost.unavailableTrials, "trial")} unavailable
                          </span>
                        ) : null}
                        {pricesHref && item.exclusions.includes("unavailable_cost") ? (
                          <span className="block">
                            <PricesPointer href={pricesHref} />
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {duration
                          ? `${duration.median ?? "unavailable"} · ${duration.p95 ?? "unavailable"}`
                          : "unavailable"}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {formatCount(item.counts.resolved)} of{" "}
                        {formatCount(frontier.cohort.eligibleSlotCount)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
        <p className="type-secondary border-t border-border px-4 py-3 text-muted sm:px-5">
          Dot: pass rate over all {plural(frontier.cohort.eligibleSlotCount, "trial")}. Band: lowest
          to highest repeat.{floorBps > 0 ? ` Dashed line: the ${floor} floor.` : ""} Cost is the
          run plus every scoring attempt by the selected scorer.{" "}
          {anyPriced(frontier)
            ? "Priced cost is the tokens measured in each trial × the model price pinned when this comparison was frozen."
            : null}
        </p>
        <ConfigurationPager firstHref={firstHref} nextHref={nextHref} />
      </div>
    </ContentSection>
  );
}

function ConfigurationPager({ firstHref, nextHref }: { firstHref?: string; nextHref?: string }) {
  if (!firstHref && !nextHref) return null;
  return (
    <nav
      aria-label="Configuration pages"
      className="flex flex-wrap gap-2 border-t border-border px-4 py-3 sm:px-5"
    >
      {firstHref ? (
        <ButtonLink className="ui-button" href={firstHref} prefetch={false}>
          First configurations
        </ButtonLink>
      ) : null}
      {nextHref ? (
        <ButtonLink className="ui-button" href={nextHref} prefetch={false}>
          Next configurations
        </ButtonLink>
      ) : null}
    </nav>
  );
}

/* ----------------------------------------------------------- route work */

export type RoutingDraftContext = {
  workspaceId: string;
  workspaceSlug: string;
  factoryId: string;
  factoryName: string;
};

function routableItems(frontier: BenchmarkFrontier) {
  return frontier.items.filter(
    ({ status, position }) => status !== "excluded" && position !== null,
  );
}

/** Whether there is anything a routing draft would accept on this basis. */
export function canRoute(frontier: BenchmarkFrontier) {
  return frontier.scorer !== null && routableItems(frontier).length > 0;
}

export function RouteWorkSection({
  comparison,
  definitionHref,
  frontier,
  names,
  number,
  routingDraft,
}: {
  comparison: Pick<BenchmarkComparison, "candidates" | "counts">;
  definitionHref: string;
  frontier: BenchmarkFrontier;
  names: ConfigurationNamer;
  number?: number;
  routingDraft: RoutingDraftContext;
}) {
  const { scorer, policy, cohort } = frontier;
  const eligible = routableItems(frontier);
  if (!scorer || !eligible.length) return null;
  // The primary target is what the verdict recommends. When the recommendation
  // is on another page of configurations, nothing else takes its place.
  const recommends =
    frontier.recommendation.status === "recommended" || frontier.recommendation.status === "tied";
  const primary = recommends ? eligible.find(({ isRecommended }) => isRecommended) : eligible[0];
  const others = eligible.filter(({ candidateKey }) => candidateKey !== primary?.candidateKey);
  const latency = latencyByKey(comparison);
  const draftCandidate = (item: Candidate) => {
    const name = names.get(item);
    return {
      key: item.candidateKey,
      label: `${name.name} · ${name.detail}`,
      measuredCost:
        item.cost.meanCostUsd === null ? null : `${formatUsd(item.cost.meanCostUsd)} per trial`,
      measuredP95: durationText(latency.get(item.candidateKey))?.p95 ?? null,
      costProvenance: item.cost.provenance,
    };
  };
  const evidenceFor = (primary: Candidate) => {
    const p95 = durationText(latency.get(primary.candidateKey))?.p95;
    return [
      {
        met: (primary.quality.passRateBps ?? -1) >= policy.qualityFloorBps,
        text: `Pass rate ${passRate(primary.quality.passRateBps)}`,
        note: `floor ${passRate(policy.qualityFloorBps, 2)}`,
      },
      {
        met: primary.counts.resolved >= policy.minimumResolved,
        text: plural(primary.counts.resolved, "resolved trial"),
        note: `minimum ${formatCount(policy.minimumResolved)}`,
      },
      primary.cost.pricedTrials > 0
        ? {
            met:
              primary.cost.measuredTrials + primary.cost.pricedTrials === cohort.eligibleSlotCount,
            text: `Cost measured or priced for ${formatCount(primary.cost.measuredTrials + primary.cost.pricedTrials)} of ${formatCount(cohort.eligibleSlotCount)}`,
            note:
              primary.cost.meanCostUsd === null
                ? "cost unavailable"
                : `${formatUsd(primary.cost.meanCostUsd)} per trial, priced`,
          }
        : {
            met: primary.cost.measuredTrials === cohort.eligibleSlotCount,
            text: `Cost measured for ${formatCount(primary.cost.measuredTrials)} of ${formatCount(cohort.eligibleSlotCount)}`,
            note:
              primary.cost.meanCostUsd === null
                ? "cost unavailable"
                : `${formatUsd(primary.cost.meanCostUsd)} per trial`,
          },
      {
        met: null,
        text: p95 ? `95th percentile duration ${p95}` : "95th percentile duration unavailable",
        note: "ceiling set in the draft",
      },
    ];
  };
  return (
    <ContentSection
      description={
        primary
          ? `Save a routing rule that sends one class of task to ${names.get(primary).name}. Live routing does not change until you activate the draft.`
          : "Save a routing rule for one class of task. The recommended configuration is on another page of configurations. Live routing does not change until you activate the draft."
      }
      headingId="route-work-heading"
      id="route-work"
      number={number}
      title="Route work"
    >
      <div className="ui-sheet min-w-0">
        <Stepper
          label="Route work"
          steps={[
            {
              label: "Compare",
              caption: `${plural(comparison.counts.terminal, "trial")} finished`,
              state: "done",
            },
            { label: "Review result", caption: "The steps above", state: "done" },
            { label: "Draft routing change", caption: "Saves a draft only", state: "current" },
            { label: "Activate", caption: "In Factory definition", state: "upcoming" },
          ]}
        />
        <BenchmarkRoutingDraft
          context={{
            ...routingDraft,
            experimentId: frontier.experimentId,
            suiteRevisionId: frontier.suite.revisionId,
            scorerRevisionId: scorer.id,
            qualityFloorBps: policy.qualityFloorBps,
            minimumResolved: policy.minimumResolved,
          }}
        >
          <div
            className={cn(
              "grid min-w-0 divide-y divide-border border-t border-border",
              primary && "md:grid-cols-2 md:divide-x md:divide-y-0",
            )}
          >
            {primary ? (
              <div className="min-w-0 space-y-3 p-4 sm:p-5">
                <h3 className="type-label">Evidence the rule will carry</h3>
                <ul className="type-secondary divide-y divide-border">
                  {evidenceFor(primary).map(({ met, note, text }) => (
                    <li
                      className="flex items-baseline justify-between gap-3 py-2 first:pt-0"
                      key={text}
                    >
                      <span className="flex items-baseline gap-2">
                        <i
                          aria-hidden="true"
                          className={cn(
                            "h-2 w-2 shrink-0 rounded-full",
                            met === null ? "bg-viz-muted" : met ? "bg-viz-good" : "bg-viz-warn",
                          )}
                        />
                        <span>{text}</span>
                      </span>
                      <span className="text-right text-muted">{note}</span>
                    </li>
                  ))}
                </ul>
                <p className="type-secondary text-muted">
                  Scored by {scorer.name} · Revision {scorer.revisionNumber} on{" "}
                  {frontier.suite.name} · Revision {frontier.suite.revisionNumber}. The floor and
                  minimum come from the filter row.
                </p>
              </div>
            ) : null}
            <div className="min-w-0 space-y-3 p-4 sm:p-5">
              <h3 className="type-label">Rule for a task class</h3>
              <p className="type-secondary text-muted">
                Name the class of task this rule covers. You can also set a maximum mean cost per
                trial and a longest 95th percentile duration; the measured or priced values are
                shown beside them.
              </p>
              <div className="flex flex-wrap items-center justify-between gap-3">
                {others.length ? (
                  <span className="type-secondary text-muted">
                    {primary ? "Or draft for " : "Draft for "}
                    {others.map((item, index) => (
                      <span key={item.candidateKey}>
                        {index ? (index === others.length - 1 ? " or " : ", ") : null}
                        <DraftRoutingChangeButton candidate={draftCandidate(item)} variant="link">
                          {names.get(item).name}
                        </DraftRoutingChangeButton>
                      </span>
                    ))}{" "}
                    {primary ? "instead." : "on this page."}
                  </span>
                ) : (
                  <span />
                )}
                {primary ? (
                  <DraftRoutingChangeButton candidate={draftCandidate(primary)} variant="primary" />
                ) : null}
              </div>
            </div>
          </div>
        </BenchmarkRoutingDraft>
        <div className="type-secondary flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-muted sm:px-5">
          <span>
            Saving creates a draft in Factory definition with this comparison attached as evidence.
          </span>
          <Link className={link} href={definitionHref}>
            Factory definition
          </Link>
        </div>
      </div>
    </ContentSection>
  );
}

/* ------------------------------------------------------------- progress */

const progressLegend = [
  { color: "good" as const, label: "Passed", shape: "dot" as const },
  { color: "bad" as const, label: "Not passed", shape: "dot" as const },
  { color: 1 as const, label: "Running or scoring", shape: "dot" as const },
  { color: "muted" as const, label: "Not finished", shape: "dot" as const },
];

export function ProgressSection({
  comparison,
  firstHref,
  frontier,
  names,
  nextHref,
  scheduleSentence,
}: {
  comparison: Pick<BenchmarkComparison, "candidates" | "scheduleState">;
  firstHref?: string;
  frontier: BenchmarkFrontier;
  names: ConfigurationNamer;
  nextHref?: string;
  scheduleSentence: string;
}) {
  const runs = new Map(
    comparison.candidates.map((candidate) => [candidate.candidateKey, candidate]),
  );
  const floor = frontier.policy.qualityFloorBps;
  return (
    <ContentSection
      actions={<Legend items={progressLegend} label="Trial states" />}
      description="What has run, what is left, and whether each configuration can be ranked once it finishes."
      headingId="progress-heading"
      id="cost-quality-frontier"
      title="Progress by configuration"
    >
      <div className="ui-sheet min-w-0">
        <div className="relative min-w-0 overflow-x-auto">
          <table className="type-secondary w-full min-w-[760px] text-left tabular-nums">
            <caption className="sr-only">Progress by configuration</caption>
            <thead className="type-annotation text-muted">
              <tr>
                <th className="px-4 py-2.5 font-medium sm:pl-5" scope="col">
                  Configuration
                </th>
                <th className="w-[30%] px-4 py-2.5 font-medium" scope="col">
                  {plural(frontier.cohort.eligibleSlotCount, "trial")} each
                </th>
                <th className="px-4 py-2.5 text-right font-medium" scope="col">
                  Finished
                </th>
                <th className="px-4 py-2.5 text-right font-medium" scope="col">
                  Passed so far
                </th>
                <th className="px-4 py-2.5 text-right font-medium" scope="col">
                  Cost so far
                </th>
                <th className="px-4 py-2.5 font-medium" scope="col">
                  Can it be ranked
                </th>
              </tr>
            </thead>
            <tbody>
              {frontier.items.map((item) => {
                const name = names.get(item);
                const run = runs.get(item.candidateKey);
                const { counts } = item;
                const notPassed = counts.resolved - counts.pass;
                const unscored = Math.max(0, counts.terminal - counts.resolved);
                // A trial can end without starting (canceled, or past its deadline
                // before it began), so started minus ended undercounts what is
                // running. Take the larger of that and the run read's own count,
                // and never more than the trials this cohort has left.
                const running = Math.min(
                  Math.max(0, counts.eligible - counts.terminal),
                  Math.max(0, counts.started - counts.terminal, run?.counts.running ?? 0),
                );
                const unfinished = Math.max(0, counts.eligible - counts.terminal - running);
                const lasting = lastingExclusions(item);
                const spend = run?.spend;
                const knownCost =
                  spend &&
                  spend.combined.measuredAttemptCount + spend.combined.estimatedAttemptCount > 0;
                return (
                  <tr
                    className="border-t border-border align-top"
                    id={rowId(item.candidateKey)}
                    key={item.candidateKey}
                    tabIndex={-1}
                  >
                    <th className="px-4 py-3 font-normal sm:pl-5" scope="row">
                      <span className="block font-semibold text-foreground">{name.name}</span>
                      <span className="block text-muted">{name.detail}</span>
                      <ModelIdentityNote item={item} />
                    </th>
                    <td className="px-4 py-3.5">
                      <SegmentBar
                        label={`${name.name} trials`}
                        segments={[
                          { color: "good", label: "passed", value: counts.pass },
                          { color: "bad", label: "not passed", value: notPassed },
                          { color: 1, label: "running or scoring", value: unscored + running },
                          { color: "muted", label: "not finished", value: unfinished },
                        ]}
                      />
                      {run && (run.counts.running || run.counts.pending) ? (
                        <span className="mt-1.5 block text-muted">
                          {formatCount(run.counts.running)} running ·{" "}
                          {formatCount(run.counts.pending)} waiting
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {formatCount(counts.terminal)} of {formatCount(counts.eligible)}
                    </td>
                    <td className="px-4 py-3 text-right">{formatCount(counts.pass)}</td>
                    <td className="px-4 py-3 text-right">
                      <span className="block whitespace-nowrap">
                        {knownCost ? formatUsd(spend.combined.knownUsd) : "None yet"}
                      </span>
                      {spend?.costUnavailableTrialCount ? (
                        <span className="block text-muted">
                          {plural(spend.costUnavailableTrialCount, "trial")} unavailable
                        </span>
                      ) : null}
                    </td>
                    <td className="max-w-64 space-y-1 px-4 py-3">
                      {lasting.length ? (
                        <>
                          <Status compact label="Not ranked" value="needs_attention" />
                          <span className="block text-muted">
                            {lasting.map((reason) => exclusionLabel(reason, floor)).join(". ")}
                          </span>
                        </>
                      ) : counts.terminal < counts.eligible || unscored ? (
                        <>
                          {running ? (
                            <Status compact label="Running" value="running" />
                          ) : unscored ? (
                            <Status compact label="Scoring" value="running" />
                          ) : (
                            <Status compact label="Waiting" value="queued" />
                          )}
                          <span className="block text-muted">
                            {plural(counts.eligible - counts.resolved, "trial")} to go
                          </span>
                        </>
                      ) : (
                        <Status compact label="Ready" value="complete" />
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="type-secondary border-t border-border px-4 py-3 text-muted sm:px-5">
          {scheduleSentence}
        </p>
        <ConfigurationPager firstHref={firstHref} nextHref={nextHref} />
      </div>
    </ContentSection>
  );
}

/** Every trial has run, but the frontier still waits on scores. */
export function scoringPending(
  frontier: Pick<BenchmarkFrontier, "recommendation">,
  counts: BenchmarkComparison["counts"],
) {
  return trialsToRun(counts) === 0 && frontier.recommendation.reason === "comparison_in_progress";
}

export function ProgressNextSteps({
  comparison,
  frontier,
  names,
  refresh,
}: {
  comparison: Pick<BenchmarkComparison, "counts" | "scheduleState">;
  frontier: BenchmarkFrontier;
  names: ConfigurationNamer;
  refresh: ReactNode;
}) {
  const { counts, scheduleState } = comparison;
  const left = trialsToRun(counts);
  const items: NextStep[] = [];
  if (scheduleState === "active" && left) {
    items.push({
      key: "wait",
      title: `Wait for ${plural(left, "trial")} to finish`,
      detail: `${formatCount(counts.running)} running, ${formatCount(counts.pending)} waiting. The recommendation and the quality against cost chart appear when they are done.`,
      action: refresh,
    });
  } else if (scheduleState === "active" && scoringPending(frontier, counts)) {
    items.push({
      key: "wait",
      title: "Wait for scoring to finish",
      detail:
        "Every trial has run. The recommendation and the quality against cost chart appear once the scores are in.",
      action: refresh,
    });
  }
  if (frontierIsComplete(frontier)) {
    const notPassed = frontier.items.reduce(
      (sum, item) => sum + item.counts.resolved - item.counts.pass,
      0,
    );
    if (notPassed) {
      items.push({
        key: "failures",
        title: `Look at the ${plural(notPassed, "trial")} that did not pass`,
        detail: "Nothing needs to finish before you read why a task failed.",
        action: (
          <a className={link} href="#comparison-trials">
            Trials
          </a>
        ),
      });
    }
  }
  for (const item of frontier.items) {
    const lasting = lastingExclusions(item);
    if (!lasting.length) continue;
    items.push({
      key: item.candidateKey,
      title: `${names.get(item).name} will stay unranked`,
      detail: `${lasting.map((reason) => exclusionLabel(reason, frontier.policy.qualityFloorBps)).join(". ")}.`,
    });
  }
  if (!items.length) return null;
  return (
    <ContentSection headingId="next-steps-heading" id="next-steps" title="What to do next">
      <div className="ui-sheet min-w-0">
        <NextSteps items={items} />
      </div>
    </ContentSection>
  );
}

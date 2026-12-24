import Link from "next/link";

import {
  formatCount,
  formatDuration,
  formatPercent,
  formatUsd,
  formatUtcDate,
  formatUtcDateTime,
} from "@/components/insights/format";
import { Dumbbell, Meter } from "@/components/insights/marks";
import { compareMeasures } from "@/components/insights/stat-tiles";
import { ContentSection } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import type {
  RoutingCanaryArmMetrics,
  RoutingCanaryReport,
} from "@/lib/model-routing/canary-report";
import { workspaceFactoryDefinitionPath } from "@/lib/routes";

import { Panel, SheetFoot, TextLink, ValuePairs, type ValuePair } from "./analytics-ui";
import { RoutingCanaryAlertEvidence } from "./routing-canary-alert-evidence";
import type { RoutingCanaryComparisonState } from "./routing-canary-data";

const reasonLabels = {
  insufficient_enrollment: "Too few sessions were assigned to one or both groups.",
  insufficient_quality: "Too few sessions have a usable score.",
  insufficient_spend: "Too few sessions have complete spend measurements.",
  insufficient_latency: "Too few sessions have measured latency.",
  incomparable_scores: "Scorer evidence differs between groups or is unavailable.",
  incomplete_usage: "Some attempts have unavailable or pending costs.",
  exposure_deviations:
    "Some sessions have a routing override, a fallback, or missing or mismatched execution evidence.",
} satisfies Record<RoutingCanaryReport["reasons"][number], string>;

const percent = (value: number) => formatPercent(value, { digits: 2 });
const count = (value: number) => formatCount(value);
const money = (value: number | null) =>
  value === null ? "Unavailable" : formatUsd(value, { precision: "cents" });

type MetricDisplay = { value: string; coverage: string };
type Metric = { label: string; show: (arm: RoutingCanaryArmMetrics) => MetricDisplay };

const metrics: Metric[] = [
  {
    label: "Assigned sessions",
    show: (arm) => ({
      value: count(arm.assignedSessions),
      coverage: `${count(arm.startedSessions)} started · ${count(arm.assignedSessions - arm.startedSessions)} without a started attempt`,
    }),
  },
  {
    label: "Run attempts",
    show: (arm) => ({
      value: count(arm.startedAttempts),
      coverage: `${count(arm.succeededAttempts)} succeeded · ${count(arm.failedAttempts)} failed · ${count(arm.canceledAttempts)} canceled · ${count(arm.pendingAttempts)} pending`,
    }),
  },
  {
    label: "Scored pass rate",
    show: (arm) => ({
      value: arm.scoredSessions ? percent(arm.scorePasses / arm.scoredSessions) : "Unavailable",
      coverage: `${count(arm.scorePasses)} passed · ${count(arm.scoreFailures)} failed · ${count(arm.unavailableScoreSessions)} without a pass or fail (${count(arm.scorePendingSessions)} pending, ${count(arm.scoreNotSampledSessions)} unsampled, ${count(arm.scoreInconclusiveSessions)} inconclusive)`,
    }),
  },
  {
    label: "Known spend",
    show: (arm) => ({
      value: money(arm.knownSpendUsd),
      coverage: `${count(arm.measuredCostAttempts)} measured attempts · ${count(arm.estimatedCostAttempts)} estimated · ${count(arm.unavailableCostAttempts)} unavailable · ${count(arm.pendingCostAttempts)} pending`,
    }),
  },
  {
    label: "Mean spend per complete session",
    show: (arm) => ({
      value: money(arm.meanSpendUsd),
      coverage: `${count(arm.completeSpendSessions)} sessions with complete spend`,
    }),
  },
  {
    label: "Mean run time per session",
    show: (arm) => ({
      value: arm.meanLatencyMs === null ? "Unavailable" : formatDuration(arm.meanLatencyMs / 1_000),
      coverage: `${count(arm.knownLatencySessions)} measured · ${count(arm.assignedSessions - arm.knownLatencySessions)} unavailable`,
    }),
  },
  {
    label: "Routing evidence",
    show: (arm) => ({
      value: `${count(arm.exposureMismatchSessions)} unverified or mismatched`,
      coverage: `${count(arm.overriddenSessions)} overrides · ${count(arm.fallbackSessions)} fallbacks`,
    }),
  },
];

function MetricCell({ value, coverage }: MetricDisplay) {
  return (
    <td className="break-words px-3 py-3 align-top sm:px-5">
      <p className="font-medium tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted">{coverage}</p>
    </td>
  );
}

function CohortTitle({
  name,
  activationNumber,
  href,
}: {
  name: string;
  activationNumber: number;
  href?: string;
}) {
  const revision = `Release #${activationNumber}`;
  return (
    <>
      {name}
      {href ? (
        <Link
          className="mt-1 block text-xs font-normal text-accent underline underline-offset-2"
          href={href}
          prefetch={false}
        >
          {revision}
        </Link>
      ) : (
        <span className="mt-1 block text-xs font-normal text-muted">{revision}</span>
      )}
    </>
  );
}

export function RoutingCanaryComparison({
  canManageFactory,
  factoryId,
  latestAlertHref,
  liveReportHref,
  state,
  workspaceSlug,
}: {
  canManageFactory?: boolean;
  factoryId: string;
  latestAlertHref?: string;
  liveReportHref?: string;
  state: RoutingCanaryComparisonState;
  workspaceSlug: string;
}) {
  if (state.kind === "unavailable") {
    return (
      <ContentSection
        headingId="routing-canary-title"
        id="routing-canary"
        title="Routing change under test"
      >
        <div className="ui-sheet space-y-2 p-4 sm:p-5">
          <p className="type-secondary text-muted">
            {state.alertRequested
              ? "This retained routing alert is unavailable. It may have expired, or the link points at another factory."
              : "This canary comparison is unavailable. It may have ended, or the link points at another factory."}
          </p>
        </div>
      </ContentSection>
    );
  }
  const report = state.kind === "retained" ? state.alert.report : state.report;
  const { baseline, candidate, canary, outsideClassSessions, reasons, status, window } = report;
  const definitionHref = (revision: string, activation: number) =>
    canManageFactory
      ? `${workspaceFactoryDefinitionPath(workspaceSlug, {
          factory: factoryId,
          revision,
          activation,
        })}#revision-history`
      : undefined;
  const baselineHref = definitionHref(canary.baselineRevisionId, canary.baselineActivationNumber);
  const candidateHref = definitionHref(canary.candidateRevisionId, canary.activationNumber);
  const minimum = canary.minimumSupport;
  const meterMax = Math.max(minimum, baseline.assignedSessions, candidate.assignedSessions, 1);
  const assigned = baseline.assignedSessions + candidate.assignedSessions;
  const deviations = baseline.exposureMismatchSessions + candidate.exposureMismatchSessions;
  const fallbacks = baseline.fallbackSessions + candidate.fallbackSessions;
  const overrides = baseline.overriddenSessions + candidate.overriddenSessions;
  const passRate = (arm: RoutingCanaryArmMetrics) =>
    arm.scoredSessions ? arm.scorePasses / arm.scoredSessions : null;
  const seconds = (arm: RoutingCanaryArmMetrics) =>
    arm.meanLatencyMs === null ? null : arm.meanLatencyMs / 1_000;
  const pairs: ValuePair[] = [
    pair({
      key: "pass-rate",
      label: "Scored pass rate",
      sublabel: `${count(baseline.scorePasses)} of ${count(baseline.scoredSessions)}, then ${count(candidate.scorePasses)} of ${count(candidate.scoredSessions)}`,
      before: passRate(baseline),
      after: passRate(candidate),
      better: "higher",
      format: "pct",
      max: 1,
      show: (value) => formatPercent(value),
    }),
    pair({
      key: "spend",
      label: "Mean spend per session",
      sublabel: "Sessions with complete spend",
      before: baseline.meanSpendUsd,
      after: candidate.meanSpendUsd,
      better: "lower",
      format: "usd",
      show: (value) => formatUsd(value, { precision: "cents" }),
    }),
    pair({
      key: "run-time",
      label: "Mean run time per session",
      sublabel: "Wall time of all attempts",
      before: seconds(baseline),
      after: seconds(candidate),
      better: "lower",
      format: "dur",
      show: (value) => formatDuration(value),
    }),
  ];
  const release = (activation: number, href?: string) =>
    href ? (
      <Link
        className="text-xs text-accent underline underline-offset-2"
        href={href}
        prefetch={false}
      >
        {`Release #${activation}`}
      </Link>
    ) : (
      <span className="text-xs text-muted">{`Release #${activation}`}</span>
    );

  return (
    <ContentSection
      actions={
        status === "comparable" ? (
          <Status label="Comparable" value="complete" compact />
        ) : (
          <Status label="Inconclusive" value="needs_attention" compact />
        )
      }
      description={
        <>
          {`Release #${canary.activationNumber} sends ${percent(canary.candidateBps / 10_000)} of ${canary.taskClassSlug} sessions to the candidate routing. `}
          {`${state.kind === "retained" ? "Retained window" : "Running"} ${formatUtcDate(window.from)} to ${formatUtcDate(window.to)}; it has its own dates and ignores the range above.`}
        </>
      }
      headingId="routing-canary-title"
      id="routing-canary"
      title="Routing change under test"
    >
      <div className="ui-sheet min-w-0 divide-y divide-border">
        <p className="sr-only">
          {canary.taskClassSlug} · {percent(canary.candidateBps / 10_000)} candidate share target
        </p>
        {state.kind === "ready" && state.latestAlert && latestAlertHref ? (
          <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
            <Status compact label="Routing degradation alert" value="needs_attention" />
            <Link
              className="text-sm text-accent underline underline-offset-2"
              href={latestAlertHref}
              prefetch={false}
            >
              View retained alert evidence
            </Link>
          </div>
        ) : null}
        {state.kind === "retained" ? (
          <RoutingCanaryAlertEvidence
            alert={state.alert}
            canManageFactory={canManageFactory}
            factoryId={factoryId}
            frozenScorerRevision={state.frozenScorerRevision}
            liveReportHref={liveReportHref}
            workspaceSlug={workspaceSlug}
          />
        ) : null}
        <div className="grid min-w-0 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          <Panel
            caption={`Each group needs ${count(minimum)} before the comparison counts.`}
            title="Sessions assigned"
          >
            <dl className="space-y-3 text-[13px]">
              {(
                [
                  ["Baseline", baseline, canary.baselineActivationNumber, baselineHref],
                  ["Candidate", candidate, canary.activationNumber, candidateHref],
                ] as const
              ).map(([name, arm, activation, href]) => (
                <div
                  className="grid grid-cols-[7.5rem_minmax(0,1fr)_max-content] items-center gap-x-3"
                  key={name}
                >
                  <dt>
                    <span className="block font-medium">{name}</span>
                    {release(activation, href)}
                  </dt>
                  <dd>
                    <Meter
                      label={`${name} sessions assigned`}
                      max={meterMax}
                      target={minimum}
                      tone={arm.assignedSessions >= minimum ? "good" : "accent"}
                      value={arm.assignedSessions}
                      valueText={`${count(arm.assignedSessions)} assigned, needs ${count(minimum)}`}
                    />
                  </dd>
                  <dd className="text-right tabular-nums">
                    <strong className="font-semibold">{count(arm.assignedSessions)}</strong>{" "}
                    <span className="text-muted">of {count(minimum)}</span>
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-muted">
              {shortfall(
                minimum - baseline.assignedSessions,
                minimum - candidate.assignedSessions,
              ) ??
                `Needs at least ${count(minimum)} sessions per group. ${count(outsideClassSessions)} sessions outside this task class.`}
            </p>
          </Panel>
          <Panel
            caption={`Gray dot is the baseline, colored dot is the candidate.${status === "comparable" ? "" : ` Provisional until the comparison is complete.`}`}
            title="Baseline to candidate"
          >
            <ValuePairs label="Baseline to candidate" rows={pairs} />
          </Panel>
        </div>
        {reasons.length ? (
          <div className="space-y-1.5 px-4 py-3 sm:px-5">
            <p className="text-[13px] font-medium">Why it isn’t comparable yet</p>
            <ul
              className="type-secondary list-disc space-y-1 pl-5 text-muted"
              aria-label="Comparison limits"
            >
              {reasons.map((reason) => (
                <li key={reason}>{reasonLabels[reason]}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <details className="group">
          <summary className="type-secondary cursor-pointer px-4 py-3 font-medium marker:text-muted hover:bg-control-muted focus-visible:outline-2 focus-visible:-outline-offset-2! focus-visible:outline-accent sm:px-5">
            All measures by group
          </summary>
          <div className="relative overflow-x-auto">
            <table className="type-secondary w-full min-w-[36rem] table-fixed text-left">
              <caption className="sr-only">
                Baseline and candidate outcomes by assigned group
              </caption>
              <thead>
                <tr>
                  <th
                    className="w-1/4 break-words px-3 py-3 align-top font-medium sm:px-5"
                    scope="col"
                  >
                    Measure
                  </th>
                  <th className="break-words px-3 py-3 align-top font-medium sm:px-5" scope="col">
                    <CohortTitle
                      name="Baseline"
                      activationNumber={canary.baselineActivationNumber}
                    />
                  </th>
                  <th className="break-words px-3 py-3 align-top font-medium sm:px-5" scope="col">
                    <CohortTitle name="Candidate" activationNumber={canary.activationNumber} />
                  </th>
                </tr>
              </thead>
              <tbody>
                {metrics.map(({ label, show }) => (
                  <tr key={label} className="border-t border-border">
                    <th className="break-words px-3 py-3 align-top font-medium sm:px-5" scope="row">
                      {label}
                    </th>
                    <MetricCell {...show(baseline)} />
                    <MetricCell {...show(candidate)} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
        <SheetFoot
          links={
            candidateHref ? (
              <TextLink href={candidateHref}>{`Open release #${canary.activationNumber}`}</TextLink>
            ) : undefined
          }
        >
          <p>
            {`Of ${plural(assigned, "assigned session")}: ${plural(overrides, "override")}, ${plural(fallbacks, "fallback")}, ${count(deviations)} with unverified or mismatched execution. A session can appear in more than one count.`}{" "}
            {`Observed as of ${formatUtcDateTime(window.asOf)}.`}
          </p>
        </SheetFoot>
      </div>
    </ContentSection>
  );
}

function shortfall(baseline: number, candidate: number) {
  if (baseline > 0 && candidate > 0)
    return `Too early to call. The baseline needs ${plural(baseline)} more and the candidate ${plural(candidate)} more.`;
  if (candidate > 0) return `Too early to call. The candidate needs ${plural(candidate)} more.`;
  if (baseline > 0) return `Too early to call. The baseline needs ${plural(baseline)} more.`;
  return null;
}

function plural(value: number, noun = "session") {
  return `${count(value)} ${value === 1 ? noun : `${noun}s`}`;
}

function pair({
  key,
  label,
  sublabel,
  before,
  after,
  better,
  format,
  max,
  show,
}: {
  key: string;
  label: string;
  sublabel: string;
  before: number | null;
  after: number | null;
  better: "higher" | "lower";
  format: "dur" | "pct" | "usd";
  max?: number;
  show: (value: number) => string;
}): ValuePair {
  const top = max ?? Math.max(before ?? 0, after ?? 0) * 1.25;
  const change =
    before !== null && after !== null
      ? compareMeasures(after, before, {
          better,
          format,
          mode: format === "pct" ? "points" : "difference",
        })
      : null;
  return {
    key,
    label,
    sublabel,
    mark: (
      <Dumbbell
        after={after}
        before={before}
        better={better}
        format={format}
        label={`${label}, baseline to candidate`}
        max={top > 0 ? top : 1}
      />
    ),
    value:
      after === null ? <span className="font-normal text-muted">unavailable</span> : show(after),
    delta: change ? { ...change, versus: "vs baseline" } : null,
  };
}

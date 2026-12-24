import Link from "next/link";
import type { ReactNode } from "react";

import { formatCount, formatDurationMs, formatUsd, toMeasure } from "@/components/insights/format";
import { Legend } from "@/components/insights/legend";
import { FactList } from "@/components/insights/lists";
import { SegmentBar } from "@/components/insights/marks";
import { ButtonLink } from "@/components/ui/button";
import { ContentSection, EmptyState } from "@/components/ui/page-sections";
import { Status, type StatusValue } from "@/components/ui/status";
import type {
  BenchmarkComparison,
  BenchmarkComparisonTrial,
} from "@/lib/factory-benchmarks/comparison-contracts";

import type { ConfigurationNamer } from "./benchmark-comparison-model";
import { BenchmarkComparisonTrialFocus } from "./benchmark-comparison-trial-focus";
import { benchmarkReasonLabel, benchmarkTrialDisplayState } from "./benchmark-trial-labels";

type Score = BenchmarkComparisonTrial["scores"][number];

const scoreStates = {
  pass: { label: "Passed", value: "approved" },
  fail: { label: "Failed", value: "failed" },
  inconclusive: { label: "Inconclusive", value: "needs_attention" },
  skipped: { label: "Skipped", value: "skipped" },
  error: { label: "Scorer error", value: "failed" },
  unavailable: { label: "Unavailable", value: "blocked" },
  pending: { label: "Scoring", value: "queued" },
} satisfies Record<Score["status"], { label: string; value: StatusValue }>;

/** Replay policy profiles, named so that "blocked" doesn't read as a failure. */
export const replayPolicyNames: Record<string, string> = {
  blocked: "Tool calls blocked",
  recorded_fixtures: "Recorded fixtures",
  isolated_test: "Isolated test",
};

function selectedScore(trial: BenchmarkComparisonTrial, scorerRevisionId: string | null) {
  if (scorerRevisionId)
    return trial.scores.find((score) => score.scorerRevisionId === scorerRevisionId);
  return trial.scores.length === 1 ? trial.scores[0] : undefined;
}

function ScoreCell({ score, trial }: { score?: Score; trial: BenchmarkComparisonTrial }) {
  if (score) {
    const state = scoreStates[score.status];
    return (
      <>
        <Status compact label={state.label} value={state.value} />
        {score.reason && score.status !== "pass" && score.status !== "fail" ? (
          <span className="mt-1 block text-muted">{benchmarkReasonLabel(score.reason)}</span>
        ) : null}
      </>
    );
  }
  const text =
    trial.status === "failed" || trial.status === "timed_out"
      ? "Not scored · counts as not passed"
      : trial.status === "excluded"
        ? (trial.eligibilityReason ?? "Left out of the comparison")
        : trial.status === "pending" || trial.status === "running"
          ? "Scored after the run"
          : "Not scored";
  return <span className="text-muted">{text}</span>;
}

function notRun(trial: BenchmarkComparisonTrial) {
  return !trial.started && (trial.status === "excluded" || trial.status === "pending");
}

function CostCell({ trial }: { trial: BenchmarkComparisonTrial }) {
  const { combined, costUnavailableTrialCount } = trial.spend;
  if (notRun(trial)) return <span className="text-muted">Not run</span>;
  if (costUnavailableTrialCount) return <span className="text-muted">unavailable</span>;
  if (combined.measuredAttemptCount + combined.estimatedAttemptCount === 0)
    return (
      <span className="text-muted">{trial.status === "running" ? "Not yet" : "unavailable"}</span>
    );
  return (
    <>
      {formatUsd(combined.knownUsd)}
      {combined.estimatedAttemptCount ? (
        <span className="block text-muted">includes estimate</span>
      ) : null}
    </>
  );
}

export function BenchmarkComparisonTrials({
  comparison,
  firstHref,
  names,
  nextHref,
  pageKey,
  scorerRevisionId,
  trialHref,
}: {
  comparison: Pick<BenchmarkComparison, "counts" | "repetitions" | "trialRows">;
  firstHref?: string;
  names: ConfigurationNamer;
  nextHref?: string;
  pageKey: string;
  scorerRevisionId: string | null;
  trialHref: (trialId: string) => string;
}) {
  const rows = comparison.trialRows;
  return (
    <ContentSection
      actions={
        rows.length ? (
          <span className="type-secondary text-muted tabular-nums">
            {formatCount(rows.length)} of {formatCount(comparison.counts.planned)} on this page
          </span>
        ) : null
      }
      className="scroll-mt-24"
      description="Every frozen trial behind the numbers above. Open one to read the task, the output and the score."
      headingId="comparison-trials-heading"
      id="comparison-trials"
      title="Trials"
    >
      <BenchmarkComparisonTrialFocus pageKey={pageKey} />
      <div className="ui-sheet min-w-0">
        {rows.length ? (
          <div className="relative min-w-0 overflow-x-auto">
            <table className="type-secondary w-full min-w-[760px] text-left tabular-nums">
              <caption className="sr-only">Frozen trials</caption>
              <thead className="type-annotation text-muted">
                <tr>
                  <th className="px-4 py-2.5 font-medium sm:pl-5" scope="col">
                    Trial
                  </th>
                  <th className="px-4 py-2.5 font-medium" scope="col">
                    Configuration
                  </th>
                  <th className="px-4 py-2.5 font-medium" scope="col">
                    Run
                  </th>
                  <th className="px-4 py-2.5 font-medium" scope="col">
                    Score
                  </th>
                  <th className="px-4 py-2.5 text-right font-medium" scope="col">
                    Duration
                  </th>
                  <th className="px-4 py-2.5 text-right font-medium sm:pr-5" scope="col">
                    Cost
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((trial) => {
                  const { label, value } = benchmarkTrialDisplayState(trial);
                  const name = names.get({
                    candidateKey: trial.candidateKey,
                    plannedHarness: trial.plannedHarness,
                    plannedModel: trial.plannedModel,
                    position: trial.candidatePosition,
                  });
                  const runReason =
                    trial.reason &&
                    trial.reason !== "schedule_unconfigured" &&
                    trial.reason !== trial.eligibilityReason &&
                    trial.status !== "excluded"
                      ? benchmarkReasonLabel(trial.reason)
                      : trial.deadlineElapsed && trial.status !== "timed_out"
                        ? "Deadline elapsed"
                        : null;
                  return (
                    <tr className="border-t border-border align-top" key={trial.trialId}>
                      <th className="px-4 py-3 font-normal sm:pl-5" scope="row">
                        <Link
                          className="scroll-mt-24 font-semibold text-foreground hover:text-accent"
                          href={trialHref(trial.trialId)}
                          id={`trial-${trial.trialId}`}
                          prefetch={false}
                        >
                          {trial.task.name}
                          <span className="sr-only">
                            {" · "}
                            {name.name} · Repeat {trial.repetition}
                          </span>
                        </Link>
                        <span className="block text-muted">
                          Repeat {trial.repetition} of {comparison.repetitions}
                        </span>
                      </th>
                      <td className="px-4 py-3">
                        <span className="block text-foreground">{name.name}</span>
                        <span className="block text-muted">{name.detail}</span>
                      </td>
                      <td className="px-4 py-3">
                        <Status compact label={label} value={value} />
                        {runReason ? (
                          <span className="mt-1 block text-muted">{runReason}</span>
                        ) : null}
                      </td>
                      <td className="max-w-56 px-4 py-3">
                        <ScoreCell score={selectedScore(trial, scorerRevisionId)} trial={trial} />
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {notRun(trial) ? (
                          <span className="text-muted">Not run</span>
                        ) : trial.wallRuntimeMs === null ? (
                          <span className="text-muted">
                            {trial.status === "running" ? "Running" : "unavailable"}
                          </span>
                        ) : (
                          formatDurationMs(trial.wallRuntimeMs, { style: "precise" })
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap sm:pr-5">
                        <CostCell trial={trial} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            density="compact"
            description="No trials left on this page—head back to the first page."
            illustration="page-end"
            surface="embedded"
            title="No trials on this page."
          />
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 sm:px-5">
          <span className="type-secondary text-muted">Ordered by task, then configuration.</span>
          {firstHref || nextHref ? (
            <nav aria-label="Trial pages" className="flex flex-wrap gap-2">
              {firstHref ? (
                <ButtonLink className="ui-button" href={firstHref} prefetch={false}>
                  First trials
                </ButtonLink>
              ) : null}
              {nextHref ? (
                <ButtonLink className="ui-button" href={nextHref} prefetch={false}>
                  Next trials
                </ButtonLink>
              ) : null}
            </nav>
          ) : null}
        </div>
      </div>
    </ContentSection>
  );
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${formatCount(count)} ${count === 1 ? one : many}`;
}

/** The left half of "Run details and exports": what was frozen and what it cost. */
export function BenchmarkComparisonRunDetails({
  comparison,
  policyLabel,
  scheduleNote,
  scheduleSummary,
  suiteHref,
}: {
  comparison: BenchmarkComparison;
  policyLabel: string;
  scheduleNote?: ReactNode;
  scheduleSummary: string;
  suiteHref: string;
}) {
  const { counts, spend, suite } = comparison;
  const { execution, evaluation, combined } = spend;
  const measured = combined.measuredAttemptCount > 0;
  const runs = toMeasure(execution.measuredUsd);
  const scoring = toMeasure(evaluation.measuredUsd);
  const reserved = toMeasure(combined.reservedUsd) ?? 0;
  const caveats = [
    combined.estimatedAttemptCount
      ? `${formatUsd(combined.estimatedUsd)} estimated`
      : "nothing estimated",
    spend.costUnavailableTrialCount
      ? `${plural(spend.costUnavailableTrialCount, "trial")} with unavailable cost`
      : "nothing unavailable",
  ];
  return (
    <div className="min-w-0 space-y-3 p-4 sm:p-5">
      <h3 className="type-label">Cost of running this comparison</h3>
      {measured ? (
        <>
          <SegmentBar
            format="usd"
            label="Measured cost by part"
            segments={[
              { color: 1, label: "runs", value: runs },
              { color: 2, label: "scoring", value: scoring },
            ]}
            size="tall"
          />
          <Legend
            items={[
              { color: 1, label: "Runs", shape: "dot", value: formatUsd(runs) },
              { color: 2, label: "Scoring", shape: "dot", value: formatUsd(scoring) },
            ]}
            label="Cost parts"
          />
        </>
      ) : null}
      <p className="type-secondary">
        <strong>
          {measured ? `${formatUsd(combined.measuredUsd)} measured` : "No measured cost yet"}
        </strong>{" "}
        <span className="text-muted">
          {caveats.join(" · ")}.
          {reserved > 0 ? ` ${formatUsd(reserved)} is held in budget reserves.` : ""} Budget
          reserves are not charges.
        </span>
      </p>
      <FactList
        items={[
          {
            label: "Suite",
            value: (
              <Link className="underline underline-offset-4 hover:text-accent" href={suiteHref}>
                {suite.name} · Revision {suite.revisionNumber}
              </Link>
            ),
          },
          { label: "Configurations", value: formatCount(comparison.candidateCount) },
          {
            label: "Repeats",
            value: `${formatCount(comparison.repetitions)} per task and configuration`,
          },
          {
            label: "Trials",
            value: `${formatCount(counts.planned)} planned · ${formatCount(counts.eligible)} compared · ${formatCount(counts.excluded)} excluded`,
          },
          { label: "Replay policy", value: policyLabel },
          { label: "Trial timeout", value: formatDurationMs(comparison.timeoutMs) },
          { label: "Seed", value: <span className="font-mono">{comparison.seed}</span> },
          {
            label: "Schedule",
            value: (
              <>
                {scheduleSummary}
                {scheduleNote ? (
                  <span className="mt-1 block text-muted">{scheduleNote}</span>
                ) : null}
              </>
            ),
          },
        ]}
      />
    </div>
  );
}

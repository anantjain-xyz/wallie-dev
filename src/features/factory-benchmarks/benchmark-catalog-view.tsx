import Link from "next/link";
import type { ReactNode } from "react";

import { formatUtcDate, formatUtcDateTime } from "@/components/insights/format";
import { Legend } from "@/components/insights/legend";
import { Stepper, type StepperStep } from "@/components/insights/lists";
import { SegmentBar } from "@/components/insights/marks";
import type { VerdictProps } from "@/components/insights/verdict";
import { ButtonLink } from "@/components/ui/button";
import { ContentSection, EmptyState } from "@/components/ui/page-sections";
import { agentRunStatusValue, Status } from "@/components/ui/status";
import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import {
  workspaceBenchmarkComparisonPath,
  workspaceBenchmarkSuitePath,
  workspaceRunDetailPath,
} from "@/lib/routes";
import type { Database } from "@/lib/supabase/database.types";
import { cn } from "@/lib/utils";

import {
  comparisonAction,
  comparisonState,
  comparisonStatus,
  pausedDetail,
  plural,
  trialProgressText,
  trialSegments,
  type BenchmarkComparisonHistory,
  type BenchmarkComparisonItem,
  type ComparisonState,
} from "./benchmark-insights";
import { CaptureBenchmarkRun } from "./capture-run.client";
import { benchmarkPurposeLabel } from "./curation-labels";

/* Shared table chrome for the benchmark pages (catalog, first run and suite). */
export const tableClass = "w-full min-w-[640px] border-collapse text-[13px] leading-5";
export const headRowClass =
  "type-label border-b border-border text-left font-semibold uppercase tracking-[0.06em] text-muted";
export const headCellClass =
  "px-3 py-2.5 align-bottom first:pl-4 last:pr-4 sm:first:pl-5 sm:last:pr-5";
export const cellClass = "px-3 py-3 align-top first:pl-4 last:pr-4 sm:first:pl-5 sm:last:pr-5";
export const rowLinkClass =
  "rounded-content font-semibold text-foreground [overflow-wrap:anywhere] hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
export const textLinkClass =
  "rounded-content font-medium text-foreground underline underline-offset-4 hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export const trialLegend = (
  <Legend
    items={[
      { color: "good", label: "Succeeded", shape: "dot" },
      { color: "bad", label: "Failed or timed out", shape: "dot" },
      { color: "warn", label: "Canceled or unavailable", shape: "dot" },
      { color: "muted", label: "Not finished", shape: "dot" },
    ]}
    label="Trial bar"
  />
);

export type BenchmarkSuiteRow =
  Database["public"]["Functions"]["list_factory_benchmark_suites"]["Returns"][number];

export function comparisonName(comparison: Pick<BenchmarkComparisonItem, "createdAt">) {
  return `Comparison saved ${formatUtcDateTime(comparison.createdAt, { year: true })}`;
}

const stateNotes: Record<ComparisonState, string> = {
  canceled: "Canceled before every trial finished",
  complete: "Trial results are on the comparison page",
  not_started: "The plan is saved; nothing is running",
  nothing_to_run: "None of its tasks can be replayed",
  // A claimed trial can still finish after a pause, so only new starts stop.
  paused: "Schedule paused; no new trials will start",
  running: "Results come once trials finish",
  scoring: "Trials finished; scores are still to come",
};

export function ComparisonTrials({
  comparison,
  label,
}: {
  comparison: BenchmarkComparisonItem;
  label: string;
}) {
  const { counts } = comparison;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <SegmentBar
        className="max-w-48"
        label={label}
        segments={trialSegments(counts)}
        total={counts.eligible}
      />
      <span className="tabular-nums">{trialProgressText(counts)}</span>
      {counts.excluded ? (
        <span className="text-xs text-muted">{plural(counts.excluded, "trial")} left out</span>
      ) : null}
    </div>
  );
}

/** The five-step benchmark workflow, on its own sheet. */
export function BenchmarkWorkflow({
  description,
  steps,
}: {
  description: string;
  steps: readonly StepperStep[];
}) {
  return (
    <ContentSection
      description={description}
      headingId="benchmark-workflow-heading"
      id="benchmark-workflow"
      title="Benchmark workflow"
    >
      <div className="ui-sheet overflow-hidden">
        <Stepper label="Benchmark workflow" steps={steps} />
      </div>
    </ContentSection>
  );
}

/**
 * The catalog verdict. Comparisons carry trial counts but not pass rates, so
 * the sentence names the newest comparison that needs a look and sends the
 * admin to its page, where the result lives.
 */
export function catalogVerdict({
  comparisons,
  comparisonHref,
}: {
  comparisons: BenchmarkComparisonHistory | null;
  comparisonHref: (comparison: BenchmarkComparisonItem) => string;
}): VerdictProps {
  if (!comparisons) {
    return {
      detail: "Open a suite to see its tasks and how many of them can be replayed.",
      headline: "Comparison results are visible to factory managers.",
    };
  }
  if (comparisons.failed) {
    return {
      detail: "The suites below loaded. Reload the page to try reading comparisons again.",
      headline: "Comparison history could not be loaded.",
      tone: "warn",
    };
  }
  const { complete, items } = comparisons;
  // Past the page limit these are counts over the newest comparisons only.
  const atLeast = complete ? "" : "at least ";
  const find = (...states: ComparisonState[]) =>
    items.filter((item) => states.includes(comparisonState(item)));
  const running = find("running", "scoring");
  const waiting = find("not_started", "paused");
  // The verdict follows the newest comparison that can still say something, as
  // the suite rows do: canceled plans and plans with nothing to run are skipped.
  const newest = items.find((item) => {
    const state = comparisonState(item);
    return state !== "canceled" && state !== "nothing_to_run";
  });
  const newestState = newest ? comparisonState(newest) : undefined;
  const finished = newestState === "complete" ? newest : undefined;
  const link = (comparison: BenchmarkComparisonItem, label: string) => (
    <ButtonLink className="ui-button ui-button-primary" href={comparisonHref(comparison)}>
      {label}
    </ButtonLink>
  );
  const others = [
    running.length ? `${atLeast}${plural(running.length, "comparison")} still running` : null,
    waiting.length
      ? `${atLeast}${plural(waiting.length, "saved plan")} not started or paused`
      : null,
  ].filter(Boolean);
  const othersSentence = others.length ? ` Also: ${others.join(", ")}.` : "";

  if (finished) {
    const { counts } = finished;
    return {
      action: link(finished, "Read the result"),
      detail: `Saved ${formatUtcDate(finished.createdAt)}. Its trial results are on the comparison page.${othersSentence}`,
      headline: `The latest finished comparison is on ${finished.suite.name}: ${counts.succeeded} of ${plural(counts.eligible, "trial")} succeeded.`,
    };
  }
  if (newestState === "running" && newest) {
    return {
      action: link(newest, "Watch progress"),
      detail: "Results come once its trials finish.",
      headline: `A comparison on ${newest.suite.name} is running: ${newest.counts.terminal} of ${plural(newest.counts.eligible, "trial")} finished.`,
    };
  }
  if (newestState === "scoring" && newest) {
    return {
      action: link(newest, "Watch progress"),
      detail: "Results come once every score is in.",
      headline: `A comparison on ${newest.suite.name} is being scored: ${newest.counts.terminal} of ${plural(newest.counts.eligible, "trial")} finished.`,
    };
  }
  if ((newestState === "not_started" || newestState === "paused") && newest) {
    const paused = newest.scheduleState === "paused";
    return {
      action: link(newest, "Open the comparison"),
      detail: paused
        ? pausedDetail(newest)
        : "Nothing runs, and nothing is spent, until its trials start.",
      headline: paused
        ? `The comparison on ${newest.suite.name} is paused at ${newest.counts.terminal} of ${plural(newest.counts.eligible, "trial")}.`
        : `The comparison plan on ${newest.suite.name}, saved ${formatUtcDate(newest.createdAt)}, has not started.`,
      tone: "warn",
    };
  }
  return {
    detail:
      "Open a suite and choose Run comparison to replay its tasks under the current configuration and one change.",
    headline: complete
      ? "No comparison has a result yet."
      : "None of this factory’s newest 500 comparisons has a result yet.",
  };
}

function NextStep({
  canEdit,
  comparison,
  comparisonHref,
  historyComplete,
  suite,
  suiteHref,
}: {
  canEdit: boolean;
  comparison: BenchmarkComparisonItem | undefined;
  comparisonHref: (comparison: BenchmarkComparisonItem) => string;
  historyComplete: boolean;
  suite: BenchmarkSuiteRow;
  suiteHref: (query?: Record<string, string>) => string;
}) {
  if (comparison) {
    const state = comparisonState(comparison);
    const status = comparisonStatus[state];
    return (
      <div className="flex flex-col items-start gap-1.5">
        <Status compact label={status.label} value={status.value} />
        <Link className={textLinkClass} href={comparisonHref(comparison)} prefetch={false}>
          {comparisonAction[state]}
        </Link>
        <span className="text-xs text-muted">
          {state === "paused" && comparison.awaitingScores
            ? "Schedule paused; scoring waits until it resumes"
            : stateNotes[state]}
        </span>
      </div>
    );
  }
  if (!historyComplete) {
    return (
      <div className="flex flex-col items-start gap-1.5">
        <Link className={textLinkClass} href={suiteHref()}>
          Open the suite
        </Link>
        <span className="text-xs text-muted">None among the factory’s newest 500 comparisons</span>
      </div>
    );
  }
  if (!canEdit) {
    return <span className="text-muted">No comparison yet</span>;
  }
  return suite.task_count === 0 ? (
    <div className="flex flex-col items-start gap-1.5">
      <Link className={textLinkClass} href={`${suiteHref({ edit: "suite" })}#edit-suite`}>
        Add tasks
      </Link>
      <span className="text-xs text-muted">A suite needs tasks before it can compare</span>
    </div>
  ) : (
    <div className="flex flex-col items-start gap-1.5">
      <Link className={textLinkClass} href={`${suiteHref({ compare: "1" })}#run-comparison`}>
        Run comparison
      </Link>
      <span className="text-xs text-muted">No comparison yet</span>
    </div>
  );
}

/**
 * The suites table. Manager columns come from the comparison list; people
 * who cannot read comparisons see the suite columns only.
 */
export function BenchmarkSuitesTable({
  canEdit,
  comparisons: history,
  factoryId,
  footer,
  suites,
  workspaceSlug,
}: {
  canEdit: boolean;
  comparisons: BenchmarkComparisonHistory | null;
  factoryId: string;
  footer?: ReactNode;
  suites: readonly BenchmarkSuiteRow[];
  workspaceSlug: string;
}) {
  // A failed history read hides the comparison columns rather than reporting
  // every suite as having no comparison.
  const comparisons = history?.failed ? null : history;
  const latest = new Map<string, BenchmarkComparisonItem>();
  for (const item of comparisons?.items ?? []) {
    if (!latest.has(item.suite.id)) latest.set(item.suite.id, item);
  }
  const factoryQuery = { factory: factoryId };
  const comparisonHref = (comparison: BenchmarkComparisonItem) =>
    workspaceBenchmarkComparisonPath(
      workspaceSlug,
      comparison.suite.id,
      comparison.experimentId,
      factoryQuery,
    );
  return (
    <div className="ui-sheet">
      <div className="relative overflow-x-auto">
        <table className={tableClass}>
          <caption className="sr-only">Benchmark suites</caption>
          <thead>
            <tr className={headRowClass}>
              <th className={headCellClass} scope="col">
                Suite
              </th>
              <th className={cn(headCellClass, "text-right")} scope="col">
                Tasks
              </th>
              {comparisons ? (
                <>
                  <th className={headCellClass} scope="col">
                    Latest comparison · trials
                  </th>
                  <th className={headCellClass} scope="col">
                    Next step
                  </th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {suites.map((suite) => {
              const comparison = latest.get(suite.suite_id);
              const suiteHref = (query?: Record<string, string>) =>
                workspaceBenchmarkSuitePath(workspaceSlug, suite.suite_id, {
                  ...factoryQuery,
                  ...query,
                });
              return (
                <tr className="border-b border-border last:border-b-0" key={suite.suite_id}>
                  <td className={cn(cellClass, "min-w-56")}>
                    <Link className={rowLinkClass} href={suiteHref()}>
                      {suite.name}
                    </Link>
                    <span className="mt-0.5 block text-xs text-muted">
                      {benchmarkPurposeLabel(suite.purpose)} · revision {suite.revision_number} ·
                      saved{" "}
                      <time dateTime={suite.created_at}>{formatUtcDate(suite.created_at)}</time>
                    </span>
                  </td>
                  <td className={cn(cellClass, "text-right tabular-nums")}>
                    {suite.task_count === 0 ? (
                      <span className="text-muted">No tasks</span>
                    ) : (
                      <span className="text-[15px] font-semibold">{suite.task_count}</span>
                    )}
                  </td>
                  {comparisons ? (
                    <>
                      <td className={cn(cellClass, "min-w-56")}>
                        {comparison ? (
                          <div className="flex flex-col gap-1.5">
                            <span className="text-xs text-muted">
                              Saved {formatUtcDate(comparison.createdAt)} · revision{" "}
                              {comparison.suite.revisionNumber} ·{" "}
                              {plural(comparison.repetitions, "repetition")}
                            </span>
                            <ComparisonTrials
                              comparison={comparison}
                              label={`Trials in the latest comparison on ${suite.name}`}
                            />
                          </div>
                        ) : (
                          <span className="text-muted">
                            {comparisons.complete ? "No comparison yet" : "Not in the newest 500"}
                          </span>
                        )}
                      </td>
                      <td className={cn(cellClass, "min-w-44")}>
                        <NextStep
                          canEdit={canEdit}
                          comparison={comparison}
                          comparisonHref={comparisonHref}
                          historyComplete={comparisons.complete}
                          suite={suite}
                          suiteHref={suiteHref}
                        />
                      </td>
                    </>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {comparisons || footer ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-border px-4 py-3 sm:px-5">
          {comparisons ? trialLegend : <span />}
          {footer}
        </div>
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------------- first run */

export function RecentRunsForCapture({
  browseHref,
  runs,
  workspaceId,
  workspaceSlug,
}: {
  browseHref: string;
  /** Null when the run read failed: the list is unavailable, not empty. */
  runs: readonly WorkspaceRunCatalogItem[] | null;
  workspaceId: string;
  workspaceSlug: string;
}) {
  return (
    <ContentSection
      actions={
        <Link className={cn(textLinkClass, "type-secondary")} href={browseHref}>
          Browse all runs
        </Link>
      }
      description="A task is a finished run plus the acceptance criteria you write for it. Adding the first one can also create your first suite."
      headingId="capture-first-tasks-heading"
      id="capture-first-tasks"
      number={1}
      title="Capture your first tasks"
    >
      <div className="ui-sheet">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
          <h3 className="text-sm font-semibold text-foreground">Recent successful runs</h3>
          <p className="text-xs text-muted">Any finished run can become a task</p>
        </div>
        {runs === null ? (
          <p className="type-secondary px-4 py-5 text-muted sm:px-5">
            Recent runs could not be loaded. Browse all runs to pick one, or reload the page to try
            again.
          </p>
        ) : runs.length ? (
          <div className="relative overflow-x-auto">
            <table className={tableClass}>
              <caption className="sr-only">Recent successful runs</caption>
              <thead>
                <tr className={headRowClass}>
                  <th className={headCellClass} scope="col">
                    Run
                  </th>
                  <th className={headCellClass} scope="col">
                    Stage
                  </th>
                  <th className={headCellClass} scope="col">
                    Outcome
                  </th>
                  <th className={headCellClass} scope="col">
                    Finished
                  </th>
                  <th className={headCellClass} scope="col">
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr className="border-b border-border last:border-b-0" key={run.id}>
                    <td className={cellClass}>
                      <Link
                        className={rowLinkClass}
                        href={workspaceRunDetailPath(workspaceSlug, run.id)}
                      >
                        {run.sessionTitle}
                      </Link>
                      <span className="mt-0.5 block text-xs text-muted">
                        Session #{run.sessionNumber}
                        {run.stageOrdinal ? ` · run ${run.stageOrdinal} of stage` : ""}
                      </span>
                    </td>
                    <td className={cellClass}>{run.stageName ?? "unavailable"}</td>
                    <td className={cellClass}>
                      <Status compact value={agentRunStatusValue(run.status)} />
                    </td>
                    <td className={cn(cellClass, "whitespace-nowrap tabular-nums")}>
                      {run.finishedAt ? formatUtcDateTime(run.finishedAt) : "unavailable"}
                    </td>
                    <td className={cn(cellClass, "text-right")}>
                      <CaptureBenchmarkRun refreshOnSave runId={run.id} workspaceId={workspaceId} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            density="compact"
            description="Runs that ended in an error or were canceled can also become tasks: browse all runs to find them."
            illustration="runs-idle"
            surface="embedded"
            title="No successful runs yet"
          />
        )}
        <div className="border-t border-border px-4 py-4 sm:px-5">
          <p className="type-secondary rounded-content bg-accent-soft px-3.5 py-2.5 text-accent">
            <strong className="font-semibold">Capture a mix.</strong> Include runs that were
            approved first time and runs that needed changes, from more than one stage. A suite of
            only easy runs cannot tell two configurations apart.
          </p>
        </div>
      </div>
    </ContentSection>
  );
}

const beforeYouStart = [
  {
    body: "One replayable task is the minimum. More tasks and more repetitions make the pass rate steadier. Some runs can’t be replayed because their original inputs were not kept; the preview in “Add to suite” tells you before you save.",
    title: "How many tasks",
  },
  {
    body: "Every trial is a real agent run billed to your connections. You see how many trials will run before you save a plan, and nothing runs until its trials are started.",
    title: "What it costs",
  },
  {
    body: "For each configuration: trial outcomes, cost per trial and duration. With scorers selected, also a pass rate and a recommendation you can turn into a routing draft.",
    title: "What you get",
  },
];

export function BeforeYouStart() {
  return (
    <ContentSection
      description="What a benchmark needs, what it costs and what it gives back."
      headingId="before-you-start-heading"
      id="before-you-start"
      title="Before you start"
    >
      <div className="ui-sheet grid divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {beforeYouStart.map(({ body, title }) => (
          <div className="space-y-1.5 px-4 py-4 sm:px-5" key={title}>
            <h3 className="text-sm font-semibold text-foreground">{title}</h3>
            <p className="type-secondary text-muted">{body}</p>
          </div>
        ))}
      </div>
    </ContentSection>
  );
}

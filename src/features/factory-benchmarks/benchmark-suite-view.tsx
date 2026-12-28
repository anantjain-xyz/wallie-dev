import Link from "next/link";
import type { ReactNode } from "react";

import { formatUtcDate } from "@/components/insights/format";
import { FactList } from "@/components/insights/lists";
import { RankedBars } from "@/components/insights/marks";
import { StatTile, StatTiles } from "@/components/insights/stat-tiles";
import type { VerdictProps } from "@/components/insights/verdict";
import { formatRelativeTimestamp } from "@/components/shared/time-format";
import { ButtonLink } from "@/components/ui/button";
import { Status, type StatusValue } from "@/components/ui/status";
import { cn } from "@/lib/utils";

import {
  cellClass,
  ComparisonTrials,
  comparisonName,
  headCellClass,
  headRowClass,
  rowLinkClass,
  tableClass,
  textLinkClass,
  trialLegend,
} from "./benchmark-catalog-view";
import {
  comparisonAction,
  comparisonState,
  comparisonStatus,
  pausedDetail,
  plural,
  trialProgressText,
  type BenchmarkComparisonHistory,
  type BenchmarkComparisonItem,
  type suiteTaskStats,
  type taskCoverage,
} from "./benchmark-insights";
import { BenchmarkTaskSource } from "./benchmark-task-source";
import { benchmarkEligibilityLabel } from "./curation-labels";
import type { BenchmarkTaskChoice, BenchmarkTaskRevision } from "./suites-data";
import { TaskCurationEditor } from "./task-curation-editor";

type Stats = ReturnType<typeof suiteTaskStats>;
type Coverage = ReturnType<typeof taskCoverage>;

const replayStatus: Record<string, StatusValue> = {
  eligible: "complete",
  ineligible: "needs_attention",
};

export function ReplayStatus({ eligibility }: { eligibility: string }) {
  return (
    <Status
      compact
      label={benchmarkEligibilityLabel(eligibility)}
      value={replayStatus[eligibility] ?? "not_started"}
    />
  );
}

/* ------------------------------------------------------------------ verdict */

/**
 * The suite verdict: what the newest comparison in view reached, or why there
 * is nothing to compare yet. Pass rates are not in the list read, so the
 * finished case sends the admin to the comparison page for them.
 */
export function suiteVerdict({
  comparisonHref,
  comparisons,
  editHref,
  resultsScope = "all",
  revisionNumber,
  runHref,
  stats,
}: {
  comparisonHref: (comparison: BenchmarkComparisonItem) => string;
  comparisons: BenchmarkComparisonHistory | null;
  editHref?: string;
  /** Which comparisons were read: this revision's, or the suite's across revisions. */
  resultsScope?: "all" | "revision";
  revisionNumber: number;
  runHref?: string;
  stats: Stats;
}): VerdictProps {
  const leftOut = stats.total - stats.replayable;
  const coverage =
    leftOut > 0
      ? `${stats.replayable} of revision ${revisionNumber}’s ${plural(stats.total, "task")} can be replayed; comparisons leave the other ${leftOut} out.`
      : `All ${plural(stats.total, "task")} in revision ${revisionNumber} can be replayed.`;
  const primary = (href: string, label: string) => (
    <ButtonLink className="ui-button ui-button-primary" href={href}>
      {label}
    </ButtonLink>
  );
  const latest = comparisons?.items[0];
  if (latest) {
    const state = comparisonState(latest);
    const action = primary(comparisonHref(latest), comparisonAction[state]);
    // With all revisions shown, the latest comparison can be on another revision
    // than the one whose coverage the detail describes; name it when it is.
    const saved = `${formatUtcDate(latest.createdAt)}${
      latest.suite.revisionNumber === revisionNumber
        ? ""
        : ` on revision ${latest.suite.revisionNumber}`
    }`;
    const { counts } = latest;
    switch (state) {
      case "complete":
        return {
          action,
          detail: `Its trial results are on the comparison page. ${coverage}`,
          headline: `Latest comparison, saved ${saved}, finished: ${counts.succeeded} of ${plural(counts.eligible, "trial")} succeeded.`,
        };
      case "running":
        return {
          action,
          detail: `Results come once its trials finish. ${coverage}`,
          headline: `The comparison saved ${saved} is running: ${trialProgressText(counts)}.`,
        };
      case "scoring":
        return {
          action,
          detail: `Results come once every score is in. ${coverage}`,
          headline: `The comparison saved ${saved} is being scored: ${trialProgressText(counts)}.`,
        };
      case "not_started":
        return {
          action,
          detail: "Nothing runs, and nothing is spent, until its trials start.",
          headline: `The comparison plan saved ${saved} has not started: ${plural(counts.eligible, "trial")} are waiting.`,
          tone: "warn",
        };
      case "paused":
        return {
          action,
          detail: pausedDetail(latest),
          headline: `The comparison saved ${saved} is paused at ${counts.terminal} of ${plural(counts.eligible, "trial")}.`,
          tone: "warn",
        };
      case "canceled":
        return {
          action: runHref ? primary(runHref, "Run comparison") : action,
          detail: coverage,
          headline: `The latest comparison, saved ${saved}, was canceled after ${counts.terminal - counts.canceled} of ${plural(counts.eligible, "trial")}.`,
        };
      case "nothing_to_run":
        return {
          action: editHref ? primary(editHref, "Edit suite") : action,
          detail: "Every task in its suite revision was left out, so no trial could run.",
          headline: `The latest comparison, saved ${saved}, had no replayable task to run.`,
          tone: "warn",
        };
    }
  }
  // A failed read is reported first, with the revision's readiness as detail,
  // so the verdict agrees with the caption and Results.
  if (comparisons?.failed) {
    const readiness =
      stats.total === 0
        ? `Revision ${revisionNumber} has no tasks.`
        : stats.replayable === 0
          ? `None of revision ${revisionNumber}’s ${plural(stats.total, "task")} can be replayed.`
          : coverage;
    return {
      detail: `${readiness} Reload the page to try reading comparisons again.`,
      headline: "This suite’s comparisons could not be loaded.",
      tone: "warn",
    };
  }
  if (stats.total === 0) {
    return {
      action: editHref ? primary(editHref, "Edit suite") : undefined,
      detail: "A comparison replays a suite’s tasks, so this revision cannot be compared.",
      headline: `Revision ${revisionNumber} has no tasks.`,
      tone: "warn",
    };
  }
  if (stats.replayable === 0) {
    return {
      action: editHref ? primary(editHref, "Edit suite") : undefined,
      detail:
        "Comparisons only run replayable tasks. Capture newer runs and add them in a new revision.",
      headline: `None of revision ${revisionNumber}’s ${plural(stats.total, "task")} can be replayed.`,
      tone: "warn",
    };
  }
  if (!comparisons) {
    return {
      detail: "Comparison results are visible to factory managers.",
      headline: coverage,
    };
  }
  return {
    action: runHref ? primary(runHref, "Run comparison") : undefined,
    detail: coverage,
    headline:
      resultsScope === "revision"
        ? comparisons.complete
          ? `No comparison has run on revision ${revisionNumber} yet.`
          : `No comparison is among revision ${revisionNumber}’s newest 500.`
        : comparisons.complete
          ? "No comparison has run on this suite yet."
          : "No comparison on this suite is among the newest 500 in this factory.",
  };
}

/* -------------------------------------------------------------------- tasks */

export function SuiteTaskSummary({
  coverage,
  now,
  revisionNumber,
  stats,
}: {
  coverage: Coverage;
  now: string;
  revisionNumber: number;
  stats: Stats;
}) {
  const leftOut = stats.total - stats.replayable;
  const uncovered = [
    ...coverage.uncoveredStages.map((stage) => `the ${stage} stage`),
    ...coverage.uncoveredTags.map((tag) => `“${tag}”`),
  ];
  return (
    <>
      <StatTiles className="border-b border-border" label={`Tasks in revision ${revisionNumber}`}>
        <StatTile label={`Tasks in revision ${revisionNumber}`} value={String(stats.total)} />
        <StatTile
          label="Replayable"
          meter={{
            label: "Replayable tasks",
            max: stats.total,
            tone: "good",
            value: stats.replayable,
          }}
          note={leftOut ? `${leftOut} left out of every comparison` : "Every task can be replayed"}
          unit={`of ${stats.total}`}
          value={String(stats.replayable)}
        />
        <StatTile
          label="Newest source run"
          note={
            stats.newestSource
              ? `${formatRelativeTimestamp(stats.newestSource, now)}${
                  stats.oldestSource && stats.oldestSource !== stats.newestSource
                    ? ` · oldest ${formatUtcDate(stats.oldestSource)}`
                    : ""
                }`
              : "No source run of these tasks could be read."
          }
          value={stats.newestSource ? formatUtcDate(stats.newestSource) : null}
        />
      </StatTiles>
      <div className="grid divide-y divide-border border-b border-border md:grid-cols-2 md:divide-x md:divide-y-0">
        <CoveragePanel
          description="Which pipeline stages the suite exercises"
          rows={coverage.byStage}
          title="Tasks by source stage"
        />
        <CoveragePanel
          description="A task can carry several tags"
          rows={coverage.byTag}
          title="Tasks by tag"
        />
      </div>
      {uncovered.length ? (
        <div className="border-b border-border px-4 py-4 sm:px-5">
          <p className="type-secondary rounded-content bg-warning-soft px-3.5 py-2.5 text-warning">
            <strong className="font-semibold">
              No replayable task covers {joinList(uncovered)}.
            </strong>{" "}
            Comparisons on this suite say nothing about that work until a newer run is captured and
            added to the suite.
          </p>
        </div>
      ) : null}
    </>
  );
}

function CoveragePanel({
  description,
  rows,
  title,
}: {
  description: string;
  rows: Coverage["byStage"];
  title: string;
}) {
  return (
    <div className="@container min-w-0 space-y-3 px-4 py-4 sm:px-5">
      <div>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        <p className="text-xs text-muted">{description}</p>
      </div>
      <RankedBars
        label={title}
        rows={rows.map((row) => ({
          key: row.key,
          label: row.label,
          note: `${row.replayable} replayable`,
          tone: row.unknown ? "muted" : undefined,
          value: row.total,
        }))}
        valueHeader="Tasks"
      />
    </div>
  );
}

function joinList(items: readonly string[]) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

export function SuiteTaskTable({
  closeHref,
  factoryId,
  latestTasks,
  members,
  selectedTaskId,
  selectionTags,
  taskHref,
  workspaceId,
  workspaceSlug,
}: {
  closeHref: string;
  factoryId: string;
  latestTasks: ReadonlyMap<string, BenchmarkTaskRevision>;
  members: readonly BenchmarkTaskChoice[];
  selectedTaskId?: string;
  selectionTags: readonly string[] | null;
  taskHref: (taskRevisionId: string) => string;
  workspaceId: string;
  workspaceSlug: string;
}) {
  return (
    <>
      {selectionTags?.length ? (
        <p className="type-secondary border-b border-border px-4 py-3 text-muted [overflow-wrap:anywhere] sm:px-5">
          Picked by tag: {selectionTags.join(", ")}
        </p>
      ) : null}
      <div className="relative overflow-x-auto">
        <table className={tableClass}>
          <caption className="sr-only">Tasks in this revision</caption>
          <thead>
            <tr className={headRowClass}>
              <th className={headCellClass} scope="col">
                Task
              </th>
              <th className={headCellClass} scope="col">
                Tags
              </th>
              <th className={headCellClass} scope="col">
                Source run
              </th>
              <th className={headCellClass} scope="col">
                Replay
              </th>
              <th className={cn(headCellClass, "text-right")} scope="col">
                Task revision
              </th>
            </tr>
          </thead>
          <tbody>
            {members.map((task) => {
              const latestTask = latestTasks.get(task.task_id);
              const newer = latestTask && latestTask.id !== task.id ? latestTask : undefined;
              const open = selectedTaskId === task.id;
              return (
                <TaskRows
                  closeHref={closeHref}
                  factoryId={factoryId}
                  key={task.id}
                  latestTask={latestTask}
                  newer={newer}
                  open={open}
                  task={task}
                  taskHref={taskHref(task.id)}
                  workspaceId={workspaceId}
                  workspaceSlug={workspaceSlug}
                />
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="border-t border-border px-4 py-3 text-xs text-muted sm:px-5">
        Select a task to read its acceptance criteria
        {latestTasks.size ? " or edit it" : ""}.
      </p>
    </>
  );
}

function TaskRows({
  closeHref,
  factoryId,
  latestTask,
  newer,
  open,
  task,
  taskHref,
  workspaceId,
  workspaceSlug,
}: {
  closeHref: string;
  factoryId: string;
  latestTask?: BenchmarkTaskRevision;
  newer?: BenchmarkTaskRevision;
  open: boolean;
  task: BenchmarkTaskChoice;
  taskHref: string;
  workspaceId: string;
  workspaceSlug: string;
}) {
  const detailId = `task-${task.id}`;
  return (
    <>
      <tr className={cn("border-b border-border", open && "bg-accent-soft/40")}>
        <td className={cn(cellClass, "min-w-56 max-w-80")}>
          <Link
            aria-controls={open ? detailId : undefined}
            aria-expanded={open}
            className={rowLinkClass}
            href={open ? closeHref : taskHref}
            scroll={false}
          >
            {task.name}
          </Link>
          <span className="mt-0.5 line-clamp-2 text-xs text-muted [overflow-wrap:anywhere]">
            {task.acceptance_criteria}
          </span>
        </td>
        <td className={cellClass}>
          {task.tags.length ? (
            <span className="flex flex-wrap gap-1">
              {task.tags.map((tag) => (
                <span
                  className="type-annotation rounded-full bg-control-muted px-1.5 py-px text-muted"
                  key={tag}
                >
                  {tag}
                </span>
              ))}
            </span>
          ) : (
            <span className="text-muted">No tag</span>
          )}
        </td>
        <td className={cn(cellClass, "min-w-48")}>
          <BenchmarkTaskSource source={task.source} workspaceSlug={workspaceSlug} />
        </td>
        <td className={cn(cellClass, "min-w-40")}>
          <ReplayStatus eligibility={task.replay_eligibility} />
          {task.eligibility_reason ? (
            <span className="mt-1 block whitespace-pre-wrap text-xs text-muted [overflow-wrap:anywhere]">
              {task.eligibility_reason}
            </span>
          ) : task.replay_eligibility !== "eligible" && task.replay_eligibility !== "ineligible" ? (
            <span className="mt-1 block text-xs text-muted">Left out until checked</span>
          ) : null}
        </td>
        <td className={cn(cellClass, "text-right tabular-nums")}>
          {task.revision_number}
          {newer ? (
            <span className="mt-1 block text-xs text-accent">
              Revision {newer.revision_number} saved
            </span>
          ) : null}
        </td>
      </tr>
      {open ? (
        <tr className="border-b border-border bg-accent-soft/40" id={detailId}>
          <td className={cn(cellClass, "pb-5")} colSpan={5}>
            <TaskDetail
              closeHref={closeHref}
              factoryId={factoryId}
              latestTask={latestTask}
              newer={newer}
              task={task}
              workspaceId={workspaceId}
            />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function TaskDetail({
  closeHref,
  factoryId,
  latestTask,
  newer,
  task,
  workspaceId,
}: {
  closeHref: string;
  factoryId: string;
  latestTask?: BenchmarkTaskRevision;
  newer?: BenchmarkTaskRevision;
  task: BenchmarkTaskChoice;
  workspaceId: string;
}) {
  return (
    <section aria-label={`Task details: ${task.name}`} className="max-w-3xl space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">Acceptance criteria</h3>
        <Link className={textLinkClass} href={closeHref} scroll={false}>
          Close task details
        </Link>
      </div>
      <p className="type-secondary whitespace-pre-wrap [overflow-wrap:anywhere]">
        {task.acceptance_criteria}
      </p>
      <FactList
        items={[
          { label: "Task revision", value: task.revision_number },
          { label: "Tags", value: task.tags.length ? task.tags.join(", ") : "None" },
          { label: "Replay", value: benchmarkEligibilityLabel(task.replay_eligibility) },
        ]}
        layout="inline"
      />
      {newer ? (
        <p className="type-secondary text-muted">
          Task revision {newer.revision_number} is available to select in a new suite revision.
        </p>
      ) : null}
      {latestTask ? (
        <TaskCurationEditor factoryId={factoryId} revision={latestTask} workspaceId={workspaceId} />
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ results */

export function SuiteResultsTable({
  comparisonHref,
  comparisons,
  empty,
  resultsScope = "all",
}: {
  comparisonHref: (comparison: BenchmarkComparisonItem) => string;
  comparisons: BenchmarkComparisonHistory;
  empty: ReactNode;
  /** Which comparisons were read, so a capped list names its own window. */
  resultsScope?: "all" | "revision";
}) {
  if (!comparisons.items.length) {
    return (
      <div className="ui-sheet flex flex-col items-center px-6 py-8 text-center [&_p]:max-w-[46ch] [&_p]:text-muted">
        {empty}
      </div>
    );
  }
  return (
    <div className="ui-sheet">
      <div className="relative overflow-x-auto">
        <table className={tableClass}>
          <caption className="sr-only">Comparisons on this suite</caption>
          <thead>
            <tr className={headRowClass}>
              <th className={headCellClass} scope="col">
                Comparison
              </th>
              <th className={headCellClass} scope="col">
                Status
              </th>
              <th className={headCellClass} scope="col">
                Trials
              </th>
              <th className={headCellClass} scope="col">
                Next step
              </th>
            </tr>
          </thead>
          <tbody>
            {comparisons.items.map((comparison) => {
              const state = comparisonState(comparison);
              const status = comparisonStatus[state];
              const href = comparisonHref(comparison);
              return (
                <tr
                  className="border-b border-border last:border-b-0"
                  key={comparison.experimentId}
                >
                  <td className={cn(cellClass, "min-w-56")}>
                    <Link className={rowLinkClass} href={href} prefetch={false}>
                      {comparisonName(comparison)}
                    </Link>
                    <span className="mt-0.5 block text-xs text-muted">
                      Suite revision {comparison.suite.revisionNumber} ·{" "}
                      {plural(comparison.repetitions, "repetition")}
                    </span>
                  </td>
                  <td className={cellClass}>
                    <Status compact label={status.label} value={status.value} />
                  </td>
                  <td className={cn(cellClass, "min-w-52")}>
                    <ComparisonTrials comparison={comparison} label={comparisonName(comparison)} />
                  </td>
                  <td className={cellClass}>
                    <Link className={textLinkClass} href={href} prefetch={false}>
                      {comparisonAction[state]}
                    </Link>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-border px-4 py-3 text-xs text-muted sm:px-5">
        <span>
          {comparisons.complete
            ? "Trial results are on each comparison’s page."
            : resultsScope === "revision"
              ? "Showing this revision’s newest 500 comparisons."
              : "Showing the comparisons among this factory’s newest 500."}
        </span>
        {trialLegend}
      </div>
    </div>
  );
}

import type { z } from "zod";

import type { StepperStep } from "@/components/insights/lists";
import type { Segment } from "@/components/insights/marks";
import type { StatusValue } from "@/components/ui/status";
import type { benchmarkComparisonListSchema } from "@/lib/factory-benchmarks/comparison-contracts";

/*
 * View logic for the benchmark catalog and suite pages. Everything here is
 * derived from data the pages already load: suite rows, suite members and the
 * manager-only comparison list, with whether each comparison still waits for
 * scores. Pass rate, cost and routing state are not in those reads, so nothing
 * here pretends to know them.
 */

export type BenchmarkComparisonItem = z.infer<
  typeof benchmarkComparisonListSchema
>["items"][number] & {
  /** True when every trial has ended but a score is still to come. */
  awaitingScores?: boolean;
};
type Counts = BenchmarkComparisonItem["counts"];

/** The comparison list, with whether it holds every comparison it was asked for. */
export type BenchmarkComparisonHistory = {
  items: BenchmarkComparisonItem[];
  /** False when the history was cut off at the page limit, so counts over it are partial. */
  complete: boolean;
  /**
   * True when a page of the history could not be read. `items` is then empty
   * and `complete` false, so nothing is derived from a partial read.
   */
  failed?: boolean;
};

/** The history to show when a manager's comparison read fails. */
export const failedComparisonHistory: BenchmarkComparisonHistory = {
  items: [],
  complete: false,
  failed: true,
};

export type ComparisonState =
  | "canceled"
  | "complete"
  | "not_started"
  | "nothing_to_run"
  | "paused"
  | "running"
  | "scoring";

/** Whether every trial has ended while the schedule can still bring in scores. */
export function canAwaitScores({
  counts,
  scheduleState,
}: Pick<BenchmarkComparisonItem, "counts" | "scheduleState">) {
  return (
    (scheduleState === "active" || scheduleState === "paused") &&
    counts.eligible > 0 &&
    counts.terminal === counts.eligible
  );
}

export function comparisonState({
  awaitingScores,
  counts,
  scheduleState,
}: BenchmarkComparisonItem): ComparisonState {
  if (scheduleState === "canceled") return "canceled";
  if (counts.eligible === 0) return "nothing_to_run";
  if (scheduleState === "unconfigured") return "not_started";
  const trialsEnded = counts.terminal === counts.eligible;
  if (trialsEnded && !awaitingScores) return "complete";
  if (scheduleState === "paused") return "paused";
  return trialsEnded ? "scoring" : "running";
}

export const comparisonStatus: Record<ComparisonState, { label: string; value: StatusValue }> = {
  canceled: { label: "Canceled", value: "canceled" },
  complete: { label: "Complete", value: "complete" },
  not_started: { label: "Not started", value: "not_started" },
  nothing_to_run: { label: "Nothing to run", value: "needs_attention" },
  paused: { label: "Paused", value: "needs_attention" },
  running: { label: "Running", value: "running" },
  scoring: { label: "Scoring", value: "running" },
};

/** The next step on a comparison, phrased as the link that leads to it. */
export const comparisonAction: Record<ComparisonState, string> = {
  canceled: "Open the comparison",
  complete: "Read the result",
  // The list carries no pins, so it cannot tell whether the comparison page
  // can start this plan; this label is true either way.
  not_started: "Open the comparison",
  nothing_to_run: "Open the comparison",
  paused: "Open the comparison",
  running: "Watch progress",
  scoring: "Watch progress",
};

/** What a paused schedule holds back. */
export function pausedDetail({ awaitingScores }: BenchmarkComparisonItem) {
  return awaitingScores
    ? "Every trial has finished. Scoring waits until the schedule resumes."
    : "Paused trials do not start until the schedule resumes.";
}

export function failedTrials(counts: Counts) {
  return counts.failed + counts.timedOut;
}

/** The trials that will run, split by how they ended; the bar's whole is `eligible`. */
export function trialSegments(counts: Counts): Segment[] {
  return [
    { color: "good", label: "Succeeded", value: counts.succeeded },
    { color: "bad", label: "Failed or timed out", value: failedTrials(counts) },
    {
      color: "warn",
      label: "Canceled or unavailable",
      value: counts.canceled + counts.unavailable,
    },
    { color: "muted", label: "Not finished", value: counts.pending + counts.running },
  ];
}

export function trialProgressText(counts: Counts) {
  const failed = failedTrials(counts);
  return `${counts.terminal} of ${plural(counts.eligible, "trial")} finished${
    failed ? ` · ${failed} failed or timed out` : ""
  }`;
}

export function countComparisonStates(items: readonly BenchmarkComparisonItem[]) {
  const states = items.map(comparisonState);
  const count = (state: ComparisonState) => states.filter((item) => item === state).length;
  return { complete: count("complete"), running: count("running") + count("scoring") };
}

/* ------------------------------------------------------------- suite tasks */

type MemberLike = {
  replay_eligibility: string;
  source: { createdAt: string; stage: string | null } | null;
  tags: readonly string[];
};

export function suiteTaskStats(members: readonly MemberLike[]) {
  let replayable = 0;
  let newest: string | null = null;
  let oldest: string | null = null;
  for (const member of members) {
    if (member.replay_eligibility === "eligible") replayable += 1;
    if (!member.source) continue;
    const at = member.source.createdAt;
    if (!newest || Date.parse(at) > Date.parse(newest)) newest = at;
    if (!oldest || Date.parse(at) < Date.parse(oldest)) oldest = at;
  }
  return {
    total: members.length,
    replayable,
    /** Both skip tasks whose source run could not be read. */
    newestSource: newest,
    oldestSource: oldest,
  };
}

export type CoverageRow = {
  key: string;
  label: string;
  total: number;
  replayable: number;
  /** A bucket for tasks without the attribute ("No tag"); never flagged as uncovered. */
  unknown?: boolean;
};

function sortCoverage(rows: Iterable<CoverageRow>) {
  return [...rows].sort(
    (a, b) =>
      Number(a.unknown ?? false) - Number(b.unknown ?? false) ||
      b.total - a.total ||
      a.label.localeCompare(b.label),
  );
}

function addTo(rows: Map<string, CoverageRow>, key: string, label: string, replayable: boolean) {
  const row = rows.get(key) ?? { key, label, total: 0, replayable: 0 };
  row.total += 1;
  if (replayable) row.replayable += 1;
  rows.set(key, row);
}

const sourceUnavailableKey = "source-unavailable";
const untaggedKey = "untagged";

export function taskCoverage(members: readonly MemberLike[]) {
  const stages = new Map<string, CoverageRow>();
  const tags = new Map<string, CoverageRow>();
  for (const member of members) {
    const replayable = member.replay_eligibility === "eligible";
    const stage = member.source?.stage;
    // The unknown buckets use keys without the `stage:`/`tag:` prefix, so a
    // stage or tag that happens to be named "unknown" or "none" stays its own row.
    if (stage) addTo(stages, `stage:${stage}`, stage, replayable);
    else addTo(stages, sourceUnavailableKey, "Source unavailable", replayable);
    if (member.tags.length) {
      for (const tag of new Set(member.tags)) addTo(tags, `tag:${tag}`, tag, replayable);
    } else {
      addTo(tags, untaggedKey, "No tag", replayable);
    }
  }
  const unknownStage = stages.get(sourceUnavailableKey);
  if (unknownStage) unknownStage.unknown = true;
  const untagged = tags.get(untaggedKey);
  if (untagged) untagged.unknown = true;
  const byStage = sortCoverage(stages.values());
  const byTag = sortCoverage(tags.values());
  const uncovered = (rows: CoverageRow[]) =>
    rows
      .filter(({ unknown, replayable }) => !unknown && replayable === 0)
      .map(({ label }) => label);
  return {
    byStage,
    byTag,
    uncoveredStages: uncovered(byStage),
    uncoveredTags: uncovered(byTag),
  };
}

/** Trials a two-configuration comparison will plan, split as the freeze RPC splits them. */
export function plannedTrials({
  repetitions,
  replayableTasks,
  tasks,
}: {
  repetitions: number;
  replayableTasks: number;
  tasks: number;
}) {
  if (!Number.isInteger(repetitions) || repetitions < 1 || repetitions > 100) return null;
  return {
    eligible: replayableTasks * 2 * repetitions,
    leftOut: (tasks - replayableTasks) * 2 * repetitions,
  };
}

/**
 * Why the comparison page could not start a plan the form just saved, or null
 * when nothing the form knows rules it out. The comparison page's schedule
 * handoff starts qualified plans only under a blocked replay policy with every
 * candidate on Cloudflare Workers and one sandbox connection (the form already
 * refuses split connections). The factory's live inference connection is pinned
 * by the server and not visible here, so null means "startable as far as the
 * form knows", not a guarantee.
 */
export function planStartBlocker({
  policyProfile,
  workerRuntimes,
}: {
  policyProfile: string | undefined;
  workerRuntimes: readonly string[];
}): string | null {
  if (policyProfile !== "blocked") {
    return "The comparison page starts trials only under a blocked replay policy, so these trials can’t be started from it.";
  }
  if (workerRuntimes.some((runtime) => runtime !== "workerd")) {
    return "The comparison page starts trials only when every configuration runs on Cloudflare Workers, so these trials can’t be started from it.";
  }
  return null;
}

/* ----------------------------------------------------------------- workflow */

const ADOPT_STEP: StepperStep = {
  caption: "Draft a routing change from a result",
  label: "Adopt routing",
  state: "upcoming",
};

/** Marks the first step that is not done as current, skipping steps whose state is unknown. */
function markCurrent(steps: StepperStep[], unknown: ReadonlySet<number> = new Set()) {
  const index = steps.findIndex(({ state }, at) => state !== "done" && !unknown.has(at));
  if (index >= 0) steps[index] = { ...steps[index]!, state: "current" };
  return steps;
}

/**
 * The catalog's five-step strip. `suiteCount` is null when the catalog page
 * cannot say how many suites exist (filtered or paged); `comparisons` is null
 * for people who cannot read comparisons.
 */
export function catalogWorkflowSteps({
  comparisons,
  hasSuites,
  hasTasks,
  suiteCount,
}: {
  comparisons: BenchmarkComparisonHistory | null;
  /** Null when no row was loaded and the existence check failed. */
  hasSuites: boolean | null;
  /** Null when the task read failed. */
  hasTasks: boolean | null;
  suiteCount: number | null;
}): StepperStep[] {
  const states = comparisons ? countComparisonStates(comparisons.items) : null;
  const finished = states?.complete ?? 0;
  const saved = comparisons?.items.length ?? 0;
  const steps: StepperStep[] = [
    {
      caption:
        hasTasks === null
          ? "Could not check for tasks"
          : hasTasks
            ? "Tasks saved from finished runs"
            : "Start here: no tasks yet",
      label: "Capture runs",
      state: hasTasks ? "done" : "upcoming",
    },
    {
      caption:
        hasSuites === null
          ? "Could not check for suites"
          : hasSuites
            ? suiteCount === null
              ? "Suites saved"
              : plural(suiteCount, "suite")
            : "Group tasks to replay together",
      label: "Curate suites",
      state: hasSuites ? "done" : "upcoming",
    },
    {
      caption: !comparisons
        ? "Visible to factory managers"
        : comparisons.failed
          ? "Comparisons could not be loaded"
          : saved === 0
            ? "Current configuration against one change"
            : comparisons.complete
              ? `${saved} saved${states?.running ? `, ${states.running} running` : ""}`
              : "Comparisons saved",
      label: "Run comparisons",
      state: finished > 0 ? "done" : "upcoming",
    },
    {
      caption: !comparisons
        ? "Visible to factory managers"
        : comparisons.failed
          ? "Results could not be loaded"
          : finished === 0
            ? "Trial results per configuration"
            : comparisons.complete
              ? `${finished} finished`
              : "Results ready",
      label: "Read results",
      state: "upcoming",
    },
    ADOPT_STEP,
  ];
  // A saved plan is not a run: until a comparison finishes there is nothing to
  // read, so "Run" stays current. Nothing records that a result was read or
  // adopted, so "Read results" is never marked done.
  return markCurrent(
    steps,
    new Set([...(hasTasks === null ? [0] : []), ...(hasSuites === null ? [1] : [])]),
  );
}

export function suiteWorkflowSteps({
  comparisons,
  resultsScope = "all",
  revisionLabel,
  stats,
}: {
  comparisons: BenchmarkComparisonHistory | null;
  /** Which comparisons were read: the selected revision's, or the factory's newest. */
  resultsScope?: "all" | "revision";
  revisionLabel: string;
  stats: ReturnType<typeof suiteTaskStats>;
}): StepperStep[] {
  const states = comparisons ? countComparisonStates(comparisons.items) : null;
  const saved = comparisons?.items.length ?? 0;
  const finished = states?.complete ?? 0;
  const loadedWindow =
    resultsScope === "revision" ? "this revision’s newest 500" : "the factory’s newest 500";
  const steps: StepperStep[] = [
    {
      caption: stats.total
        ? `${plural(stats.total, "task")}, ${stats.replayable} replayable`
        : "No tasks in this revision",
      label: "Capture runs",
      state: stats.total ? "done" : "upcoming",
    },
    {
      caption: revisionLabel,
      label: "Curate suite",
      state: stats.total ? "done" : "upcoming",
    },
    {
      caption: !comparisons
        ? "Visible to factory managers"
        : comparisons.failed
          ? "Comparisons could not be loaded"
          : saved === 0
            ? comparisons.complete
              ? "No comparison yet"
              : `None among ${loadedWindow}`
            : comparisons.complete
              ? `${saved} saved${states?.running ? `, ${states.running} running` : ""}`
              : "Comparisons saved",
      label: "Run comparison",
      state: finished > 0 ? "done" : "upcoming",
    },
    {
      caption: !comparisons
        ? "Visible to factory managers"
        : comparisons.failed
          ? "Results could not be loaded"
          : finished === 0
            ? comparisons.complete
              ? "No finished comparison yet"
              : `None finished among ${loadedWindow}`
            : comparisons.complete
              ? `${finished} finished`
              : "Results ready",
      label: "Read result",
      state: "upcoming",
    },
    ADOPT_STEP,
  ];
  return markCurrent(steps);
}

export function plural(count: number, noun: string) {
  return `${count.toLocaleString("en-US")} ${count === 1 ? noun : `${noun}s`}`;
}

import { describe, expect, it } from "vitest";

import {
  type BenchmarkComparisonItem,
  catalogWorkflowSteps,
  planStartBlocker,
  failedComparisonHistory,
  comparisonState,
  countComparisonStates,
  plannedTrials,
  suiteTaskStats,
  suiteWorkflowSteps,
  taskCoverage,
  trialProgressText,
  trialSegments,
} from "./benchmark-insights";

const id = (part: number) => `62000000-0000-4000-8000-${String(part).padStart(12, "0")}`;

function comparison(
  part: number,
  {
    suiteId = id(100),
    scheduleState = "active",
    counts = {},
    awaitingScores,
  }: {
    suiteId?: string;
    scheduleState?: BenchmarkComparisonItem["scheduleState"];
    counts?: Partial<BenchmarkComparisonItem["counts"]>;
    awaitingScores?: boolean;
  } = {},
): BenchmarkComparisonItem {
  return {
    experimentId: id(part),
    createdAt: "2026-10-01T12:00:00Z",
    suite: { id: suiteId, revisionId: id(200), revisionNumber: 1, name: "Suite" },
    repetitions: 1,
    scheduleState,
    awaitingScores,
    counts: {
      planned: 4,
      eligible: 4,
      excluded: 0,
      admitted: 4,
      started: 0,
      pending: 4,
      running: 0,
      succeeded: 0,
      failed: 0,
      timedOut: 0,
      canceled: 0,
      unavailable: 0,
      terminal: 0,
      ...counts,
    },
  };
}

function member(
  replay_eligibility: string,
  source: { createdAt: string; stage: string | null } | null,
  tags: string[] = [],
) {
  return { replay_eligibility, source, tags };
}

describe("comparisonState", () => {
  it("reads the schedule before the trial counts", () => {
    expect(comparisonState(comparison(1, { scheduleState: "canceled" }))).toBe("canceled");
    expect(comparisonState(comparison(1, { counts: { eligible: 0 } }))).toBe("nothing_to_run");
    expect(comparisonState(comparison(1, { scheduleState: "unconfigured" }))).toBe("not_started");
    expect(comparisonState(comparison(1, { counts: { terminal: 4 } }))).toBe("complete");
    expect(comparisonState(comparison(1, { scheduleState: "paused" }))).toBe("paused");
    expect(comparisonState(comparison(1))).toBe("running");
  });

  it("waits for scores before calling a comparison complete", () => {
    const waiting = { awaitingScores: true, counts: { terminal: 4 } };
    expect(comparisonState(comparison(1, waiting))).toBe("scoring");
    expect(comparisonState(comparison(1, { ...waiting, scheduleState: "paused" }))).toBe("paused");
    expect(comparisonState(comparison(1, { ...waiting, scheduleState: "canceled" }))).toBe(
      "canceled",
    );
    expect(countComparisonStates([comparison(1, waiting)])).toEqual({ complete: 0, running: 1 });
  });

  it("counts finished and running comparisons", () => {
    const items = [
      comparison(1, { counts: { terminal: 4 } }),
      comparison(2, { scheduleState: "unconfigured" }),
      comparison(3, { suiteId: id(101) }),
    ];
    expect(countComparisonStates(items)).toEqual({
      complete: 1,
      running: 1,
    });
  });
});

describe("trial progress", () => {
  it("splits eligible trials by outcome and reports failures together", () => {
    const counts = comparison(1, {
      counts: {
        pending: 1,
        running: 1,
        succeeded: 3,
        failed: 1,
        timedOut: 1,
        canceled: 1,
        unavailable: 1,
        eligible: 9,
        terminal: 7,
      },
    }).counts;
    expect(trialSegments(counts).map(({ value }) => value)).toEqual([3, 2, 2, 2]);
    expect(trialProgressText(counts)).toBe("7 of 9 trials finished · 2 failed or timed out");
    expect(trialProgressText({ ...counts, failed: 0, timedOut: 0 })).toBe("7 of 9 trials finished");
  });
});

describe("suite tasks", () => {
  const members = [
    member("eligible", { createdAt: "2026-11-03T00:00:00Z", stage: "build" }, ["a", "b"]),
    member("eligible", { createdAt: "2026-11-20T00:00:00Z", stage: "plan" }, ["a"]),
    member("ineligible", { createdAt: "2026-11-10T00:00:00Z", stage: "build" }, ["c"]),
    member("unknown", null),
  ];

  it("counts replayable tasks and source dates without inventing missing sources", () => {
    expect(suiteTaskStats(members)).toEqual({
      total: 4,
      replayable: 2,
      newestSource: "2026-11-20T00:00:00Z",
      oldestSource: "2026-11-03T00:00:00Z",
    });
    expect(suiteTaskStats([])).toMatchObject({ total: 0, newestSource: null });
  });

  it("groups coverage and flags only known groups without a replayable task", () => {
    const coverage = taskCoverage(members);
    expect(
      coverage.byStage.map(({ label, total, replayable }) => [label, total, replayable]),
    ).toEqual([
      ["build", 2, 1],
      ["plan", 1, 1],
      ["Source unavailable", 1, 0],
    ]);
    expect(coverage.byTag.map(({ label }) => label)).toEqual(["a", "b", "c", "No tag"]);
    expect(coverage.uncoveredStages).toEqual([]);
    expect(coverage.uncoveredTags).toEqual(["c"]);
  });

  it("keeps tags and stages named like the unknown buckets apart from them", () => {
    const coverage = taskCoverage([
      member("ineligible", { createdAt: "2026-11-03T00:00:00Z", stage: "unknown" }, ["none"]),
      member("eligible", null),
    ]);
    expect(coverage.byTag.map(({ label, unknown }) => [label, unknown ?? false])).toEqual([
      ["none", false],
      ["No tag", true],
    ]);
    expect(coverage.uncoveredTags).toEqual(["none"]);
    expect(coverage.uncoveredStages).toEqual(["unknown"]);
  });

  it("plans trials as replayable tasks × configurations × repetitions", () => {
    expect(plannedTrials({ repetitions: 3, replayableTasks: 1, tasks: 2 })).toEqual({
      eligible: 6,
      leftOut: 6,
    });
    expect(plannedTrials({ repetitions: 0, replayableTasks: 1, tasks: 2 })).toBeNull();
    expect(plannedTrials({ repetitions: 1.5, replayableTasks: 1, tasks: 2 })).toBeNull();
  });
});

describe("workflow steps", () => {
  it("starts a new factory at capture and never marks routing adopted", () => {
    const steps = catalogWorkflowSteps({
      comparisons: { items: [], complete: true },
      hasSuites: false,
      hasTasks: false,
      suiteCount: 0,
    });
    expect(steps.map(({ state }) => state)).toEqual([
      "current",
      "upcoming",
      "upcoming",
      "upcoming",
      "upcoming",
    ]);
  });

  it("moves to reading results once a comparison finishes", () => {
    const steps = catalogWorkflowSteps({
      comparisons: { items: [comparison(1, { counts: { terminal: 4 } })], complete: true },
      hasSuites: true,
      hasTasks: true,
      suiteCount: 2,
    });
    expect(steps.map(({ state }) => state)).toEqual([
      "done",
      "done",
      "done",
      "current",
      "upcoming",
    ]);
    expect(steps[1]?.caption).toBe("2 suites");
    expect(steps[3]?.caption).toBe("1 finished");
  });

  it("does not count a partial history", () => {
    const steps = suiteWorkflowSteps({
      comparisons: { items: [comparison(1, { counts: { terminal: 4 } })], complete: false },
      revisionLabel: "Revision 2",
      stats: suiteTaskStats([
        member("eligible", { createdAt: "2026-11-03T00:00:00Z", stage: "build" }),
      ]),
    });
    expect(steps[2]?.caption).toBe("Comparisons saved");
    expect(steps[3]?.caption).toBe("Results ready");
  });

  it("hides comparison progress from people who cannot read it", () => {
    const steps = suiteWorkflowSteps({
      comparisons: null,
      revisionLabel: "Revision 1",
      stats: suiteTaskStats([]),
    });
    expect(steps[2]?.caption).toBe("Visible to factory managers");
    expect(steps[0]?.state).toBe("current");
  });

  it("keeps Run current while a saved plan has not finished", () => {
    const steps = catalogWorkflowSteps({
      comparisons: { items: [comparison(1, { scheduleState: "unconfigured" })], complete: true },
      hasSuites: true,
      hasTasks: true,
      suiteCount: 1,
    });
    expect(steps.map(({ state }) => state)).toEqual([
      "done",
      "done",
      "current",
      "upcoming",
      "upcoming",
    ]);
    expect(steps[2]?.caption).toBe("1 saved");
  });

  it("prints the running count only over a complete history", () => {
    const stats = suiteTaskStats([
      member("eligible", { createdAt: "2026-11-03T00:00:00Z", stage: "build" }),
    ]);
    const items = [comparison(1)];
    expect(
      suiteWorkflowSteps({ comparisons: { items, complete: true }, revisionLabel: "R", stats })[2]
        ?.caption,
    ).toBe("1 saved, 1 running");
    const partial = suiteWorkflowSteps({
      comparisons: { items, complete: false },
      revisionLabel: "R",
      stats,
    });
    expect(partial[2]?.caption).toBe("Comparisons saved");
    expect(partial[3]?.caption).toBe("None finished among the factory’s newest 500");
  });

  it("says a failed history read failed instead of reporting none", () => {
    const steps = catalogWorkflowSteps({
      comparisons: failedComparisonHistory,
      hasSuites: true,
      hasTasks: true,
      suiteCount: 1,
    });
    expect(steps[2]?.caption).toBe("Comparisons could not be loaded");
    expect(steps[3]?.caption).toBe("Results could not be loaded");
  });

  it("leaves an unread task count unknown rather than empty or current", () => {
    const steps = catalogWorkflowSteps({
      comparisons: { items: [], complete: true },
      hasSuites: true,
      hasTasks: null,
      suiteCount: 1,
    });
    expect(steps[0]).toMatchObject({ caption: "Could not check for tasks", state: "upcoming" });
    expect(steps[2]?.state).toBe("current");
  });

  it("does not call a suite comparison-free when the history was cut off", () => {
    const stats = suiteTaskStats([]);
    expect(
      suiteWorkflowSteps({
        comparisons: { items: [], complete: false },
        revisionLabel: "R",
        stats,
      })[2]?.caption,
    ).toBe("None among the factory’s newest 500");
    expect(
      suiteWorkflowSteps({
        comparisons: { items: [], complete: true },
        revisionLabel: "R",
        stats,
      })[2]?.caption,
    ).toBe("No comparison yet");
  });

  it("names the history window the selected results scope read", () => {
    const steps = suiteWorkflowSteps({
      comparisons: { items: [], complete: false },
      resultsScope: "revision",
      revisionLabel: "R",
      stats: suiteTaskStats([]),
    });
    expect(steps[2]?.caption).toBe("None among this revision’s newest 500");
    expect(steps[3]?.caption).toBe("None finished among this revision’s newest 500");
  });
});

describe("planStartBlocker", () => {
  it("allows only a blocked policy with every configuration on Cloudflare Workers", () => {
    expect(
      planStartBlocker({ policyProfile: "blocked", workerRuntimes: ["workerd", "workerd"] }),
    ).toBeNull();
    expect(
      planStartBlocker({ policyProfile: "blocked", workerRuntimes: ["workerd", "node"] }),
    ).toMatch(/Cloudflare Workers/);
    expect(
      planStartBlocker({ policyProfile: "isolated_test", workerRuntimes: ["workerd", "workerd"] }),
    ).toMatch(/blocked replay policy/);
    expect(planStartBlocker({ policyProfile: undefined, workerRuntimes: [] })).not.toBeNull();
  });
});

describe("catalog tracker with an unknown suite check", () => {
  it("neither marks Curate suites done nor makes it current", () => {
    const steps = catalogWorkflowSteps({
      comparisons: { items: [], complete: true },
      hasSuites: null,
      hasTasks: true,
      suiteCount: null,
    });
    expect(steps[1]).toMatchObject({ caption: "Could not check for suites", state: "upcoming" });
    expect(steps[2]?.state).toBe("current");
  });
});

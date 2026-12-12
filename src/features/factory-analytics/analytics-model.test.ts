import { describe, expect, it } from "vitest";

import {
  analyticsNextSteps,
  analyticsVerdict,
  compareCost,
  compareFlow,
  costTile,
  coverageLanes,
  deliveryTile,
  deploymentGapWarning,
  dominantPhase,
  flowDataQuality,
  flowTotal,
  formatCostRatio,
  mergedTile,
  phaseSeconds,
  recordingStartDay,
  revertBreakdown,
  revertTile,
  throughputRows,
} from "./analytics-model";
import { recoverAnalyticsFilters, type AnalyticsWindow } from "./analytics-query";
import {
  blankPeriod,
  costSummary,
  deploymentTracking,
  flowSummary,
  readyPeriod,
  revertSummary,
  throughputSummary,
} from "./analytics-test-fixtures";

const { query } = recoverAnalyticsFilters({
  from: "2026-11-01",
  to: "2026-11-08",
  compare: "previous",
});
const previous = query.comparison!;
const links = { reviews: "/inbox?kind=review", retry: "/analytics" };

function withThroughput(
  window: AnalyticsWindow,
  overrides: Parameters<typeof throughputSummary>[1],
) {
  return {
    ...readyPeriod(window),
    throughput: { status: "ready" as const, data: throughputSummary(window, overrides) },
  };
}

describe("merged PRs", () => {
  it("reports an observed zero only when PR recording covers the whole period", () => {
    const covered = mergedTile(
      { primary: withThroughput(query, { observedMergeCount: 0, buckets: [] }), comparison: null },
      query,
    );
    expect(covered.value).toBe("0");

    const partial = mergedTile(
      {
        primary: withThroughput(query, {
          observedMergeCount: 0,
          buckets: [],
          coverage: { captureStartedAt: null, unresolvedMergeCount: 0, partial: true },
        }),
        comparison: null,
      },
      query,
    );
    expect(partial.value).toBeNull();
    expect(partial.note).toMatch(/PR recording doesn’t cover the full date range/);
  });

  it("names the period and the direction of a change", () => {
    const tile = mergedTile(
      {
        primary: withThroughput(query, { observedMergeCount: 12 }),
        comparison: withThroughput(previous, { observedMergeCount: 9 }),
      },
      query,
    );
    expect(tile.delta).toMatchObject({
      direction: "up",
      sentiment: "good",
      text: "3",
      versus: "vs previous 7 days (9)",
    });
  });

  it("says why it doesn’t compare instead of dropping the change silently", () => {
    const tile = mergedTile(
      {
        primary: withThroughput(query, { observedMergeCount: 12 }),
        comparison: withThroughput(previous, {
          coverage: { captureStartedAt: null, unresolvedMergeCount: 0, partial: true },
        }),
      },
      query,
    );
    expect(tile.delta).toBeUndefined();
    expect(tile.note).toBe("Not compared: PR recording does not cover all of the previous period.");
  });
});

describe("timing", () => {
  it("compares delivery times only when every session in both periods has merged", () => {
    const periods = { primary: readyPeriod(query), comparison: readyPeriod(previous) };
    expect(compareFlow(periods, "merge")).toEqual({
      comparable: false,
      reason: "some sessions in this period have not merged yet",
    });
    const done = (window: AnalyticsWindow) => ({
      ...readyPeriod(window),
      flow: {
        status: "ready" as const,
        data: flowSummary(window, {
          merge: { ...flowSummary(window).merge, measured: 37, censored: 0, unknown: 0 },
        }),
      },
    });
    const tile = deliveryTile({ primary: done(query), comparison: done(previous) }, query, "merge");
    expect(tile.delta).toMatchObject({ direction: "flat", versus: "vs previous 7 days" });
  });

  it("counts delivered sessions as the ones with a recorded time", () => {
    const flow = flowSummary(query);
    const tile = deliveryTile(
      {
        primary: { ...readyPeriod(query), flow: { status: "ready", data: flow } },
        comparison: null,
      },
      query,
      "merge",
    );
    expect(tile.note).toContain(
      `${flow.merge.measured} of ${flow.merge.total} sessions merged with a recorded time`,
    );
  });

  it("keeps a missing median unavailable and says what it needs", () => {
    const flow = flowSummary(query, {
      merge: { total: 3, measured: 0, censored: 3, unknown: 0, distribution: null },
    });
    const tile = deliveryTile(
      {
        primary: { ...readyPeriod(query), flow: { status: "ready", data: flow } },
        comparison: null,
      },
      query,
      "merge",
    );
    expect(tile.value).toBeNull();
    expect(tile.note).toBe("Needs one merged session.");
  });

  it("marks a stale snapshot instead of presenting it as current", () => {
    const flow = flowSummary(query);
    const stale = { ...flow, freshness: { ...flow.freshness, status: "building" as const } };
    const tile = deliveryTile(
      {
        primary: { ...readyPeriod(query), flow: { status: "ready", data: stale } },
        comparison: null,
      },
      query,
      "merge",
    );
    expect(tile.badge).toBe("Stale");
  });

  it("separates a phase with no recorded time from a proven zero", () => {
    const flow = flowSummary(query);
    const empty = { ...flow.flow, blocked: { seconds: 0, segments: 0, sessions: 0 } };
    expect(phaseSeconds({ ...flow, flow: empty }, "blocked")).toBe(0);
    const uncovered = {
      ...flow,
      flow: empty,
      coverage: { ...flow.coverage, lifecycleWindowCovered: false },
    };
    expect(phaseSeconds(uncovered, "blocked")).toBeNull();
  });
});

describe("cost", () => {
  it("doesn’t compare a cost while attempts have no cost yet", () => {
    const periods = { primary: readyPeriod(query), comparison: readyPeriod(previous) };
    const comparison = compareCost(periods, "delivery");
    expect(comparison).toEqual({
      comparable: false,
      reason: "3 attempts in this period have no cost yet",
    });
    expect(costTile(periods, query).note).toMatch(/Not compared: 3 attempts in this period/);
  });

  it("explains a missing cost per merged PR rather than showing zero", () => {
    const tile = costTile(
      {
        primary: {
          ...readyPeriod(query),
          cost: {
            status: "ready",
            data: costSummary(query, {
              delivery: { knownCostPerObservedMergeUsd: null, ratioState: "no_observed_merges" },
            }),
          },
        },
        comparison: null,
      },
      query,
    );
    expect(tile.value).toBeNull();
    expect(tile.note).toMatch(/^No PRs merged yet\./);
  });
});

describe("reverts", () => {
  it("splits merged PRs so the parts add up, and withholds a rate while windows are open", () => {
    const counts = revertBreakdown(revertSummary(query));
    expect(counts.reverted + counts.held + counts.unsettled).toBe(counts.merged);
    expect(counts.rate).toBeNull();
    const settled = revertBreakdown(
      revertSummary(query, {
        observedMergeCount: 10,
        coveredMatureCount: 10,
        revertedCoveredCount: 1,
        verifiedRevertedCount: 1,
        immatureCount: 0,
        revertRate: 0.1,
      }),
    );
    expect(settled.rate).toBe(0.1);
  });
});

describe("verdict", () => {
  it("shows one retry when outcome reads fail rather than treating them as empty", () => {
    const verdict = analyticsVerdict(
      { primary: blankPeriod(query), comparison: null },
      query,
      links,
    );
    expect(verdict.headline).toBe("Outcome reports couldn’t load.");
    expect(verdict.action).toEqual({ label: "Try again", href: "/analytics" });
  });

  it("never reads as good on stale data", () => {
    const flow = flowSummary(query);
    const primary = {
      ...withThroughput(query, { observedMergeCount: 12 }),
      flow: {
        status: "ready" as const,
        data: { ...flow, freshness: { ...flow.freshness, status: "paused" as const } },
      },
    };
    const verdict = analyticsVerdict(
      { primary, comparison: withThroughput(previous, { observedMergeCount: 4 }) },
      query,
      links,
    );
    expect(verdict.tone).toBe("neutral");
    expect(verdict.headline).toMatch(/^12 PRs merged, 8 more than the previous 7 days/);
    expect(verdict.detail).toMatch(/not current \(paused\)/);
  });

  it("offers the review queue only when the viewer has reviews waiting", () => {
    const verdict = analyticsVerdict(
      {
        primary: readyPeriod(query),
        comparison: null,
        reviewQueue: { review: 2, clarification: 0 },
      },
      query,
      links,
    );
    expect(verdict.action).toEqual({ label: "Open the review queue", href: links.reviews });
    expect(verdict.detail).toMatch(/4 sessions started in this period are waiting on review now\./);
  });

  it("names other approvers and offers no button when the viewer can’t review", () => {
    const verdict = analyticsVerdict(
      {
        primary: readyPeriod(query),
        comparison: null,
        reviewQueue: { review: 0, clarification: 1 },
      },
      query,
      links,
    );
    expect(verdict.action).toBeUndefined();
    expect(verdict.detail).toMatch(
      /4 sessions started in this period are waiting on other approvers\./,
    );
  });

  it("offers no review button when the viewer’s Inbox couldn’t load", () => {
    const verdict = analyticsVerdict(
      { primary: readyPeriod(query), comparison: null, reviewQueue: null },
      query,
      links,
    );
    expect(verdict.action).toBeUndefined();
  });
});

describe("unaccounted gaps", () => {
  it("leaves unaccounted time out of the phase total and the dominant phase", () => {
    const flow = flowSummary(query);
    const gaps = {
      ...flow,
      flow: { ...flow.flow, unknown: { seconds: 1_000 * 3_600, segments: 9, sessions: 5 } },
    };
    expect(dominantPhase(gaps)).toBe("review");
    expect(flowTotal(gaps, "seconds")).toBe(flowTotal(flow, "seconds"));
  });

  it("reports unaccounted hours and pre-recording sessions as data quality", () => {
    const flow = flowSummary(query);
    const data = {
      ...flow,
      coverage: { ...flow.coverage, unplacedSessions: 2 },
      flow: { ...flow.flow, unknown: { seconds: 3 * 3_600, segments: 4, sessions: 3 } },
    };
    const notes = flowDataQuality({ ...readyPeriod(query), flow: { status: "ready", data } });
    expect(notes).toEqual([
      {
        key: "unaccounted",
        label: "Unaccounted gaps",
        value: expect.stringMatching(/ across 3 sessions, left out of phase shares$/),
      },
      {
        key: "unplaced",
        label: "Before recording",
        value: expect.stringMatching(/^2 sessions were created before recording started \(.+\)$/),
      },
    ]);
    const clean = {
      ...flow,
      flow: { ...flow.flow, unknown: { seconds: 0, segments: 0, sessions: 0 } },
    };
    expect(
      flowDataQuality({ ...readyPeriod(query), flow: { status: "ready", data: clean } }),
    ).toEqual([]);
  });
});

describe("breakdown rows", () => {
  it("ranks recorded values by merges and keeps attribution buckets last", () => {
    const rows = throughputRows(
      { primary: readyPeriod(query), comparison: null },
      (key, label) => label,
    );
    expect(rows.map(({ key }) => key)).toEqual(["model-a", "model-b", "mixed", "unknown"]);
    expect(rows.every(({ previous }) => previous === null)).toBe(true);
    expect(rows.find(({ key }) => key === "unknown")?.runsPerMerge).toBe(0);
  });
});

describe("next steps", () => {
  it("ranks a routing alert first and keeps at most four steps", () => {
    const steps = analyticsNextSteps({
      periods: {
        primary: readyPeriod(query),
        comparison: null,
        reviewQueue: { review: 1, clarification: 0 },
      },
      links: { reviews: "/r", clarifications: "/c", reverts: "/v" },
      scorer: { scorerName: "Checks", failed: 2, decided: 9, failedRunsHref: "/s" },
      routingAlertHref: "/alert",
    });
    expect(steps.map(({ key }) => key)).toEqual([
      "routing-alert",
      "reverts",
      "reviews",
      "clarifications",
    ]);
  });

  it("drops the review step when only other approvers can clear it", () => {
    const steps = analyticsNextSteps({
      periods: {
        primary: readyPeriod(query),
        comparison: null,
        reviewQueue: { review: 0, clarification: 0 },
      },
      links: { reviews: "/r", clarifications: "/c", reverts: "/v" },
      scorer: null,
    });
    expect(steps.map(({ key }) => key)).not.toContain("reviews");
  });
});

it("offers the first whole recorded day inside the period", () => {
  expect(recordingStartDay(query, "2026-11-03T09:00:00Z")).toBe("2026-11-04");
  expect(recordingStartDay(query, "2026-10-01T00:00:00Z")).toBeNull();
  expect(recordingStartDay(query, null)).toBeNull();
});

describe("review fixes", () => {
  it("marks a partial cost per merged PR as a lower bound and leaves others as they are", () => {
    expect(formatCostRatio(8.33, "partial")).toBe("$8.33+");
    expect(formatCostRatio(8.33, "measured")).toBe("$8.33");
    expect(formatCostRatio(8.33, "estimated")).toBe("$8.33");
    expect(costTile({ primary: readyPeriod(query), comparison: null }, query).value).toMatch(/\+$/);
  });

  it("shows a revert rate on the tile only when the breakdown would show it", () => {
    const subset = revertSummary(query, {
      observedMergeCount: 4,
      coveredMatureCount: 3,
      revertedCoveredCount: 1,
      verifiedRevertedCount: 1,
      immatureCount: 0,
      partialCount: 1,
      revertRate: 1 / 3,
    });
    const tile = revertTile({
      primary: { ...readyPeriod(query), revert: { status: "ready", data: subset } },
      comparison: null,
    });
    expect(revertBreakdown(subset).rate).toBeNull();
    expect(tile.note ?? "").not.toMatch(/%/);
  });

  it("keeps an unchanged merge count neutral", () => {
    const verdict = analyticsVerdict(
      {
        primary: withThroughput(query, { observedMergeCount: 9 }),
        comparison: withThroughput(previous, { observedMergeCount: 9 }),
      },
      query,
      links,
    );
    expect(verdict.headline).toMatch(/^9 PRs merged, the same as the previous 7 days/);
    expect(verdict.tone).toBe("neutral");
  });

  it("compares a fully recorded zero with the previous period", () => {
    const verdict = analyticsVerdict(
      {
        primary: withThroughput(query, { observedMergeCount: 0, buckets: [] }),
        comparison: withThroughput(previous, { observedMergeCount: 12 }),
      },
      query,
      links,
    );
    expect(verdict.headline).toBe(
      "No PRs merged in this period, 12 fewer than the previous 7 days.",
    );
    expect(verdict.tone).toBe("warn");
  });
});

describe("deployment tracking", () => {
  const tracked = (overrides: Parameters<typeof deploymentTracking>[0]) => ({
    ...readyPeriod(query),
    deploymentTracking: { status: "ready" as const, data: deploymentTracking(overrides) },
  });

  it("says no source is connected instead of unavailable, with the setup step", () => {
    const tile = deliveryTile(
      { primary: tracked({ connected: false, coverageFrom: null, sources: [] }), comparison: null },
      query,
      "deployment",
    );
    expect(tile.value).toBeNull();
    expect(tile.unavailableLabel).toBe("Not connected");
    expect(tile.note).toContain("No deployment source connected.");
    expect(tile.note).toContain("Deployments: read");
    expect(tile.note).toContain("deployment_status");
  });

  it("reads deploy coverage from the factory's own source, not the schema install", () => {
    const tile = deliveryTile(
      { primary: tracked({ coverageFrom: "2026-11-04T00:00:00Z" }), comparison: null },
      query,
      "deployment",
    );
    expect(tile.value).not.toBeNull();
    expect(tile.badge).toBe("Partial");
    expect(
      coverageLanes(tracked({ coverageFrom: "2026-11-04T00:00:00Z" }))?.find(
        (lane) => lane.key === "deployments",
      ),
    ).toEqual({
      key: "deployments",
      label: "Deployments",
      from: "2026-11-04T00:00:00Z",
      notConnected: false,
    });
  });

  it("marks the deployments lane not connected without a source", () => {
    const lane = coverageLanes(
      tracked({ connected: false, coverageFrom: null, sources: [] }),
    )?.find((item) => item.key === "deployments");
    expect(lane).toMatchObject({ from: null, notConnected: true });
  });

  it("falls back to the flow coverage when the tracking read is unavailable", () => {
    const primary = {
      ...readyPeriod(query),
      deploymentTracking: { status: "unavailable" as const },
    };
    expect(coverageLanes(primary)?.find((lane) => lane.key === "deployments")).toMatchObject({
      from: "2026-01-05T08:00:00Z",
      notConnected: false,
    });
    expect(deliveryTile({ primary, comparison: null }, query, "deployment").value).not.toBeNull();
  });

  it("warns when merges landed but no deployment arrived or linked", () => {
    expect(deploymentGapWarning(tracked({}))).toBeNull();
    expect(
      deploymentGapWarning(tracked({ deploymentsInWindow: 0, linkedDeploymentsInWindow: 0 })),
    ).toBe("29 merges, 0 deployments received — check the deployment source.");
    expect(
      deploymentGapWarning(tracked({ deploymentsInWindow: 3, linkedDeploymentsInWindow: 0 })),
    ).toBe(
      "29 merges, 3 deployments received but none linked to a merged session — check the deployment source.",
    );
    expect(
      deploymentGapWarning(
        tracked({ connected: false, deploymentsInWindow: 0, linkedDeploymentsInWindow: 0 }),
      ),
    ).toBeNull();
  });

  it("counts only merges since deployment coverage started", () => {
    // The period's merges all landed before the first deployment source: no
    // deployment could link to them, so there is nothing to warn about.
    expect(
      deploymentGapWarning(
        tracked({
          deploymentsInWindow: 10,
          linkedDeploymentsInWindow: 0,
          trackedMergesInWindow: 0,
        }),
      ),
    ).toBeNull();
    expect(
      deploymentGapWarning(
        tracked({
          deploymentsInWindow: 10,
          linkedDeploymentsInWindow: 0,
          trackedMergesInWindow: 2,
        }),
      ),
    ).toBe(
      "2 merges, 10 deployments received but none linked to a merged session — check the deployment source.",
    );
  });
});

// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BenchmarkSuitesTable,
  catalogVerdict,
  RecentRunsForCapture,
} from "./benchmark-catalog-view";
import { type BenchmarkComparisonItem, failedComparisonHistory } from "./benchmark-insights";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const id = (part: number) => `62100000-0000-4000-8000-${String(part).padStart(12, "0")}`;

function comparison(
  part: number,
  scheduleState: BenchmarkComparisonItem["scheduleState"],
): BenchmarkComparisonItem {
  return {
    experimentId: id(part),
    createdAt: "2026-10-01T12:00:00Z",
    suite: { id: id(100), revisionId: id(200), revisionNumber: 1, name: "Invoices" },
    repetitions: 1,
    scheduleState,
    counts: {
      planned: 2,
      eligible: 2,
      excluded: 0,
      admitted: 2,
      started: 0,
      pending: 2,
      running: 0,
      succeeded: 0,
      failed: 0,
      timedOut: 0,
      canceled: 0,
      unavailable: 0,
      terminal: 0,
    },
  };
}

const comparisonHref = (item: BenchmarkComparisonItem) => `/comparisons/${item.experimentId}`;

afterEach(cleanup);

describe("catalogVerdict", () => {
  it("reports a failed history read instead of an empty one", () => {
    const verdict = catalogVerdict({ comparisons: failedComparisonHistory, comparisonHref });
    expect(verdict.headline).toBe("Comparison history could not be loaded.");
    expect(verdict.tone).toBe("warn");
    expect(verdict.action).toBeUndefined();
  });

  it("qualifies counts and the no-result sentence when the history was cut off", () => {
    const canceled = catalogVerdict({
      comparisons: { items: [comparison(1, "canceled")], complete: false },
      comparisonHref,
    });
    expect(canceled.headline).toBe(
      "None of this factory’s newest 500 comparisons has a result yet.",
    );

    const finished = { ...comparison(2, "active"), counts: { ...comparison(2, "active").counts } };
    finished.counts.terminal = 2;
    finished.counts.succeeded = 2;
    const items = [finished, comparison(3, "active"), comparison(4, "unconfigured")];
    expect(
      catalogVerdict({ comparisons: { items, complete: false }, comparisonHref }).detail,
    ).toMatch(
      /Also: at least 1 comparison still running, at least 1 saved plan not started or paused\.$/,
    );
    expect(
      catalogVerdict({ comparisons: { items, complete: true }, comparisonHref }).detail,
    ).toMatch(/Also: 1 comparison still running, 1 saved plan not started or paused\.$/);
    expect(
      catalogVerdict({ comparisons: { items: [], complete: true }, comparisonHref }).headline,
    ).toBe("No comparison has a result yet.");
  });
});

describe("BenchmarkSuitesTable", () => {
  it("hides comparison columns when the history read failed", () => {
    render(
      <BenchmarkSuitesTable
        canEdit
        comparisons={failedComparisonHistory}
        factoryId={id(2)}
        suites={[
          {
            suite_id: id(100),
            name: "Invoices",
            purpose: "regression",
            revision_number: 1,
            task_count: 3,
            created_at: "2026-10-01T12:00:00Z",
          },
        ]}
        workspaceSlug="acme"
      />,
    );
    expect(screen.getByRole("link", { name: "Invoices" })).toBeVisible();
    expect(screen.queryByRole("columnheader", { name: "Next step" })).toBeNull();
    expect(screen.queryByText("No comparison yet")).toBeNull();
  });
});

describe("catalogVerdict follows the newest comparison", () => {
  it("leads with a newer saved plan over an older finished result", () => {
    const older = comparison(1, "active");
    older.counts = { ...older.counts, terminal: 2, succeeded: 2, pending: 0 };
    const verdict = catalogVerdict({
      comparisons: { items: [comparison(2, "unconfigured"), older], complete: true },
      comparisonHref,
    });
    render(<>{verdict.action}</>);
    // The list cannot tell whether the plan can be started, so the label promises no start.
    expect(screen.getByRole("link", { name: "Open the comparison" })).toHaveAttribute(
      "href",
      `/comparisons/${id(2)}`,
    );
  });

  it("does not offer a result while scores are still to come", () => {
    const scoring = { ...comparison(1, "active"), awaitingScores: true };
    scoring.counts = { ...scoring.counts, terminal: 2, succeeded: 2, pending: 0 };
    const verdict = (item: BenchmarkComparisonItem) =>
      catalogVerdict({ comparisons: { items: [item], complete: true }, comparisonHref });
    expect(verdict(scoring).headline).toBe(
      "A comparison on Invoices is being scored: 2 of 2 trials finished.",
    );
    expect(verdict({ ...scoring, scheduleState: "paused" }).detail).toBe(
      "Every trial has finished. Scoring waits until the schedule resumes.",
    );
    render(<>{verdict(scoring).action}</>);
    expect(screen.getByRole("link", { name: "Watch progress" })).toBeVisible();
  });

  it("skips a canceled newest comparison", () => {
    const older = comparison(1, "active");
    older.counts = { ...older.counts, terminal: 2, succeeded: 1, failed: 1, pending: 0 };
    const verdict = catalogVerdict({
      comparisons: { items: [comparison(2, "canceled"), older], complete: true },
      comparisonHref,
    });
    expect(verdict.headline).toBe(
      "The latest finished comparison is on Invoices: 1 of 2 trials succeeded.",
    );
  });
});

describe("RecentRunsForCapture", () => {
  it("says recent runs are unavailable, not that there are none, when the read failed", () => {
    render(
      <RecentRunsForCapture
        browseHref="/runs"
        runs={null}
        workspaceId={id(1)}
        workspaceSlug="acme"
      />,
    );
    const section = screen.getByRole("region", { name: /Capture your first tasks/ });
    expect(within(section).getByText(/Recent runs could not be loaded/)).toBeVisible();
    expect(within(section).queryByText(/No successful runs yet/)).toBeNull();
    expect(within(section).getByRole("link", { name: "Browse all runs" })).toBeVisible();
  });
});

it("labels an empty recent list as successful runs only", () => {
  render(
    <RecentRunsForCapture browseHref="/runs" runs={[]} workspaceId={id(1)} workspaceSlug="acme" />,
  );
  expect(screen.getByText(/No successful runs yet/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Browse all runs" })).toHaveAttribute("href", "/runs");
});

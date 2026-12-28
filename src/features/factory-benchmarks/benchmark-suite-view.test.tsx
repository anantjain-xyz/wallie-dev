// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import { type BenchmarkComparisonItem, suiteTaskStats } from "./benchmark-insights";
import { SuiteResultsTable, suiteVerdict } from "./benchmark-suite-view";

afterEach(cleanup);

const finished: BenchmarkComparisonItem = {
  experimentId: "experiment-1",
  createdAt: "2026-10-01T12:00:00Z",
  suite: { id: "suite-1", revisionId: "revision-2", revisionNumber: 2, name: "Invoices" },
  repetitions: 1,
  scheduleState: "active",
  counts: {
    planned: 2,
    eligible: 2,
    excluded: 0,
    admitted: 2,
    started: 2,
    pending: 0,
    running: 0,
    succeeded: 1,
    failed: 1,
    timedOut: 0,
    canceled: 0,
    unavailable: 0,
    terminal: 2,
  },
};
const stats = suiteTaskStats([
  { replay_eligibility: "eligible", source: null, tags: [] },
  { replay_eligibility: "ineligible", source: null, tags: [] },
]);
const base = {
  comparisonHref: () => "/comparison",
  comparisons: { items: [finished], complete: true },
  stats,
};

it("names the comparison's revision when it is not the selected one", () => {
  const verdict = suiteVerdict({ ...base, revisionNumber: 3 });
  expect(verdict.headline).toBe(
    "Latest comparison, saved 1 Oct 2026 on revision 2, finished: 1 of 2 trials succeeded.",
  );
  expect(verdict.detail).toContain("1 of revision 3’s 2 tasks can be replayed");
  expect(verdict.detail).not.toMatch(/pass rate|recommendation/i);
});

it("leaves the revision out when the comparison used the selected one", () => {
  expect(suiteVerdict({ ...base, revisionNumber: 2 }).headline).toBe(
    "Latest comparison, saved 1 Oct 2026, finished: 1 of 2 trials succeeded.",
  );
});

it("counts only finished trials before a cancellation", () => {
  const canceled: BenchmarkComparisonItem = {
    ...finished,
    scheduleState: "canceled",
    counts: { ...finished.counts, eligible: 6, canceled: 4, terminal: 6 },
  };
  expect(
    suiteVerdict({
      ...base,
      comparisons: { items: [canceled], complete: true },
      revisionNumber: 2,
    }).headline,
  ).toBe("The latest comparison, saved 1 Oct 2026, was canceled after 2 of 6 trials.");
});

it("reports a failed history read before the revision's readiness", () => {
  const verdict = suiteVerdict({
    ...base,
    comparisons: { items: [], complete: false, failed: true },
    revisionNumber: 3,
    stats: suiteTaskStats([]),
  });
  expect(verdict.headline).toBe("This suite’s comparisons could not be loaded.");
  expect(verdict.detail).toBe(
    "Revision 3 has no tasks. Reload the page to try reading comparisons again.",
  );
});

it("names the selected revision when only its comparisons were read", () => {
  const empty = { ...base, comparisons: { items: [], complete: true }, revisionNumber: 3 };
  expect(suiteVerdict({ ...empty, resultsScope: "revision" }).headline).toBe(
    "No comparison has run on revision 3 yet.",
  );
  expect(suiteVerdict(empty).headline).toBe("No comparison has run on this suite yet.");
});

it("names the revision's window under a capped revision-scoped list", () => {
  render(
    <SuiteResultsTable
      comparisonHref={() => "/comparison"}
      comparisons={{ items: [finished], complete: false }}
      empty={null}
      resultsScope="revision"
    />,
  );
  expect(screen.getByText("Showing this revision’s newest 500 comparisons.")).toBeVisible();
});

it("links comparison titles to the comparison", () => {
  render(
    <SuiteResultsTable
      comparisonHref={() => "/comparison"}
      comparisons={{ items: [finished], complete: true }}
      empty={null}
    />,
  );
  expect(screen.getByRole("link", { name: /Comparison saved/ })).toHaveAttribute(
    "href",
    "/comparison",
  );
});

it("shows a comparison as scoring until its scores are in", () => {
  const scoring = { ...finished, awaitingScores: true };
  const comparisons = { items: [scoring], complete: true };
  expect(suiteVerdict({ ...base, comparisons, revisionNumber: 2 }).headline).toBe(
    "The comparison saved 1 Oct 2026 is being scored: 2 of 2 trials finished · 1 failed or timed out.",
  );
  render(
    <SuiteResultsTable comparisonHref={() => "/scoring"} comparisons={comparisons} empty={null} />,
  );
  const row = screen.getByRole("link", { name: "Watch progress" }).closest("tr")!;
  expect(within(row).getByText("Scoring")).toBeVisible();
  expect(within(row).queryByText("Complete")).toBeNull();
});

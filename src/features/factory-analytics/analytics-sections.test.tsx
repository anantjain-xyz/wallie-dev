// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { AnalyticsCost } from "./analytics-cost";
import { AnalyticsOutcomes, AnalyticsVerdict } from "./analytics-outcomes";
import { AnalyticsQuality } from "./analytics-quality";
import { recoverAnalyticsFilters, type AnalyticsWindow } from "./analytics-query";
import { AnalyticsSpeed } from "./analytics-speed";
import { blankPeriod, flowSummary, readyPeriod } from "./analytics-test-fixtures";
import { AnalyticsThroughput } from "./analytics-throughput";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

afterEach(cleanup);

const { query } = recoverAnalyticsFilters(
  { from: "2026-11-01", to: "2026-11-08", dimension: "model" },
  { compareByDefault: true },
);
const href = (selection?: Record<string, unknown>) =>
  `/analytics?${new URLSearchParams(
    Object.entries(selection ?? {}).filter(([, value]) => value !== undefined) as [
      string,
      string,
    ][],
  )}`;
const fieldsHref = (changes: Record<string, string | undefined>) =>
  `/analytics?${new URLSearchParams(
    Object.entries(changes).filter(([, value]) => value !== undefined) as [string, string][],
  )}`;
const labels = { buckets: new Map<string, string>(), runStages: new Map<string, string>() };
const base = { query, href: href as never, fieldsHref, labels };
const both = { primary: readyPeriod(query), comparison: readyPeriod(query.comparison!) };

it("links each outcome tile to its section and keeps unknowns unavailable", () => {
  render(
    <AnalyticsOutcomes periods={{ primary: blankPeriod(query), comparison: null }} query={query} />,
  );
  const tiles = within(screen.getByRole("list", { name: "Outcomes, this period" }));
  expect(tiles.getAllByRole("link")).toHaveLength(5);
  expect(tiles.getAllByText("Unavailable")).toHaveLength(5);
  expect(tiles.queryByText("0", { exact: true })).not.toBeInTheDocument();
  expect(tiles.getByRole("link", { name: /Merged PRs/ })).toHaveAttribute("href", "#throughput");
});

it("gives the verdict one retry when reads fail", () => {
  render(
    <AnalyticsVerdict
      links={{ reviews: "/inbox", retry: "/analytics?retry" }}
      periods={{ primary: blankPeriod(query), comparison: null }}
      query={query}
    />,
  );
  expect(screen.getByRole("heading", { name: "Outcome reports couldn’t load." })).toBeVisible();
  expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute(
    "href",
    "/analytics?retry",
  );
});

it("breaks merged PRs down by the chosen attribute, with evidence links per group", () => {
  render(<AnalyticsThroughput {...base} periods={both} />);
  const section = within(screen.getByRole("region", { name: "What produced the merges" }));
  expect(section.getByRole("link", { name: "Model" })).toHaveAttribute("aria-current", "true");
  expect(section.getByRole("link", { name: "Release" })).toHaveAttribute(
    "href",
    "/analytics?dimension=definition#throughput",
  );
  expect(section.getByRole("link", { name: "More than one model" })).toHaveAttribute(
    "href",
    expect.stringContaining("bucket=mixed"),
  );
  expect(section.getByRole("link", { name: "Model not recorded" })).toBeVisible();
  expect(section.getByRole("link", { name: /^View the \d+ merged PRs$/ })).toBeVisible();
});

it("says why the breakdown is empty and where to look", () => {
  const primary = readyPeriod(query);
  if (primary.throughput.status !== "ready") throw new Error("fixture");
  primary.throughput.data.observedMergeCount = 0;
  primary.throughput.data.coverage.partial = true;
  render(<AnalyticsThroughput {...base} periods={{ primary, comparison: null }} />);
  expect(screen.getByText(/PR recording doesn’t cover these dates/)).toBeVisible();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});

it("shows where the time goes in lifecycle order and never shows uncovered time as zero", () => {
  const flow = flowSummary(query);
  const primary = {
    ...readyPeriod(query),
    flow: {
      status: "ready" as const,
      data: {
        ...flow,
        coverage: { ...flow.coverage, lifecycleWindowCovered: false },
        flow: { ...flow.flow, blocked: { seconds: 0, segments: 0, sessions: 0 } },
      },
    },
  };
  render(<AnalyticsSpeed {...base} periods={{ primary, comparison: null }} />);
  const phases = within(screen.getByRole("table", { name: /Recorded time by phase/ }));
  const rows = phases.getAllByRole("row").slice(1);
  expect(rows.map((row) => within(row).getByRole("rowheader").textContent)).toEqual([
    expect.stringMatching(/^Queued/),
    expect.stringMatching(/^Agent working/),
    expect.stringMatching(/^Waiting on clarification/),
    expect.stringMatching(/^Waiting on review/),
    expect.stringMatching(/^Approved, waiting to merge/),
    expect.stringMatching(/^Not classified/),
  ]);
  expect(within(rows[2]!).getByText("unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Waiting on review" })).toHaveAttribute(
    "href",
    expect.stringContaining("facet=review"),
  );
});

it("flags stale timing above the numbers", () => {
  const flow = flowSummary(query);
  const primary = {
    ...readyPeriod(query),
    flow: {
      status: "ready" as const,
      data: { ...flow, freshness: { ...flow.freshness, status: "building" as const } },
    },
  };
  render(<AnalyticsSpeed {...base} periods={{ primary, comparison: null }} />);
  expect(
    screen.getByText(/^Updating: these times are from the last completed update/),
  ).toBeVisible();
});

it("splits cost attempts by record and links unlinked attempts to their evidence", () => {
  render(<AnalyticsCost {...base} periods={both} />);
  const section = within(screen.getByRole("region", { name: "What it costs" }));
  expect(section.getByRole("region", { name: "Delivery cost per merged PR" })).toBeVisible();
  expect(section.getAllByText(/Not compared: /).length).toBeGreaterThan(0);
  expect(
    section.getByRole("link", { name: /attempts are not tied to any merged PR/ }),
  ).toHaveAttribute("href", expect.stringContaining("facet=unlinked"));
  expect(section.getByText(/Evaluation cost is not recorded yet/)).toBeVisible();
});

it("asks for a scorer when none checks the factory, and still shows reverts", () => {
  render(
    <AnalyticsQuality
      {...base}
      factoryId="factory"
      periods={both}
      scorer={{
        data: {
          cohorts: [],
          revisions: [],
          nextCohort: null,
          nextRevision: null,
          trend: null,
          revisionId: "",
          policyId: undefined,
        },
        revisionHref: () => "#",
      }}
      workspaceSlug="demo"
    />,
  );
  expect(screen.getByRole("link", { name: "Add a scorer" })).toHaveAttribute(
    "href",
    "/w/demo/scorers?factory=factory",
  );
  expect(
    screen.getByRole("img", { name: /This period: merged PRs by revert outcome/ }),
  ).toBeVisible();
  expect(
    screen.getByText(/A rate shows once every merge’s 30-day window has closed/),
  ).toBeVisible();
  expect(screen.getByRole("link", { name: "Open the 2 reverted PRs" })).toHaveAttribute(
    "href",
    expect.stringContaining("facet=verified"),
  );
});

it("shows partial costs as lower bounds in both periods", () => {
  render(<AnalyticsCost {...base} periods={both} />);
  const delivery = within(screen.getByRole("region", { name: "Delivery cost per merged PR" }));
  expect(delivery.getByText("$8.33+")).toBeVisible();
  expect(delivery.getByText(/^Previous 7 days: \$8\.33\+ \(partial\)\./)).toBeVisible();
});

it("names each timing measure that couldn’t be compared", () => {
  const done = (window: AnalyticsWindow) => {
    const flow = flowSummary(window);
    return {
      ...readyPeriod(window),
      flow: {
        status: "ready" as const,
        data: { ...flow, merge: { ...flow.merge, measured: 37, censored: 0, unknown: 0 } },
      },
    };
  };
  render(
    <AnalyticsSpeed
      {...base}
      periods={{ primary: done(query), comparison: done(query.comparison!) }}
    />,
  );
  expect(screen.getByText(/Deploy times not compared: /)).toBeVisible();
  expect(screen.queryByText(/Merge times not compared/)).not.toBeInTheDocument();
  expect(screen.getAllByRole("img", { name: /^To merge, median, previous 7 days/ })).toHaveLength(
    1,
  );
});

it("labels a merged count as partial when PR recording doesn’t cover the period", () => {
  const primary = readyPeriod(query);
  if (primary.throughput.status !== "ready") throw new Error("fixture");
  primary.throughput.data.coverage.partial = true;
  render(<AnalyticsThroughput {...base} periods={{ primary, comparison: null }} />);
  expect(
    screen.getByText(/This count is partial: PR recording doesn’t cover the full period/),
  ).toBeVisible();
});

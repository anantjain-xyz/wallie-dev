// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render as renderUi, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { AnalyticsCost, costSummary } from "./analytics-cost";
import { AnalyticsOutcomes, AnalyticsVerdict } from "./analytics-outcomes";
import { AnalyticsQuality, qualitySummary } from "./analytics-quality";
import { recoverAnalyticsFilters, type AnalyticsWindow } from "./analytics-query";
import { AnalyticsSpeed, speedSummary } from "./analytics-speed";
import {
  blankPeriod,
  deploymentTracking,
  flowSummary,
  readyPeriod,
} from "./analytics-test-fixtures";
import { AnalyticsThroughput, throughputSummary } from "./analytics-throughput";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

afterEach(cleanup);

/**
 * Deep-analysis sections are closed on phones only; from sm they always show,
 * so these tests read them open.
 */
function sectionDisclosures(container: HTMLElement) {
  return [...container.querySelectorAll("details")].filter((details) =>
    details.querySelector(":scope > section"),
  );
}

function render(ui: Parameters<typeof renderUi>[0]) {
  const result = renderUi(ui);
  sectionDisclosures(result.container).forEach((details) => {
    details.open = true;
  });
  return result;
}

const { query } = recoverAnalyticsFilters({
  from: "2026-11-01",
  to: "2026-11-08",
  compare: "previous",
  dimension: "model",
});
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
  expect(section.getByRole("link", { name: "Merged PRs by model" })).toHaveAttribute(
    "href",
    "/analytics?metric=throughput&period=primary",
  );
  expect(section.queryByRole("link", { name: /^View the / })).not.toBeInTheDocument();
});

it("says why the breakdown is empty and where to look", () => {
  const primary = readyPeriod(query);
  if (primary.throughput.status !== "ready") throw new Error("fixture");
  primary.throughput.data.observedMergeCount = 0;
  primary.throughput.data.coverage.partial = true;
  render(<AnalyticsThroughput {...base} periods={{ primary, comparison: null }} />);
  expect(screen.getByText(/PR recording doesn’t cover these dates/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Open the PR evidence" })).toHaveClass("ui-button");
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
    expect.stringMatching(/^Failed, waiting for retry/),
    expect.stringMatching(/^Waiting on clarification/),
    expect.stringMatching(/^Waiting on review/),
    expect.stringMatching(/^Approved, waiting to merge/),
  ]);
  expect(within(rows[3]!).getByText("unavailable")).toBeVisible();
  expect(screen.queryByText(/Unaccounted gaps/)).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Waiting on review" })).toHaveAttribute(
    "href",
    expect.stringContaining("facet=review"),
  );
  expect(screen.getByRole("link", { name: "Sessions started in this period" })).toHaveAttribute(
    "href",
    "/analytics?metric=merge&period=primary",
  );
  expect(
    screen.queryByRole("link", { name: "View sessions behind these times" }),
  ).not.toBeInTheDocument();
  const measured = screen.getByText("How these numbers are measured").closest("details");
  expect(measured).not.toHaveAttribute("open");
  expect(measured?.querySelector("summary")).toHaveTextContent("How these numbers are measured");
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
  expect(section.getByRole("link", { name: "Delivery cost per merged PR" })).toHaveAttribute(
    "href",
    "/analytics?metric=delivery-cost&period=primary",
  );
  expect(section.getByRole("link", { name: "Operating cost per merged PR" })).toHaveAttribute(
    "href",
    "/analytics?metric=operating-cost&period=primary",
  );
  expect(section.queryByRole("link", { name: "View attempts and their cost" })).toBeNull();
  expect(section.getByText("How these numbers are measured")).toBeVisible();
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
  expect(screen.getByRole("link", { name: "Add a scorer" })).toHaveClass("ui-button");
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

it("collapses the deep-analysis sections to a one-line summary and keeps quality open", () => {
  const { container } = renderUi(
    <>
      <AnalyticsThroughput {...base} periods={both} />
      <AnalyticsSpeed {...base} periods={both} />
      <AnalyticsCost {...base} periods={both} />
      <AnalyticsQuality
        {...base}
        factoryId="factory"
        periods={both}
        scorer={{ data: null, revisionHref: () => "#" }}
        workspaceSlug="demo"
      />
    </>,
  );
  const disclosures = sectionDisclosures(container);
  expect(disclosures.map((details) => details.open)).toEqual([false, false, false, true]);
  const summaries = disclosures.map((details) => details.querySelector("summary")!);
  expect(
    summaries.map((summary) => summary.firstElementChild?.firstElementChild?.textContent),
  ).toEqual([
    "What produced the merges",
    "Where the time goes",
    "What it costs",
    "Is the work holding up",
  ]);
  expect(summaries[0]).toHaveTextContent(/\d+ merged PRs, split by model/);
  expect(summaries[1]).toHaveTextContent(/^Where the time goesTo merge, median /);
  expect(summaries[2]).toHaveTextContent(/\$8\.33\+ per merged PR · partial/);
  // Each heading stays in the section for assistive tech and in-page links.
  expect(screen.getByRole("heading", { level: 2, name: "What it costs" })).toBeInTheDocument();
  expect(disclosures[2]!.querySelector("#cost")).not.toBeNull();
});

it("summarizes missing numbers with the reason instead of a zero", () => {
  const blank = { primary: blankPeriod(query), comparison: null };
  expect(throughputSummary(blank, query)).toBe("Merged PRs couldn’t load");
  expect(speedSummary(blank, query)).toBe("Timing couldn’t load");
  expect(costSummary(blank, query)).toBe("Cost couldn’t load");
  expect(qualitySummary(blank, { data: null, revisionHref: () => "#" })).toBe(
    "Reverts couldn’t load",
  );
});

it("leaves deploy measures out and says how to connect when no deployment source exists", () => {
  const primary = {
    ...readyPeriod(query),
    deploymentTracking: {
      status: "ready" as const,
      data: deploymentTracking({ connected: false, coverageFrom: null, sources: [] }),
    },
  };
  render(<AnalyticsOutcomes periods={{ primary, comparison: null }} query={query} />);
  const tile = screen.getByRole("link", { name: /Median time to deploy/ });
  expect(within(tile).getByText("Not connected")).toBeVisible();
  expect(within(tile).getByText(/No deployment source connected\./)).toBeVisible();
  cleanup();

  render(<AnalyticsSpeed {...base} periods={{ primary, comparison: null }} />);
  expect(screen.getByText("Merged")).toBeVisible();
  expect(screen.queryByText("Deployed")).not.toBeInTheDocument();
  expect(screen.queryByText(/^To deploy/)).not.toBeInTheDocument();
  expect(screen.getByText("To merge, median")).toBeVisible();
});

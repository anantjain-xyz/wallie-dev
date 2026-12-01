// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import type { AnalyticsPeriodData } from "./analytics-data";
import { recoverAnalyticsFilters } from "./analytics-query";
import { AnalyticsHighlights, AnalyticsMetrics } from "./analytics-view-metrics";

const window = { from: "2026-11-01T00:00:00Z", to: "2026-11-08T00:00:00Z" };
const unavailable = { status: "unavailable" } as const;
const blank = {
  window,
  flow: unavailable,
  cost: unavailable,
  throughput: unavailable,
  revert: unavailable,
};
const retryHref = "/w/example/analytics?factory=example";

function throughput({ partial, evaluatedAt }: { partial: boolean; evaluatedAt?: string }) {
  return {
    status: "ready",
    data: {
      window,
      dimension: "source",
      observedMergeCount: 0,
      mixedMergeCount: 0,
      partialMergeCount: 0,
      bucketMembershipCount: 0,
      bucketCount: 0,
      bucketsTruncated: false,
      omittedBucketMembershipCount: 0,
      buckets: [],
      coverage: { captureStartedAt: window.from, unresolvedMergeCount: 0, partial },
      evaluatedAt: evaluatedAt ?? "2026-11-09T00:00:00Z",
      metricKey: "canonical_merge_throughput",
      metricRevision: 1,
    },
  } satisfies AnalyticsPeriodData["throughput"];
}

afterEach(cleanup);

it("reports an observed zero only when merge coverage is complete", () => {
  render(
    <AnalyticsHighlights
      period={{ ...blank, throughput: throughput({ partial: false }) }}
      retryHref={retryHref}
    />,
  );
  expect(screen.getByText("0", { exact: true })).toBeVisible();
  expect(screen.getByText("Observed merges")).toBeVisible();
  expect(screen.getByRole("link", { name: "PR throughput" })).toHaveAttribute(
    "href",
    "#throughput",
  );
});

it.each([throughput({ partial: true }), throughput({ partial: false, evaluatedAt: window.from })])(
  "does not label missing coverage as zero (%j)",
  (result) => {
    render(<AnalyticsHighlights period={{ ...blank, throughput: result }} retryHref={retryHref} />);
    expect(screen.getByText(/No data for: PR throughput/)).toBeVisible();
    expect(screen.getByText(/PR capture doesn’t cover the full date range/)).toBeVisible();
    expect(screen.queryByText("0", { exact: true })).not.toBeInTheDocument();
  },
);

it("shows one retry for failed reads rather than treating them as empty", () => {
  render(<AnalyticsHighlights period={blank} retryHref={retryHref} />);
  expect(screen.getByText(/Outcome reports couldn’t load/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Try again" })).toHaveAttribute("href", retryHref);
  expect(screen.queryByText(/No outcome data/)).not.toBeInTheDocument();
  expect(screen.queryByText("0", { exact: true })).not.toBeInTheDocument();
});

it("keeps controls and evidence anchors without rendering empty comparison tables", () => {
  const href = (selection?: { metric: string }) => `?metric=${selection?.metric}`;
  const { query } = recoverAnalyticsFilters({});
  const { container } = render(
    <AnalyticsMetrics
      periods={{ primary: blank, comparison: null }}
      href={href}
      query={query}
      bucketLabels={new Map()}
      dimensionFilter={<button>Throughput breakdown</button>}
      environmentFilter={<button>Deployment environment</button>}
    />,
  );
  expect(screen.queryByRole("table", { hidden: true })).not.toBeInTheDocument();
  const details = container.querySelector("details")!;
  expect(details.open).toBe(false);
  details.open = true;
  expect(screen.getByRole("button", { name: "Throughput breakdown" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Deployment environment" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Phase time evidence" })).toHaveAttribute(
    "href",
    "?metric=flow",
  );
});

it("keeps a covered comparison period visible without interpreting partial empty data as zero", () => {
  const { query } = recoverAnalyticsFilters({});
  render(
    <AnalyticsMetrics
      periods={{
        primary: { ...blank, throughput: throughput({ partial: true }) },
        comparison: { ...blank, throughput: throughput({ partial: false }) },
      }}
      href={() => "#evidence"}
      query={query}
      bucketLabels={new Map()}
      dimensionFilter={null}
      environmentFilter={null}
    />,
  );
  const table = within(
    screen.getByRole("table", { name: "Pull request throughput comparison table" }),
  );
  expect(table.getByText("Incomplete coverage")).toBeVisible();
  expect(table.getByText("0", { exact: true })).toBeVisible();
});

function phasePeriod({
  freshness = "ready",
  covered = false,
  active = 3_600,
  unknown = 32_400,
  open = true,
}: {
  freshness?: "ready" | "building";
  covered?: boolean;
  active?: number;
  unknown?: number;
  open?: boolean;
} = {}): AnalyticsPeriodData {
  const cell = (seconds: number, segments: number) => ({ seconds, segments, sessions: 0 });
  return {
    ...blank,
    flow: {
      status: "ready",
      data: {
        window: { ...blank.window, deploymentEnvironment: null },
        metricRevisions: { workflow_flow: 1, request_to_merge: 1, request_to_deployment: 1 },
        coverage: {
          lifecycleFrom: "2026-11-19T19:45:41.000Z",
          pullRequestsFrom: null,
          deploymentsFrom: null,
          lifecycleWindowCovered: covered,
          deploymentProviderCompleteness: "unknown",
          openRequests: {
            queued: open ? 1 : 0,
            active: open ? 1 : 0,
            blocked: 0,
            review: 0,
            delivery: 0,
            unknown: 0,
          },
          unplacedSessions: 1,
        },
        freshness: {
          status: freshness,
          lastSuccessAt: "2026-11-29T03:53:10.000Z",
          sourceSnapshotAt: "2026-11-29T03:53:10.000Z",
          evaluatedAt: "2026-11-30T23:46:18.000Z",
        },
        flow: {
          queued: cell(0, 0),
          active: cell(active, active > 0 ? 1 : 0),
          blocked: cell(0, 0),
          review: cell(0, 0),
          delivery: cell(0, 0),
          unknown: cell(unknown, unknown > 0 ? 9 : 0),
        },
        merge: { total: 0, measured: 0, censored: 0, unknown: 0, distribution: null },
        deployment: { total: 0, measured: 0, censored: 0, unknown: 0, distribution: null },
      },
    },
  };
}

it("leads phase time with the largest share and keeps the audit trail folded", () => {
  const { query } = recoverAnalyticsFilters({});
  render(
    <AnalyticsMetrics
      periods={{ primary: phasePeriod(), comparison: null }}
      href={() => "#evidence"}
      query={query}
      bucketLabels={new Map()}
      dimensionFilter={null}
      environmentFilter={null}
    />,
  );

  expect(screen.getByRole("heading", { name: "Phase time" })).toBeVisible();
  expect(screen.getByText("Unknown phase is 9 h, 90% of recorded time.")).toBeVisible();
  expect(screen.getByText("History is partial, and 2 phases are still open.")).toBeVisible();
  expect(
    screen.getByRole("link", {
      name: "Unknown phase, Current period, evidence, 9 h · 90% · 9 segments",
    }),
  ).toBeVisible();
  expect(
    screen.getByRole("link", { name: "Blocked, Current period, evidence, None recorded" }),
  ).toBeVisible();
  const measured = screen.getByText("How this is measured").closest("details");
  expect(measured).not.toHaveAttribute("open");
  expect(measured).toHaveTextContent("Revision 1");
  expect(measured).toHaveTextContent("1 session has no request date");
  expect(
    screen.getByText("Unknown phase is 9 h, 90% of recorded time.").closest("details"),
  ).toBeNull();
});

it("names that share on the outcome summary and keeps a stale snapshot in view", () => {
  const { query } = recoverAnalyticsFilters({});
  const period = phasePeriod({ freshness: "building" });
  render(<AnalyticsHighlights period={period} retryHref={retryHref} />);
  expect(screen.getByRole("link", { name: "Phase time" })).toHaveAttribute("href", "#work-flow");
  expect(screen.getByText("9 h")).toBeVisible();
  expect(screen.getByText(/Unknown phase · 90% of recorded time/)).toBeVisible();
  cleanup();

  render(
    <AnalyticsMetrics
      periods={{ primary: period, comparison: null }}
      href={() => "#evidence"}
      query={query}
      bucketLabels={new Map()}
      dimensionFilter={null}
      environmentFilter={null}
    />,
  );
  expect(
    screen
      .getAllByText(/Updating · snapshot may be stale/)
      .some((node) => !node.closest("details")),
  ).toBe(true);
});

it("reports a fully covered phase with no recorded time as zero", () => {
  const { query } = recoverAnalyticsFilters({});
  render(
    <AnalyticsMetrics
      periods={{
        primary: phasePeriod({ covered: true, active: 0, unknown: 0, open: false }),
        comparison: null,
      }}
      href={() => "#evidence"}
      query={query}
      bucketLabels={new Map()}
      dimensionFilter={null}
      environmentFilter={null}
    />,
  );
  expect(
    screen.getByRole("link", { name: "Active, Current period, evidence, 0 s · 0 segments" }),
  ).toBeVisible();
  expect(screen.queryByText("None recorded")).not.toBeInTheDocument();
  expect(screen.queryByText(/of recorded time\./)).not.toBeInTheDocument();
});

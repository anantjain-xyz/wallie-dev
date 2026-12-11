// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { recoverAnalyticsFilters } from "./analytics-query";
import { readyPeriod } from "./analytics-test-fixtures";
import { AnalyticsEvidence } from "./analytics-view-evidence";

afterEach(cleanup);

it("pins a lifecycle evidence link to the recorded attempt and omits unscheduled attempts", () => {
  const { query } = recoverAnalyticsFilters({
    from: "2026-11-01",
    to: "2026-11-08",
    metric: "flow",
    facet: "active",
  });
  const from = "2026-11-03T11:00:00Z";
  const to = "2026-11-03T12:00:00Z";
  const observation = {
    id: "active",
    eventType: "run.started",
    occurredAt: from,
    observedAt: from,
    jobId: null,
    runId: "retained",
    attemptCount: 2,
    artifactId: null,
  };
  render(
    <AnalyticsEvidence
      bucketLabel={undefined}
      query={query}
      evidence={{
        status: "ready",
        data: {
          metric: "flow",
          metricRevision: 1,
          nextCursor: null,
          sessionNumbers: { session: 71 },
          sessionTitles: { session: "Tighten export checks" },
          items: [
            {
              sessionId: "session",
              phase: "active",
              status: "measured",
              startedAt: from,
              endedAt: to,
              sourceStartedAt: from,
              sourceEndedAt: to,
              seconds: 3600,
              observationIds: [observation.id],
              observations: [
                observation,
                { ...observation, id: "queued", runId: "unscheduled", attemptCount: 0 },
              ],
            },
          ],
        },
      }}
      href={() => "/w/demo/analytics"}
      labels={{ buckets: new Map(), runStages: new Map([["retained", "Delivery"]]) }}
      periods={{ primary: readyPeriod(query), comparison: null }}
      workspaceSlug="demo"
    />,
  );
  for (const details of document.querySelectorAll("details")) details.setAttribute("open", "");
  expect(screen.getByText("Tighten export checks")).toBeVisible();
  expect(screen.getByRole("link", { name: "Session #71" })).toHaveAttribute(
    "href",
    "/w/demo/sessions/71",
  );
  expect(screen.getByRole("link", { name: /^Open run · attempt 2 · Delivery/ })).toHaveAttribute(
    "href",
    "/w/demo/runs/retained?attempt=2",
  );
  expect(screen.getByRole("link", { name: /^Open run · (?!attempt)/ })).toHaveAttribute(
    "href",
    "/w/demo/runs/unscheduled",
  );
});

it("titles a delivery drill-down, counts its facets from the period summary and pages by 25", () => {
  const { query } = recoverAnalyticsFilters({
    from: "2026-11-01",
    to: "2026-11-08",
    compare: "previous",
    metric: "merge",
    facet: "measured",
  });
  const period = readyPeriod(query);
  const flow = period.flow.status === "ready" ? period.flow.data : null;
  const href = (selection?: Record<string, unknown>) =>
    `/w/demo/analytics?${new URLSearchParams(
      Object.entries(selection ?? {}).filter(([, value]) => value !== undefined) as [
        string,
        string,
      ][],
    )}`;
  render(
    <AnalyticsEvidence
      bucketLabel={undefined}
      query={query}
      evidence={
        {
          status: "ready",
          data: {
            metric: "merge",
            metricRevision: 1,
            nextCursor: "next",
            sessionNumbers: { session: 12 },
            sessionTitles: {},
            items: [
              {
                sessionId: "session",
                requestedAt: "2026-11-02T08:00:00Z",
                deliveredAt: "2026-11-02T20:00:00Z",
                seconds: 43_200,
                status: "measured",
                deploymentEnvironment: null,
              },
            ],
          },
        } as never
      }
      href={href as never}
      labels={{ buckets: new Map(), runStages: new Map() }}
      periods={{ primary: period, comparison: readyPeriod(query.comparison!) }}
      workspaceSlug="demo"
    />,
  );
  const filters = within(screen.getByRole("group", { name: "Evidence filters" }));
  expect(filters.getByRole("link", { name: "This period" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  expect(filters.getByRole("link", { name: `Merged ${flow!.merge.measured}` })).toHaveAttribute(
    "aria-current",
    "true",
  );
  expect(filters.getByRole("link", { name: `All ${flow!.merge.total}` })).toHaveAttribute(
    "href",
    expect.not.stringContaining("facet="),
  );
  expect(
    screen.getByText(
      `${flow!.merge.measured} of ${flow!.merge.total} sessions merged with a recorded time; ${flow!.merge.unknown} has unknown timing.`,
    ),
  ).toBeVisible();
  expect(screen.getByRole("list", { name: "Spread" })).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "Time to merge" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Next 25" })).toHaveAttribute(
    "href",
    expect.stringContaining("cursor=next"),
  );
});

it("clears the throughput group when an empty group offers Show all", () => {
  const { query } = recoverAnalyticsFilters({
    from: "2026-11-01",
    to: "2026-11-08",
    compare: "previous",
    metric: "throughput",
    bucket: "model-a",
  });
  const href = (selection?: Record<string, unknown>) =>
    `/w/demo/analytics?${new URLSearchParams(
      Object.entries(selection ?? {}).filter(([, value]) => value !== undefined) as [
        string,
        string,
      ][],
    )}`;
  render(
    <AnalyticsEvidence
      bucketLabel="model-a"
      query={query}
      evidence={
        {
          status: "ready",
          data: {
            metric: "throughput",
            metricRevision: 1,
            nextCursor: null,
            sessionNumbers: {},
            sessionTitles: {},
            items: [],
          },
        } as never
      }
      href={href as never}
      labels={{ buckets: new Map(), runStages: new Map() }}
      periods={{ primary: readyPeriod(query), comparison: readyPeriod(query.comparison!) }}
      workspaceSlug="demo"
    />,
  );
  const showAll = screen.getByRole("link", { name: "Show all" });
  expect(showAll).toHaveAttribute("href", expect.stringContaining("metric=throughput"));
  expect(showAll).toHaveAttribute("href", expect.not.stringContaining("bucket="));
});

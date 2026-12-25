// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { screen } from "@testing-library/react";
import fc from "fast-check";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { flowSummary, readyPeriod, unavailable } from "./analytics-test-fixtures";
import { AnalyticsView } from "./analytics-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

const window = { from: "2026-11-01T00:00:00Z", to: "2026-11-08T00:00:00Z" };
const instant = fc
  .date({ min: new Date("2026-01-01"), max: new Date("2027-01-01"), noInvalidDate: true })
  .map((date) => date.toISOString());
const flows = fc.oneof(
  { weight: 1, arbitrary: fc.constant(unavailable) },
  {
    weight: 6,
    arbitrary: fc
      .record({
        status: fc.constantFrom("ready", "building", "paused", "failed", "unavailable"),
        lastSuccessAt: fc.constant(null),
        sourceSnapshotAt: fc.option(instant, { nil: null }),
        evaluatedAt: instant,
      })
      .map((freshness) => ({
        status: "ready" as const,
        data: flowSummary(window, { freshness }),
      })),
  },
);

afterEach(() => {
  document.head.innerHTML = document.body.innerHTML = "";
});

// Fix: fe83e230 (#1200)
it("names the data freshness link by its visible text followed directly by “. See Data health”, for every freshness state", async () => {
  // An absolutely positioned span computes to a block, which names join with a space.
  document.head.innerHTML = "<style>.sr-only { position: absolute; display: block }</style>";
  await fc.assert(
    fc.asyncProperty(flows, async (flow) => {
      const stream = await renderToReadableStream(
        <AnalyticsView
          environmentsRead={Promise.resolve([])}
          factory={{ id: "factory", name: "Release", isDefault: true, status: "active" }}
          query={{
            ...window,
            factoryId: "factory",
            dimension: "model",
            environment: null,
            comparison: null,
            evidence: null,
          }}
          reads={{
            periodsRead: Promise.resolve({
              primary: { ...readyPeriod(window), flow },
              comparison: null,
              reviewQueue: null,
            }),
            labelsRead: Promise.resolve({ buckets: new Map(), runStages: new Map() }),
            scorerRead: Promise.resolve(null),
            canary: null,
            canaryAlertHref: Promise.resolve(undefined),
            dataHealth: null,
          }}
          scorerFields={{}}
          search={{}}
          workspaceId="workspace"
          workspaceSlug="paper"
        />,
      );
      await stream.allReady;
      document.body.innerHTML = await new Response(stream).text();
      const link = screen.getByRole("link", { name: /See Data health$/ });
      const visible = [...link.querySelectorAll("span:not(.sr-only)")].map(
        (span) => span.textContent,
      );
      expect(visible.join("")).toMatch(/\w/);
      expect(link).toHaveAccessibleName(`${visible.join("")}. See Data health`);
    }),
    { numRuns: 15 },
  );
});

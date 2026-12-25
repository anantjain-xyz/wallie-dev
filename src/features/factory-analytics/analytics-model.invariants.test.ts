import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  analyticsNextSteps,
  analyticsVerdict,
  dominantPhase,
  flowTotal,
  phaseLabels,
  type FlowSummary,
  type Phase,
} from "./analytics-model";
import type { AnalyticsQuery } from "./analytics-query";
import { flowSummary, readyPeriod, throughputSummary } from "./analytics-test-fixtures";

const window = { from: "2026-11-01T00:00:00Z", to: "2026-11-08T00:00:00Z" };
const query: AnalyticsQuery = {
  ...window,
  factoryId: null,
  dimension: "model",
  environment: null,
  comparison: null,
  evidence: null,
};
const links = { reviews: "/reviews", retry: "/retry", clarifications: "/questions", reverts: "/r" };
const named = ["queued", "active", "failed", "blocked", "review", "delivery"] as const;

const cell = fc.record({
  seconds: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 1_000_000 })),
  segments: fc.nat(50),
  sessions: fc.nat(50),
});
const flowCells = fc.record({
  queued: cell,
  active: cell,
  failed: cell,
  blocked: cell,
  review: cell,
  delivery: cell,
});
// Unplaced time that is often larger than every real phase together.
const gap = cell.chain((small) =>
  fc.constantFrom(small, { seconds: 9_000_000, segments: 400, sessions: 60 }),
);

describe("recorded time by phase", () => {
  // Fix: 9140d2c4 (#1198)
  it("never names unplaced time as the main phase, whatever its size", () => {
    fc.assert(
      fc.property(flowCells, gap, (cells, unknown) => {
        const summary: FlowSummary = flowSummary(window, { flow: { ...cells, unknown } });
        const most = Math.max(...named.map((phase) => cells[phase].seconds));
        const top = dominantPhase(summary) as Phase | null;
        if (most === 0) expect(top).toBeNull();
        else expect(top !== null && top !== "unknown" && cells[top].seconds).toBe(most);

        const { detail = "" } = analyticsVerdict(
          {
            primary: { ...readyPeriod(window), flow: { status: "ready", data: summary } },
            comparison: null,
          },
          query,
          links,
        );
        expect(detail).not.toContain(phaseLabels.unknown);
      }),
    );
  });

  // Fix: 9140d2c4 (#1198)
  it("adds up the named phases only, so unplaced time changes no share", () => {
    fc.assert(
      fc.property(flowCells, gap, (cells, unknown) => {
        const summary = flowSummary(window, { flow: { ...cells, unknown } });
        for (const key of ["seconds", "segments"] as const)
          expect(flowTotal(summary, key)).toBe(
            named.reduce((sum, phase) => sum + cells[phase][key], 0),
          );
      }),
    );
  });
});

describe("the call to clear the review queue", () => {
  const count = fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 40 }));
  const situations = fc.record({
    waiting: count,
    queue: fc.oneof(
      fc.constantFrom(null, undefined),
      fc.record({ review: count, clarification: count }),
    ),
    merged: count,
  });
  function periods({
    waiting,
    queue,
    merged,
  }: typeof situations extends fc.Arbitrary<infer T> ? T : never) {
    const flow = flowSummary(window);
    return {
      primary: {
        ...readyPeriod(window),
        flow: {
          status: "ready" as const,
          data: {
            ...flow,
            coverage: {
              ...flow.coverage,
              openRequests: { ...flow.coverage.openRequests, review: waiting },
            },
          },
        },
        throughput: {
          status: "ready" as const,
          data: throughputSummary(window, { observedMergeCount: merged }),
        },
      },
      comparison: null,
      reviewQueue: queue,
    };
  }

  // Fix: 9140d2c4 (#1198)
  it("is in the verdict only when sessions wait and the viewer’s own Inbox has a review", () => {
    fc.assert(
      fc.property(situations, (situation) => {
        const { action } = analyticsVerdict(periods(situation), query, links);
        const canAct = situation.waiting > 0 && (situation.queue?.review ?? 0) > 0;
        expect(action?.href === links.reviews).toBe(canAct);
      }),
    );
  });

  // Fix: 9140d2c4 (#1198)
  it("is a next step only when sessions wait and the viewer’s own Inbox has a review", () => {
    fc.assert(
      fc.property(situations, (situation) => {
        const steps = analyticsNextSteps({ periods: periods(situation), links, scorer: null });
        const canAct = situation.waiting > 0 && (situation.queue?.review ?? 0) > 0;
        expect(steps.some(({ action }) => action.href === links.reviews)).toBe(canAct);
      }),
    );
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { deploymentGapWarning } from "./analytics-model";
import { deploymentTracking, readyPeriod, throughputSummary } from "./analytics-test-fixtures";
import type { AnalyticsWindow } from "./analytics-query";

const window: AnalyticsWindow = { from: "2026-12-01T00:00:00Z", to: "2026-12-08T00:00:00Z" };
const count = fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 500 }));

describe("the warning that no deployment linked to a merge", () => {
  // Fix: c4d1ae16 (#1231)
  it("appears only for merges since deployment coverage started, and counts exactly those", () => {
    fc.assert(
      fc.property(
        count,
        count,
        count,
        count,
        fc.boolean(),
        (before, since, received, linked, connected) => {
          const tracking = deploymentTracking({
            connected,
            trackedMergesInWindow: since,
            deploymentsInWindow: received + linked,
            linkedDeploymentsInWindow: linked,
          });
          const warning = deploymentGapWarning({
            ...readyPeriod(window),
            throughput: {
              status: "ready",
              data: throughputSummary(window, { observedMergeCount: before + since }),
            },
            deploymentTracking: { status: "ready", data: tracking },
          });
          const expected = connected && since > 0 && linked === 0 ? since : null;
          expect(warning === null ? null : Number.parseInt(warning, 10)).toBe(expected);
        },
      ),
    );
  });
});

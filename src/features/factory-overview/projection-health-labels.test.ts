import { expect, it } from "vitest";

import { projectionRebuildFact } from "./projection-health-labels";

it("names a finished rebuild by when it finished, and a pending one by its state", () => {
  expect(projectionRebuildFact({ state: "idle", requestedAt: null, completedAt: null })).toBeNull();
  expect(
    projectionRebuildFact({
      state: "completed",
      requestedAt: "2026-12-08T17:00:00Z",
      completedAt: "2026-12-08T17:14:00Z",
    }),
  ).toEqual({
    label: "Last rebuild",
    value: "8 Dec, 17:14 UTC",
    text: "Last rebuild 8 Dec, 17:14 UTC",
  });
  expect(
    projectionRebuildFact({ state: "completed", requestedAt: null, completedAt: null }),
  ).toEqual({ label: "Last rebuild", value: "Completed", text: "Last rebuild: Completed" });
  expect(
    projectionRebuildFact({
      state: "queued",
      requestedAt: "2026-12-08T17:00:00Z",
      completedAt: null,
    }),
  ).toEqual({
    label: "Rebuild",
    value: "Queued, requested 8 Dec, 17:00 UTC",
    text: "Rebuild: Queued, requested 8 Dec, 17:00 UTC",
  });
});

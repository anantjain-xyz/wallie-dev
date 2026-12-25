// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  connectorDeliveryRowSchema,
  type ConnectorDeliveryRow,
} from "@/lib/connectors/diagnostics-contracts";

import { ConnectorDeliveryHistory } from "./history";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A new status does not compile until it is classified here. */
const neverSent: Record<ConnectorDeliveryRow["status"], boolean> = {
  admitted: false,
  blocked: true,
  deleted: false,
  delivered: false,
  denied: true,
  failed: true,
  linked: false,
  observed: false,
  observing: false,
  pending: false,
  queued: false,
  sending: false,
  settled: false,
  stale: false,
  unknown: false,
};
const { kind, operation, reason, status } = connectorDeliveryRowSchema.shape;
const time = "2026-05-16T18:00:00.000Z";

const row = fc.record<ConnectorDeliveryRow>({
  id: fc.uuid({ version: 4 }),
  kind: fc.constantFrom(...kind.options),
  status: fc.constantFrom(...status.options),
  reason: fc.constantFrom(...reason.options),
  recordedAt: fc.constant(time),
  nextAttemptAt: fc.constantFrom(null, time),
  deadlineAt: fc.constantFrom(null, time),
  attempts: fc.nat(9),
  observationAttempts: fc.nat(3),
  uncertain: fc.boolean(),
  canRetry: fc.boolean(),
  sessionId: fc.constant(null),
  sessionNumber: fc.option(fc.integer({ min: 1, max: 99 })),
  operation: fc.option(fc.constantFrom(...operation.unwrap().options)),
  sourceReference: fc.constantFrom(null, "PLAT-7"),
});
/** One delivery per status, each with unrelated fields of its own. */
const page = fc
  .array(row, { minLength: status.options.length, maxLength: status.options.length })
  .map((rows) => rows.map((value, index) => ({ ...value, status: status.options[index] })))
  .chain((rows) => fc.shuffledSubarray(rows, { minLength: rows.length }));

describe("ConnectorDeliveryHistory", () => {
  // Fix: f789017e (#871)
  it("marks a delivery as a failure exactly when it failed, was denied or was blocked, whatever else it records", async () => {
    await fc.assert(
      fc.asyncProperty(page, async (deliveries) => {
        vi.stubGlobal("fetch", async () =>
          Response.json({ deliveries, linearDiscovery: null, nextCursor: null }),
        );
        await act(async () => {
          render(<ConnectorDeliveryHistory endpoint="/connectors/mapped" workspaceSlug="acme" />);
        });
        try {
          const items = await screen.findAllByRole("listitem");
          expect(items).toHaveLength(deliveries.length);
          const shown = items.map((item) =>
            within(item).getByRole("img").getAttribute("data-connection-state"),
          );
          expect(deliveries.map((d, i) => [d.status, shown[i] === "unavailable"])).toEqual(
            deliveries.map((d) => [d.status, neverSent[d.status]]),
          );
        } finally {
          cleanup();
        }
      }),
      { numRuns: 12 },
    );
  });
});

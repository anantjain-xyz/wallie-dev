// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, expect, it, vi } from "vitest";

import type { WorkflowInspectionHeader } from "@/lib/factory-workflows/inspection-contracts";

import { WorkflowInspectionPanel } from "./workflow-inspection-panel";

const id = (value: number) => `65690000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const now = "2026-11-23T12:00:00.000Z";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const header = fc
  .record({
    lifecycleStatus: fc.constantFrom("running" as const, "paused" as const, "canceled" as const),
    canManage: fc.oneof({ weight: 3, arbitrary: fc.constant(true) }, fc.constant(false)),
    workflowId: fc.oneof({ weight: 3, arbitrary: fc.constant(id(7)) }, fc.constant(null)),
    own: fc.boolean(),
    runId: fc.option(fc.constant(id(8))),
  })
  .map(
    ({ own, runId, ...root }): WorkflowInspectionHeader => ({
      root: {
        sessionId: id(1),
        sessionNumber: 41,
        workspaceId: id(2),
        factoryId: id(3),
        graphRevisionId: id(4),
        workflowDigest: "a".repeat(64),
        generation: 1,
        ...root,
      },
      subject: { sessionId: own ? id(1) : id(6), sessionNumber: own ? 41 : 43, runId },
    }),
  );

// Fix: 4bdd67f9 (#944)
it("offers a read-only inspection no lifecycle action, no settings link and no way to send a change, whatever the workflow's state", async () => {
  await fc.assert(
    fc.asyncProperty(header, async (shown) => {
      for (const readOnly of [true, false]) {
        cleanup();
        const fetch = vi.fn<typeof globalThis.fetch>(async () =>
          Response.json({ ...shown, events: [], budget: null, nextCursor: null }),
        );
        vi.stubGlobal("fetch", fetch);
        render(
          <WorkflowInspectionPanel
            header={shown}
            initialNow={now}
            readOnly={readOnly}
            workspaceSlug="acme"
          />,
        );
        await screen.findByText("Workflow root · Session #41");

        const { canManage, lifecycleStatus, workflowId } = shown.root;
        const buttons = screen.getAllByRole("button");
        const names = buttons.map(({ textContent }) => textContent ?? "");
        expect({
          readOnly,
          actions: names.filter((name) => /pause|resume|cancel/i.test(name)),
          settings: screen.queryAllByRole("link", { name: /settings/i }).length,
        }).toEqual({
          readOnly,
          actions:
            !readOnly && canManage && lifecycleStatus !== "canceled"
              ? [
                  lifecycleStatus === "paused" ? "Resume workflow" : "Pause workflow",
                  "Cancel workflow",
                ]
              : [],
          settings: !readOnly && canManage && workflowId ? 1 : 0,
        });
        if (!readOnly) continue;
        for (const button of buttons) fireEvent.click(button);
        await screen.findByText("Workflow root · Session #41");
        expect(fetch.mock.calls.filter(([, init]) => (init?.method ?? "GET") !== "GET")).toEqual(
          [],
        );
      }
    }),
    { numRuns: 30 },
  );
});

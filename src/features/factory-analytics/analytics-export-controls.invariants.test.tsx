// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AnalyticsExportControls,
  AnalyticsExportMenu,
  resetAnalyticsExportStateForTests,
} from "./analytics-export-controls";

const props = {
  workspaceId: "58200000-0000-4000-8000-000000000001",
  factoryId: "58200000-0000-4000-8000-000000000002",
  filters: { from: "2026-11-01", to: "2026-11-07", dimension: "model" },
} as const;
const receiptId = (n: number) => `58200000-0000-4000-9000-${String(n).padStart(12, "0")}`;
const start = Date.parse("2026-11-19T00:00:00Z");

/** Also before each run, because fast-check runs again after a failed one to shrink it. */
function reset() {
  cleanup();
  resetAnalyticsExportStateForTests();
}

afterEach(() => {
  reset();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const links = () =>
  screen.queryAllByRole("link", { name: /^Download / }).map((link) => link.getAttribute("href"));
const linksFor = (id: string) =>
  ["csv", "json"].map(
    (format) =>
      `/api/workspaces/${props.workspaceId}/factories/${props.factoryId}/analytics-exports/${id}?format=${format}`,
  );

/** Snapshots that live up to the server's 24 hours, each replaced after some time. */
const snapshots = fc.array(
  fc.record({
    lifetime: fc.oneof(
      { weight: 1, arbitrary: fc.integer({ min: -5_000, max: 0 }) },
      { weight: 4, arbitrary: fc.integer({ min: 1, max: 86_400_000 }) },
    ),
    waits: fc.array(fc.double({ min: 0, max: 1.2, noNaN: true }), { maxLength: 3 }),
  }),
  { minLength: 1, maxLength: 4 },
);

describe("the download links of an analytics export", () => {
  // Fix: f1088417 (#840)
  it("belong to the newest snapshot and are shown exactly until that snapshot expires", async () => {
    await fc.assert(
      fc.asyncProperty(snapshots, async (sequence) => {
        reset();
        vi.useFakeTimers({ now: start, toFake: ["Date", "setTimeout", "clearTimeout"] });
        let created = 0;
        vi.stubGlobal(
          "fetch",
          vi.fn(async () =>
            Response.json({
              id: receiptId(created),
              createdAt: new Date().toISOString(),
              expiresAt: new Date(Date.now() + sequence[created].lifetime).toISOString(),
            }),
          ),
        );
        const view = render(<AnalyticsExportControls {...props} />);
        for (; created < sequence.length; created += 1) {
          await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: /^Create (new )?snapshot$/ }));
          });
          const { lifetime, waits } = sequence[created];
          const expiresAt = Date.now() + lifetime;
          const check = () =>
            expect(links()).toEqual(Date.now() < expiresAt ? linksFor(receiptId(created)) : []);
          check();
          for (const wait of waits) {
            act(() => void vi.advanceTimersByTime(Math.max(0, Math.round(lifetime * wait))));
            check();
          }
          if (created === sequence.length - 1) {
            act(() => void vi.advanceTimersByTime(Math.max(0, expiresAt - Date.now())));
            expect(links()).toEqual([]);
          }
        }
        view.unmount();
        vi.useRealTimers();
      }),
      { numRuns: 25 },
    );
  });

  // Fix: f1088417 (#840)
  it("request nothing once the snapshot has expired, even if the device slept through its timer", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 86_400_000 }),
        fc.oneof(fc.constantFrom(-1, 0, 1), fc.integer({ min: -86_400_000, max: 86_400_000 })),
        fc.constantFrom("CSV", "JSON"),
        async (lifetime, late, format) => {
          reset();
          vi.useFakeTimers({ now: start, toFake: ["Date", "setTimeout", "clearTimeout"] });
          const requests: string[] = [];
          vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string, init?: RequestInit) => {
              if (init?.method === "POST")
                return Response.json({
                  id: receiptId(1),
                  createdAt: new Date(start).toISOString(),
                  expiresAt: new Date(start + lifetime).toISOString(),
                });
              requests.push(url);
              return new Response(null, { status: 503 });
            }),
          );
          const view = render(<AnalyticsExportControls {...props} />);
          await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Create snapshot" }));
          });
          // The clock moves without running timers, as it does across a sleep.
          vi.setSystemTime(Math.max(start, start + lifetime + late));
          const expired = Date.now() >= start + lifetime;
          await act(async () => {
            fireEvent.click(screen.getByRole("link", { name: `Download ${format}` }));
          });
          expect(requests).toHaveLength(expired ? 0 : 1);
          expect(links()).toHaveLength(expired ? 0 : 2);
          view.unmount();
          vi.useRealTimers();
        },
      ),
      { numRuns: 25 },
    );
  });
});

describe("the export panel", () => {
  // Fix: 7bad3bff (#1067)
  it("stays between the left and right screen margins wherever its button is and whenever the window changes size, and moves only if it must", () => {
    const layout = fc.integer({ min: 320, max: 2_560 }).chain((viewport) =>
      fc.record({
        viewport: fc.constant(viewport),
        buttonRight: fc.oneof(
          fc.integer({ min: 40, max: 160 }),
          fc.integer({ min: 40, max: viewport }),
        ),
      }),
    );
    fc.assert(
      fc.property(fc.array(layout, { minLength: 1, maxLength: 4 }), (sizes) => {
        reset();
        let { viewport, buttonRight } = sizes[0];
        // The panel's width class: min(24rem, 100vw - 2rem), anchored to the button's right edge.
        const width = () => Math.min(384, viewport - 32);
        const rect = (node: HTMLElement) => {
          const moved = Number.parseFloat(node.style.translate || "0");
          return { left: buttonRight - width() + moved, right: buttonRight + moved } as DOMRect;
        };
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
          this: HTMLElement,
        ) {
          return rect(this);
        });
        vi.spyOn(document.documentElement, "clientWidth", "get").mockImplementation(() => viewport);
        const view = render(<AnalyticsExportMenu {...props} />);
        const toggle = screen.getByRole("button", { name: "Export" });
        fireEvent.click(toggle);
        const panel = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
        if (!panel) throw new Error("The panel is missing");
        // jsdom has no transitions. With one, a browser would measure the old width.
        expect(panel.classList).toContain("transition-none");
        for (const size of sizes) {
          ({ viewport, buttonRight } = size);
          fireEvent(window, new Event("resize"));
          const { left, right } = rect(panel);
          expect(left).toBeGreaterThanOrEqual(16);
          expect(right).toBeLessThanOrEqual(viewport - 16);
          if (buttonRight - width() >= 16 && buttonRight <= viewport - 16)
            expect(right).toBe(buttonRight);
        }
        view.unmount();
      }),
      { numRuns: 40 },
    );
  });
});

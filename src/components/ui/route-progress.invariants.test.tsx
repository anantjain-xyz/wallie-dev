// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  hasUsableRouteContent,
  RouteProgressProvider,
  useOptionalRouteProgress,
} from "./route-progress";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

type Region = { busy: boolean; marker: boolean; role: "region" | "status" };

const regions = fc.array(
  fc.record({
    busy: fc.boolean(),
    marker: fc.oneof({ weight: 5, arbitrary: fc.constant(false) }, fc.boolean()),
    role: fc.constantFrom("status" as const, "region" as const),
  }),
  { maxLength: 4 },
);

const regionElements = (list: readonly Region[]) =>
  list.map((region, index) => (
    <section
      aria-busy={region.busy}
      data-route-loading={region.marker ? "" : undefined}
      key={index}
      role={region.role}
    >
      Region {index}
    </section>
  ));

const step = fc.oneof(
  { weight: 2, arbitrary: fc.constant("commit a new URL" as const) },
  { weight: 2, arbitrary: fc.constant("commit the same URL" as const) },
  { weight: 3, arbitrary: fc.constant("show a skeleton" as const) },
  { weight: 2, arbitrary: fc.constant("show content" as const) },
  { weight: 1, arbitrary: fc.constant("wait 16 seconds" as const) },
);

describe("route progress invariants", () => {
  // Fix: 56699755 (#427)
  it("runs until a committed route shows content, and always stops then, for every order of events", () => {
    let entry = 0;
    fc.assert(
      fc.property(fc.array(step, { maxLength: 7 }), regions, (steps, active) => {
        window.history.replaceState({ entry: (entry += 1) }, "", "/start");
        cleanup();
        const navigation: { start?: (href?: string) => void } = {};
        function Capture() {
          navigation.start = useOptionalRouteProgress().startNavigation;
          return null;
        }
        const page = (skeleton: boolean) => (
          <RouteProgressProvider>
            <Capture />
            <main id="main-content">
              <h1>Page</h1>
              {skeleton ? <section aria-busy="true" data-route-loading="" role="status" /> : null}
              {regionElements(active.map((region) => ({ ...region, marker: false })))}
            </main>
          </RouteProgressProvider>
        );
        const view = render(page(false));
        act(() => navigation.start?.("/destination"));
        act(() => vi.advanceTimersByTime(200));

        const running = () => document.querySelector("[data-route-progress]") !== null;
        let [committed, skeleton, finished] = [false, false, false];
        expect(running()).toBe(true);

        for (const event of [...steps, "commit the same URL", "show content"] as const) {
          if (event === "commit a new URL") {
            window.history.pushState({ entry: (entry += 1) }, "", `/destination/${entry}`);
            committed = true;
          } else if (event === "commit the same URL") {
            window.history.replaceState({ entry: (entry += 1) }, "", window.location.href);
            committed = true;
          } else if (event === "show a skeleton" || event === "show content") {
            skeleton = event === "show a skeleton";
            view.rerender(page(skeleton));
          }
          act(() => vi.advanceTimersByTime(event === "wait 16 seconds" ? 16_000 : 50));
          finished ||= committed && !skeleton;
          expect({ event, running: running() }).toEqual({ event, running: !finished });
        }
        view.unmount();
      }),
      { numRuns: 40 },
    );
  });

  // Fix: b87bb1d1 (#429)
  it("counts a page as usable for every mix of busy regions unless one is a route skeleton", () => {
    fc.assert(
      fc.property(regions, (list) => {
        cleanup();
        const view = render(
          <main id="main-content">
            <h1>Page</h1>
            {regionElements(list)}
          </main>,
        );
        const usable = hasUsableRouteContent();
        view.unmount();
        expect(usable).toBe(!list.some((region) => region.marker));
      }),
      { numRuns: 100 },
    );
  });
});

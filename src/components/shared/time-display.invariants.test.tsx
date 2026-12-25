// @vitest-environment jsdom

import fc from "fast-check";
import { act, createElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { TimeDisplay } from "@/components/shared/time-display";
import { formatRelativeTimestamp } from "@/components/shared/time-format";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const zones = ["UTC", "America/Los_Angeles", "Asia/Kolkata", "Pacific/Kiritimati"];
const systemZone = process.env.TZ;
/** The component as loaded by a machine in each time zone. */
const inZone: Record<string, typeof TimeDisplay> = {};

function setZone(zone: string | undefined) {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
}

beforeAll(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const zone of zones) {
    vi.resetModules();
    setZone(zone);
    inZone[zone] = (await import("@/components/shared/time-display")).TimeDisplay;
  }
  setZone(systemZone);
});

afterAll(() => {
  setZone(systemZone);
  vi.unstubAllGlobals();
});

let root: Root | undefined;
let page: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const instant = fc.integer({ max: Date.UTC(2030, 0), min: Date.UTC(2020, 0) });
/** Ages around each change of unit, and any other age, future timestamps included. */
const age = fc.oneof(
  fc.integer({ max: 5 * MINUTE, min: -5 * MINUTE }),
  fc
    .tuple(
      fc.constantFrom(MINUTE, 60 * MINUTE, DAY, 2 * DAY),
      fc.integer({ max: 1500, min: -1500 }),
    )
    .map(([boundary, offset]) => boundary + offset),
  fc.integer({ max: 40 * DAY, min: 0 }),
);

describe("TimeDisplay", () => {
  // Fix: 1dbf9c7b (#263)
  it("renders first in the browser exactly what the server sent, whatever either machine's clock and time zone", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    fc.assert(
      fc.property(
        fc.record({
          active: fc.boolean(),
          absoluteStyle: fc.constantFrom("full", "short"),
          endAge: fc.option(age, { nil: null }),
          variant: fc.constantFrom("absolute", "relative", "elapsed"),
        }),
        instant,
        age,
        fc.integer({ max: 3 * DAY, min: -3 * DAY }),
        fc.shuffledSubarray(zones, { maxLength: 2, minLength: 2 }),
        ({ endAge, ...options }, serverNow, valueAge, skew, [serverZone, browserZone]) => {
          const props = {
            ...options,
            endValue: endAge === null ? null : new Date(serverNow - endAge).toISOString(),
            initialNow: new Date(serverNow).toISOString(),
            value: new Date(serverNow - valueAge).toISOString(),
          };
          vi.setSystemTime(serverNow);
          const html = renderToString(createElement(inZone[serverZone!]!, props));
          page = document.createElement("div");
          page.innerHTML = html;
          vi.setSystemTime(serverNow + skew);
          const mismatches: unknown[] = [];
          errors.mockClear();
          act(() => {
            root = hydrateRoot(page, createElement(inZone[browserZone!]!, props), {
              onRecoverableError: (error) => mismatches.push(String(error)),
            });
          });
          act(() => root!.unmount());
          root = undefined;
          // React reports differing text as recoverable and differing attributes on the console.
          expect([...mismatches, ...errors.mock.calls.map(([message]) => message)], html).toEqual(
            [],
          );
        },
      ),
      { numRuns: 150 },
    );
  });

  // Fix: 1dbf9c7b (#263)
  it("shows the relative label of the current moment for as long as it stays on the page", () => {
    const wait = fc.oneof(
      fc.integer({ max: 2 * MINUTE, min: 1 }),
      fc.constantFrom(MINUTE - 1, MINUTE, 60 * MINUTE, DAY),
      fc.integer({ max: 3 * DAY, min: MINUTE }),
    );
    fc.assert(
      fc.property(
        instant,
        age,
        fc.array(wait, { maxLength: 5, minLength: 1 }),
        (start, valueAge, waits) => {
          vi.setSystemTime(start);
          const value = new Date(start - valueAge).toISOString();
          page = document.createElement("div");
          const element = createElement(TimeDisplay, {
            initialNow: new Date(start).toISOString(),
            value,
            variant: "relative",
          });
          page.innerHTML = renderToString(element);
          act(() => {
            root = hydrateRoot(page, element);
          });
          for (const step of [...waits, DAY]) {
            act(() => vi.advanceTimersByTime(step));
            expect(page.textContent).toBe(formatRelativeTimestamp(value, Date.now()));
          }
          act(() => root!.unmount());
          root = undefined;
          expect(vi.getTimerCount()).toBe(0);
        },
      ),
      { numRuns: 40 },
    );
  });
});

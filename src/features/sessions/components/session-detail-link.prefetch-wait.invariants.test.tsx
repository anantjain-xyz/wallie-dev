// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_PAGE_DATA_SERVER_TIMING } from "@/lib/performance/session-prefetch";

import { SessionDetailLink } from "./session-detail-link";

const router = vi.hoisted(() => ({
  prefetch: vi.fn<(href: string, options?: { kind: string }) => void>(),
  push: vi.fn<(href: string) => void>(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
/** Next's link opens its own address on a click nobody prevented. */
vi.mock("next/link", () => ({
  default: ({
    href,
    onClick,
    prefetch,
    ...props
  }: ComponentProps<"a"> & { href: string; prefetch?: boolean }) => (
    <a
      {...props}
      data-prefetch={String(prefetch)}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) router.push(href);
        event.preventDefault();
      }}
    />
  ),
}));

class Resource {
  readonly decodedBodySize = 100;
  readonly responseStatus = 200;
  readonly transferSize = 100;
  constructor(
    readonly name: string,
    readonly startTime: number,
    readonly responseEnd: number,
    readonly serverTiming: { name: string }[],
  ) {}
}
type Listener = (list: { getEntries: () => Resource[] }) => void;
let resources: Resource[] = [];
let listeners = new Set<Listener>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("PerformanceResourceTiming", Resource);
  vi.stubGlobal(
    "PerformanceObserver",
    class {
      constructor(private readonly listener: Listener) {}
      disconnect() {
        listeners.delete(this.listener);
      }
      observe() {
        listeners.add(this.listener);
      }
    },
  );
  Object.assign(performance, { getEntriesByType: () => resources });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const href = "/w/acme/sessions/7";
/** When the responses of one full prefetch end: a burst whose last response carries the page. */
const responses = fc
  .tuple(
    fc.integer({ max: 3_000, min: 5 }),
    fc.array(fc.integer({ max: 75, min: 1 }), { maxLength: 3 }),
  )
  .map(([first, gaps]) => gaps.reduce((ends, gap) => [...ends, ends.at(-1)! + gap], [first]));

describe("a click on a session link", () => {
  // Fix: 53bd8a26 (#579)
  it("opens the page already being prefetched, once it has arrived or after two seconds, and never requests it again, for every click within 15 seconds", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("focus" as const, "hover" as const, "press" as const),
        responses,
        fc.oneof(
          { arbitrary: fc.integer({ max: 1_000, min: -2_600 }), weight: 3 },
          fc.constantFrom(-1, 0, 1),
          fc.integer({ max: 15_000, min: 1_000 }),
        ),
        async (gesture, ends, clickOffset) => {
          cleanup();
          router.prefetch.mockReset();
          router.push.mockReset();
          resources = [];
          listeners = new Set();
          render(<SessionDetailLink href={href}>Open</SessionDetailLink>);
          const link = screen.getByRole("link", { name: "Open" });
          const start = performance.now();
          if (gesture === "focus") fireEvent.focus(link);
          else if (gesture === "hover") fireEvent.pointerEnter(link, { pointerType: "mouse" });
          else fireEvent.pointerDown(link, { pointerType: "mouse" });
          expect(router.prefetch.mock.calls).toEqual([
            [expect.stringContaining(href), { kind: "full" }],
          ]);
          const prefetched = router.prefetch.mock.calls[0]![0];

          const arrival = ends.at(-1)!;
          for (const end of ends)
            setTimeout(() => {
              const entry = new Resource(
                `${location.origin}${prefetched}&_rsc=abc`,
                start,
                performance.now(),
                end === arrival ? [{ name: SESSION_PAGE_DATA_SERVER_TIMING }] : [],
              );
              resources.push(entry);
              for (const listener of [...listeners]) listener({ getEntries: () => [entry] });
            }, end);
          const click = Math.min(15_000, Math.max(0, arrival + clickOffset));
          const opened: number[] = [];
          router.push.mockImplementation(() => void opened.push(performance.now() - start));
          setTimeout(() => fireEvent.click(link), click);
          await vi.advanceTimersByTimeAsync(arrival + click + 3_000);

          expect(router.push.mock.calls).toEqual([[prefetched]]);
          const due = Math.max(click, Math.min(arrival, click + 2_000));
          expect(opened[0]).toBeGreaterThanOrEqual(due);
          expect(opened[0]).toBeLessThanOrEqual(due + 100);
          expect(router.prefetch).toHaveBeenCalledOnce();
        },
      ),
      { numRuns: 60 },
    );
  });
});

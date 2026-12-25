// @vitest-environment jsdom

import fc from "fast-check";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { jsxSites, loadStylesheet, type Stylesheet } from "@/app/stylesheet.fixtures";
import { pipelineLayout } from "@/features/pipeline/layout";

import { Database, openBoard, stagesOf } from "./pipeline-board.fixtures";

vi.mock("next/navigation", () => {
  const router = { prefetch: vi.fn(), refresh: vi.fn(), replace: vi.fn() };
  return { useRouter: () => router, useSearchParams: () => null };
});
vi.mock("@/lib/supabase/browser", () => ({ createSupabaseBrowserClient: vi.fn() }));
vi.mock("@/lib/supabase/realtime-subscription", () => ({
  subscribeAuthenticatedChannel: (
    _client: unknown,
    channel: { subscribe: (onStatus: unknown) => void },
    onStatus: unknown,
  ) => {
    channel.subscribe(onStatus);
    return () => undefined;
  },
}));

let styles: Stylesheet;
beforeAll(async () => {
  const lists = [
    ...Object.values(pipelineLayout),
    ...jsxSites().flatMap(({ classVariants }) => classVariants),
  ];
  styles = await loadStylesheet(new Set(lists.flatMap((list) => list.split(/\s+/))));
}, 60_000);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("pipeline board", () => {
  // Fix: 23ac211f (#285)
  it("lets a keyboard scroll the lanes, and names what scrolls them, on every screen where the board has its own scrollbars", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .array(fc.nat({ max: 5 }), { maxLength: 6, minLength: 1 })
          .filter((counts) => counts.some(Boolean)),
        fc.array(
          fc.record({
            height: fc.integer({ max: 1400, min: 320 }),
            width: fc.integer({ max: 1920, min: 280 }),
          }),
          { minLength: 8, size: "max", maxLength: 12 },
        ),
        async (counts, screens) => {
          const stages = stagesOf(counts.length);
          const board = await openBoard(new Database(stages, 3, counts).snapshot());
          const lanes = document.querySelector(".pipeline-board")!;
          let scrolled = 0;
          for (const screen of [...screens, { height: 900, width: 1440 }]) {
            for (let element = lanes.parentElement; element; element = element.parentElement) {
              const overflow = styles.value(
                element,
                ["overflow", "overflow-x", "overflow-y"],
                screen,
              );
              if (!/auto|scroll/.test(overflow ?? "")) continue;
              scrolled += 1;
              const label = `${JSON.stringify(screen)} ${element.className}`;
              expect(element.tabIndex, label).toBe(0);
              expect(element.getAttribute("role"), label).toBeTruthy();
              expect(element.getAttribute("aria-label")?.trim(), label).toBeTruthy();
            }
          }
          expect(scrolled).toBeGreaterThan(0);
          await board.close();
        },
      ),
      { numRuns: 10 },
    );
  });
});

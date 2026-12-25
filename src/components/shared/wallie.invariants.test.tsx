// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The browser, as far as Wallie's frame loop sees it. */
function stubBrowser(reducedBySystem: boolean) {
  const listeners = new Set<() => void>();
  let frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  let now = 0;
  let report: (entries: { isIntersecting: boolean; target: Element }[]) => void = () => {};
  const system = { reduced: reducedBySystem };
  vi.stubGlobal("matchMedia", () => ({
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    get matches() {
      return system.reduced;
    },
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set((nextFrame += 1), callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof report) {
        report = callback;
      }
      observe() {}
      unobserve() {}
    },
  );
  return {
    frame() {
      const due = frames;
      frames = new Map();
      now += 16;
      due.forEach((callback) => callback(now));
    },
    isAnimating: () => frames.size > 0,
    setOnScreen: (target: Element, isIntersecting: boolean) => report([{ isIntersecting, target }]),
    setSystem(reduced: boolean) {
      if (system.reduced === reduced) return;
      system.reduced = reduced;
      listeners.forEach((listener) => listener());
    },
  };
}

function setAppReduced(reduced: boolean) {
  if (reduced) document.documentElement.dataset.reducedMotion = "reduce";
  else delete document.documentElement.dataset.reducedMotion;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setAppReduced(false);
});

describe("Wallie", () => {
  // Fix: 5debaf83 (#1177)
  it("animates exactly while one is on screen and neither the system nor the app reduces motion, through every change of either setting", async () => {
    const step = fc.record({
      kind: fc.oneof(
        { arbitrary: fc.constantFrom("system", "app"), weight: 3 },
        { arbitrary: fc.constant("on screen"), weight: 1 },
      ),
      value: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.boolean(),
        fc.array(step, { maxLength: 6 }),
        async (systemReduced, appReduced, changes) => {
          // The loop is shared by the page, so every run needs a page that has not seen Wallie.
          vi.resetModules();
          const browser = stubBrowser(systemReduced);
          setAppReduced(appReduced);
          const { Wallie } = await import("@/components/shared/wallie");
          const { container } = render(<Wallie mood="working" />);
          const state = { app: appReduced, "on screen": true, system: systemReduced };
          // End with motion allowed again on both sides, however it began.
          const last = [
            { kind: "on screen", value: true },
            { kind: "system", value: false },
            { kind: "app", value: false },
          ];
          for (const { kind, value } of [{ kind: "", value: true }, ...changes, ...last]) {
            if (kind) state[kind as keyof typeof state] = value;
            await act(async () => {
              if (kind === "system") browser.setSystem(value);
              if (kind === "app") setAppReduced(value);
              if (kind === "on screen") browser.setOnScreen(container.querySelector("svg")!, value);
            });
            act(() => browser.frame());
            expect(browser.isAnimating(), JSON.stringify({ after: kind, state })).toBe(
              state["on screen"] && !state.system && !state.app,
            );
          }
          cleanup();
          expect(browser.isAnimating()).toBe(false);
        },
      ),
      { numRuns: 30 },
    );
  });
});

// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { loadStylesheet, toPixels, type Stylesheet } from "@/app/stylesheet.fixtures";
import { ViewportCoordinator } from "@/components/ui/viewport-coordinator";

let styles: Stylesheet;
beforeAll(async () => {
  styles = await loadStylesheet();
}, 60_000);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** What is left of the page above a software keyboard, after any scroll of the visual viewport. */
const viewports = fc
  .record({
    height: fc.integer({ max: 1000, min: 480 }),
    inset: fc.integer({ max: 60, min: 0 }),
    keyboard: fc.oneof({ arbitrary: fc.integer({ max: 330, min: 0 }), weight: 3 }, fc.constant(0)),
    scrolled: fc.double({ max: 1, min: 0, noNaN: true }),
    width: fc.oneof(fc.integer({ max: 639, min: 280 }), fc.integer({ max: 1600, min: 640 })),
  })
  .map(({ height, inset, keyboard, scrolled, width }) => {
    const visible = Math.max(180, height - keyboard);
    return {
      screen: { height, safeArea: { bottom: inset, left: 0, right: 0, top: inset }, width },
      visible: { height: visible, offsetTop: Math.round((height - visible) * scrolled) },
    };
  });

/** Where the tallest box the rules allow starts and ends, down from the top of the page. */
function tallestBox(className: string, screen: Parameters<typeof toPixels>[1]) {
  const element = document.createElement("div");
  element.className = className;
  document.body.append(element);
  // The coordinator's own rule carries the measured values; the compiled stylesheet has defaults.
  for (const name of ["height", "offset-top", "bottom-offset"].map(
    (part) => `--wallie-visual-viewport-${part}`,
  ))
    element.style.setProperty(name, getComputedStyle(element).getPropertyValue(name));
  const pixels = (prop: string) => {
    const value = styles.value(element, prop, screen);
    if (value === null || value === "auto") return null;
    return toPixels(value, screen, { percentOf: screen.height });
  };
  const bottom = pixels("bottom");
  const top = pixels("top");
  const limit = pixels("max-height")!;
  const shift = /,\s*-50%\)$/.test(styles.value(element, "transform", screen) ?? "") ? 0.5 : 0;
  element.remove();
  if (top !== null && bottom !== null) return { end: screen.height! - bottom, limit, start: top };
  const start = top === null ? screen.height! - bottom! - limit : top - limit * shift;
  return { end: start + limit, limit, start };
}

describe("ViewportCoordinator", () => {
  // Fix: 1673699c (#262)
  it.each([
    ["centred dialogs", "ui-dialog-content"],
    ["dialogs that dock as a sheet on phones", "ui-dialog-content ui-dialog-sheet"],
    ["toasts", "ui-toast-viewport"],
  ])("keeps %s inside what the keyboard leaves visible, however tall their content", (_, name) => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    fc.assert(
      fc.property(viewports, fc.constantFrom("resize", "scroll"), ({ screen, visible }, event) => {
        const viewport = Object.assign(new EventTarget(), {
          height: screen.height,
          offsetTop: 0,
        });
        vi.stubGlobal("visualViewport", viewport);
        vi.stubGlobal("innerHeight", screen.height);
        const view = render(<ViewportCoordinator />);
        try {
          Object.assign(viewport, visible);
          viewport.dispatchEvent(new Event(event));
          const box = tallestBox(name, screen);
          const end = visible.offsetTop + visible.height;
          expect(box.start).toBeGreaterThanOrEqual(visible.offsetTop);
          expect(box.end).toBeLessThanOrEqual(end);
          expect(box.limit).toBeLessThanOrEqual(box.end - box.start + 1e-6);
        } finally {
          view.unmount();
        }
      }),
      { numRuns: 60 },
    );
  });
});

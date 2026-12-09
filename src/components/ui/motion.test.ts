// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MOTION_DURATION,
  MOTION_EASING,
  MOTION_SPRING,
  springEasing,
  subscribeToMotionPreference,
} from "@/components/ui/motion";

const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

function token(name: string, source = css) {
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(source);
  if (!match?.[1]) throw new Error(`Missing --${name}`);
  return match[1].replace(/\s+/g, " ").trim();
}

describe("motion tokens", () => {
  it("declares the same durations and easings in CSS and TypeScript", () => {
    for (const [name, ms] of Object.entries(MOTION_DURATION)) {
      expect(token(`motion-duration-${name}`)).toBe(`${ms}ms`);
    }
    for (const [name, easing] of Object.entries(MOTION_EASING)) {
      expect(token(`motion-ease-${name}`)).toBe(easing);
    }
  });

  it("pairs the CSS spring easing with the snappy spring's settle time", () => {
    const spring = springEasing(MOTION_SPRING.snappy);
    const supported = css.slice(css.indexOf("@supports (animation-timing-function: linear(0, 1))"));
    expect(token("motion-ease-spring", supported).replace(/\( /, "(").replace(/ \)/, ")")).toBe(
      spring.easing,
    );
    expect(token("motion-duration-spring")).toBe(`${spring.duration}ms`);
  });

  it("samples a spring that starts at rest, overshoots a little and ends exactly on target", () => {
    const { easing, duration } = springEasing(MOTION_SPRING.snappy);
    const stops = easing.slice("linear(".length, -1).split(", ").map(Number);
    expect(stops[0]).toBe(0);
    expect(stops.at(-1)).toBe(1);
    expect(Math.max(...stops)).toBeGreaterThan(1);
    expect(Math.max(...stops)).toBeLessThan(1.1);
    expect(duration).toBeGreaterThan(MOTION_DURATION.slow);
    expect(duration).toBeLessThan(600);
  });

  it("routes overlay motion through the tokens", () => {
    expect(token("overlay-motion-duration")).toBe("var(--motion-duration-base)");
    expect(token("overlay-exit-duration")).toBe("var(--motion-duration-fast)");
  });
});

describe("overlay exits", () => {
  it.each([
    [".ui-overlay-backdrop", "wallie-overlay-fade-out"],
    [".ui-dialog-content", "wallie-dialog-exit"],
    [".ui-nav-sheet-content", "wallie-nav-sheet-exit"],
    [".ui-toast", "wallie-toast-exit"],
  ])("animates a closing %s out with the exit tokens", (selector, keyframes) => {
    const rule = new RegExp(
      `${selector.replace(".", "\\.")}\\[data-state="closed"\\] \\{\\s*animation: ${keyframes} var\\(--overlay-exit-duration\\) var\\(--overlay-exit-easing\\)\\s+forwards;`,
    );
    expect(css).toMatch(rule);
    expect(css).toContain(`@keyframes ${keyframes} {`);
  });

  it("gives menus, tooltips and phone sheets their own exits", () => {
    expect(css).toMatch(
      /:is\(\.ui-menu-content, \.ui-tooltip-content\)\[data-state="closed"\] \{\s*animation: wallie-popover-exit/,
    );
    expect(css).toMatch(
      /\.ui-dialog-sheet\[data-state="closed"\],\s*\.ui-menu-sheet\[data-state="closed"\]/,
    );
    expect(css).toContain("@keyframes wallie-sheet-exit {");
  });
});

describe("subscribeToMotionPreference", () => {
  afterEach(() => {
    delete document.documentElement.dataset.reducedMotion;
    vi.unstubAllGlobals();
  });

  it("reports changes to the app override and the system query until unsubscribed", async () => {
    let systemListener: (() => void) | null = null;
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({
        matches: false,
        addEventListener: (_: string, listener: () => void) => (systemListener = listener),
        removeEventListener: () => (systemListener = null),
      })),
    );
    const onChange = vi.fn();
    const unsubscribe = subscribeToMotionPreference(onChange);

    document.documentElement.dataset.reducedMotion = "reduce";
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(1);

    (systemListener as (() => void) | null)?.();
    expect(onChange).toHaveBeenCalledTimes(2);

    unsubscribe();
    delete document.documentElement.dataset.reducedMotion;
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(systemListener).toBeNull();
  });
});

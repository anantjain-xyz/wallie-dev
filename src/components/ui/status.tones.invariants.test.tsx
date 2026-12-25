// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { loadStylesheet } from "@/app/stylesheet.fixtures";
import { Status, STATUS_VALUES } from "@/components/ui/status";

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
});

/** One status for each of success, warning, danger, neutral and in progress. */
const TONE_EXAMPLES = ["healthy", "needs_attention", "blocked", "not_started", "in_progress"];

describe("status badge tones", () => {
  // Fix: c41838bb (#96), 598544d9 (#118)
  it.each(["light", "dark"])(
    "give any two of success, warning, danger, neutral and in-progress a different text color and background in the %s theme",
    async (theme) => {
      document.documentElement.dataset.theme = theme;
      const { container } = render(
        <>
          {STATUS_VALUES.map((value) => (
            <Status compact key={value} value={value} />
          ))}
        </>,
      );
      const badges = [...container.querySelectorAll<HTMLElement>("[data-tone]")];
      const css = await loadStylesheet(badges.flatMap(({ classList }) => [...classList]));
      const paint = (badge: Element, prop: string) => css.value(badge, prop, { width: 1024 });
      const tones = TONE_EXAMPLES.map(
        (value) => badges.find(({ dataset }) => dataset.status === value)!,
      );
      expect(new Set(tones.map(({ dataset }) => dataset.tone)).size).toBe(tones.length);
      // Every other status looks like the tone it claims.
      for (const badge of badges)
        for (const tone of tones)
          for (const prop of ["color", "background-color"]) {
            const pair = `${badge.dataset.status} and ${tone.dataset.status}: ${prop}`;
            const kinds = [badge, tone].map(
              ({ dataset }) =>
                ({ attention: "progress", subdued: "neutral" })[dataset.tone!] ?? dataset.tone,
            );
            if (kinds[0] === kinds[1]) expect(paint(badge, prop), pair).toBe(paint(tone, prop));
            else expect(paint(badge, prop), pair).not.toBe(paint(tone, prop));
          }
    },
  );
});

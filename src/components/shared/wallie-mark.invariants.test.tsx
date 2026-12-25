// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { loadStylesheet } from "@/app/stylesheet.fixtures";

import { WallieMark } from "./wallie-mark";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-theme");
});

const screen = { height: 800, width: 1280 };
const paints = (shape: Element) =>
  ["fill", "stroke"].flatMap((name) => shape.getAttribute(name) ?? []);

describe("the Wallie mark", () => {
  // Fix: 821e34b0 (#226)
  it("has no tile behind it: no rectangle covers the canvas above or below the head, no bitmap is in it, and every colour in it follows the theme", async () => {
    const sheet = await loadStylesheet();
    const { container } = render(<WallieMark />);
    const mark = container.querySelector("svg")!;
    const [, , width, height] = mark.getAttribute("viewBox")!.split(" ").map(Number) as number[];
    const shapes = [...mark.querySelectorAll("*")];
    expect(shapes.length).toBeGreaterThan(3);
    // The old logo was a bitmap with the tile in its pixels.
    expect(mark.querySelectorAll("image, foreignObject")).toHaveLength(0);

    const number = (shape: Element, name: string) => Number(shape.getAttribute(name) ?? 0);
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 0.15, noNaN: true }),
        fc.boolean(),
        (across, down, top) => {
          const x = across * width!;
          const y = (top ? down : 1 - down) * height!;
          const over = shapes.filter(
            (shape) =>
              shape.localName === "rect" &&
              x >= number(shape, "x") &&
              x <= number(shape, "x") + number(shape, "width") &&
              y >= number(shape, "y") &&
              y <= number(shape, "y") + number(shape, "height"),
          );
          expect(over.map((shape) => shape.outerHTML)).toEqual([]);
        },
      ),
    );

    const themed = (paint: string) => {
      if (paint === "currentColor") return true;
      const [light, dark] = ["light", "dark"].map((theme) => {
        document.documentElement.dataset.theme = theme;
        return sheet.substitute(paint, mark, screen);
      });
      return light !== dark;
    };
    expect(shapes.flatMap(paints).filter((paint) => !themed(paint))).toEqual([]);
    expect(mark.outerHTML).not.toContain("style=");
  });
});

describe("dark: utilities", () => {
  // Fix: 821e34b0 (#226)
  it("apply exactly to what is inside, or is, an element in the dark theme, whatever the system prefers", async () => {
    const { rules } = await loadStylesheet(["dark:invert"]);
    const inverting = rules.filter(({ selector }) => selector.includes("dark\\:invert"));
    expect(inverting.length).toBeGreaterThan(0);
    const theme = fc.constantFrom("dark", "light", null);
    fc.assert(
      fc.property(fc.array(theme, { minLength: 1, maxLength: 4 }), (themes) => {
        // One element inside the other, from the page root to the logo.
        const chain = themes.map((value) => {
          const element = document.createElement("div");
          if (value) element.dataset.theme = value;
          return element;
        });
        chain.reduce((outer, inner) => (outer.append(inner), inner));
        const logo = chain.at(-1)!;
        logo.className = "dark:invert";
        // Rules that depend on the system setting do not follow the app's own theme.
        const applies = inverting.some(
          ({ conditions, selector }) =>
            !conditions.some((condition) => condition.includes("prefers-color-scheme")) &&
            logo.matches(selector),
        );
        expect(applies).toBe(themes.includes("dark"));
      }),
    );
  });
});

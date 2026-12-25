import { readFileSync } from "node:fs";
import { relative } from "node:path";

import { expect, it } from "vitest";

import { sourceFiles, sourceRoot } from "./stylesheet.fixtures";

/** Files that still draw an icon with such a character. */
const KNOWN = ["components/landing/landing-page.tsx: ↗"];

// Fix: f6ede2f3 (#1086)
it("no component draws an icon with a character that phones can show as an emoji, except one known arrow", () => {
  const glyphs = sourceFiles(/\.tsx$/).flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(/\p{Extended_Pictographic}/gu)].map(
      ([glyph]) => `${relative(sourceRoot, path)}: ${glyph}`,
    ),
  );
  expect(glyphs).toEqual(KNOWN);
});

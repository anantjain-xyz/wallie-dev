import { readFileSync } from "node:fs";
import { relative } from "node:path";

import { expect, it } from "vitest";

import { sourceFiles, sourceRoot } from "./stylesheet.fixtures";

/** Files that still draw such a character: an arrow, and the picture that marks an image link. */
const KNOWN = [
  "components/landing/landing-page.tsx: ↗",
  "components/shared/markdown-content.server.ts: 🖼",
  "components/shared/markdown-content.server.ts: 🖼",
];

// Fix: f6ede2f3 (#1086)
it("no component draws an icon with a character that phones can show as an emoji, except the known ones", () => {
  const glyphs = sourceFiles(/\.tsx?$/).flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(/\p{Extended_Pictographic}/gu)].map(
      ([glyph]) => `${relative(sourceRoot, path)}: ${glyph}`,
    ),
  );
  expect(glyphs).toEqual(KNOWN);
});

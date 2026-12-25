import { readFileSync } from "node:fs";
import { relative } from "node:path";

import { expect, it } from "vitest";

import { sourceFiles, sourceRoot } from "./stylesheet.fixtures";

/** Hidden text that still starts with punctuation, and why. */
const KNOWN: Record<string, string> = {
  "components/insights/marks.tsx": "separates a value from the previous period's",
  "components/ui/disclosure.tsx": "separates a summary from its meta",
  "features/bots/bot-chat-view.tsx": "separates a visible note from its explanation",
};

// The rule of fe83e230 (#1200). `sr-only` takes text out of the line, so browsers put a space
// before it in the accessible name: "Details" and ": Robo" are read as "Details : Robo".
it("no visually hidden text continues the visible text before it with punctuation, except three known separators", () => {
  const hidden = sourceFiles(/\.tsx$/).flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(/className="sr-only"[^>]*>\s*([^<\s])/g)].map(
      ([, first]) => ({ file: relative(sourceRoot, path), first: first! }),
    ),
  );
  expect(hidden.length).toBeGreaterThan(50);
  expect(hidden.filter(({ first }) => /[:;,.!?)]/.test(first)).map(({ file }) => file)).toEqual(
    Object.keys(KNOWN),
  );
});

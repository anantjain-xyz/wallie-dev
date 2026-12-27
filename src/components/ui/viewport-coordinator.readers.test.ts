import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import {
  loadStylesheet,
  sourceFiles,
  sourceRoot,
  splitTopLevel,
  type Rule,
} from "@/app/stylesheet.fixtures";
import { VISUAL_VIEWPORT_CSS, VISUAL_VIEWPORT_READERS } from "@/components/ui/viewport-coordinator";

const PREFIX = "--wallie-visual-viewport-";
const simpleReaders = VISUAL_VIEWPORT_READERS.filter((reader) => !reader.includes(" "));

/** The alternatives for the element a selector styles, without what `:not()` rules out. */
function subjects(selector: string): string[] {
  const subject = splitTopLevel(selector.replace(/\s*([>+~])\s*/g, "$1"), /[\s>+~]/).at(-1)!;
  const any = subject.match(/^:is\(([^()]*(?:\([^()]*\)[^()]*)*)\)/);
  return any ? splitTopLevel(any[1]!, /,/).flatMap(subjects) : [subject];
}

function isCovered(selector: string): boolean {
  if (VISUAL_VIEWPORT_READERS.includes(selector)) return true;
  return subjects(selector).every((subject) => {
    const own = subject.replace(/:not\(.*$/, "");
    return simpleReaders.some((reader) => {
      const at = own.indexOf(reader);
      return at >= 0 && !/^[\w-]/.test(own.slice(at + reader.length));
    });
  });
}

function uncovered(rules: readonly Rule[]) {
  return rules
    .filter((rule) => rule.declarations.some(({ value }) => value.includes(PREFIX)))
    .map((rule) => rule.selector)
    .filter((selector) => !isCovered(selector));
}

describe("elements that read the visual viewport", () => {
  it("are all covered by the rule that carries the values", async () => {
    const files = sourceFiles(/\.css$/).filter((file) => !file.endsWith("globals.css"));
    const { rules } = await loadStylesheet(
      [],
      files.map((file) => readFileSync(file, "utf8")).join("\n"),
    );
    expect(rules.filter((rule) => JSON.stringify(rule).includes(PREFIX)).length).toBeGreaterThan(9);
    expect(uncovered(rules)).toEqual([]);

    const forgotten = await loadStylesheet(
      [],
      `.ui-new-sheet, .ui-dialog-sheet-extra, .ui-dialog-sheet .row, a:not(.ui-dialog-sheet) {
        bottom: var(${PREFIX}bottom-offset);
      }`,
    );
    expect(uncovered(forgotten.rules)).toHaveLength(4);
  });

  it("read them from a stylesheet or a class, never from an inline style or a script", () => {
    const readers = sourceFiles(/\.tsx?$/)
      .filter((file) => !file.endsWith("viewport-coordinator.tsx"))
      .flatMap((file) =>
        [...readFileSync(file, "utf8").matchAll(/.*--wallie-visual-viewport-.*/g)].map(
          ([line]) => ({ file: relative(sourceRoot, file), line }),
        ),
      );
    expect(readers.length).toBeGreaterThan(0);
    expect(
      readers.filter(({ line }) => !/[\w:]-\[[^\s"]*--wallie-visual-viewport-[^\s"]*\]/.test(line)),
    ).toEqual([]);
  });

  // An inherited value restyles every element of the page on each step of a phone keyboard.
  it("are the only elements a change restyles: neither the values nor copies of them inherit", () => {
    const css = sourceFiles(/\.css$/)
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    const names = new Set([
      ...[...VISUAL_VIEWPORT_CSS.matchAll(/(--wallie-visual-viewport-[\w-]+):/g)].map(([, n]) => n),
      ...[...css.matchAll(/(--[\w-]+):[^;{}]*var\(--wallie-visual-viewport-/g)].map(([, n]) => n),
    ]);
    expect(names.size).toBeGreaterThanOrEqual(3);
    for (const name of names)
      expect(css).toMatch(new RegExp(`@property ${name} \\{[^}]*inherits: false;`));

    const used = [...css.matchAll(/var\((--wallie-visual-viewport-[\w-]+)/g)].map(([, n]) => n);
    expect(used.filter((name) => !names.has(name))).toEqual([]);
  });
});

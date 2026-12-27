import { readFileSync } from "node:fs";
import { basename, relative } from "node:path";

import { describe, expect, it } from "vitest";

import {
  jsxSites,
  loadStylesheet,
  sourceFiles,
  sourceRoot,
  splitTopLevel,
  type Rule,
} from "@/app/stylesheet.fixtures";
import { VISUAL_VIEWPORT_CSS, VISUAL_VIEWPORT_READERS } from "@/components/ui/viewport-coordinator";

const PREFIX = "--wallie-visual-viewport-";
const UTILITY = /[^\s"'`]*--wallie-visual-viewport-[^\s"'`]*/g;
const simpleReaders = VISUAL_VIEWPORT_READERS.filter((reader) => !reader.includes(" "));

/** The alternatives for the element a selector styles, without what `:not()` rules out. */
function subjects(selector: string): string[] {
  const subject = splitTopLevel(selector.replace(/\s*([>+~])\s*/g, "$1"), /[\s>+~]/).at(-1)!;
  const any = subject.match(/^:is\(([^()]*(?:\([^()]*\)[^()]*)*)\)/);
  return any ? splitTopLevel(any[1]!, /,/).flatMap(subjects) : [subject];
}

/** The subject without what `:not()` rules out, if it has that whole class or attribute. */
function isElement(subject: string, reader: string): boolean {
  const own = subject.replace(/:not\(.*$/, "");
  const at = own.indexOf(reader);
  return at >= 0 && !/^[\w-]/.test(own.slice(at + reader.length));
}

function isCovered(selector: string): boolean {
  if (VISUAL_VIEWPORT_READERS.includes(selector)) return true;
  // The class of a Tailwind utility that reads a value, as the last reader matches it.
  const plain = selector.replace(/\.(?:\\.|[\w-])+/g, (name) =>
    name.includes(PREFIX) ? VISUAL_VIEWPORT_READERS.at(-1)! : name,
  );
  return subjects(plain).every((subject) =>
    simpleReaders.some((reader) => isElement(subject, reader)),
  );
}

const reads = (rule: Rule, name: string) =>
  rule.declarations.some(({ value }) => value.includes(`var(${name}`));

/** Custom properties of our own that are computed from a viewport value, with their rules. */
function copies(rules: readonly Rule[]) {
  const found = new Map<string, Rule[]>();
  function collect(source: string) {
    for (const rule of rules)
      for (const { prop, value } of rule.declarations) {
        if (!prop.startsWith("--") || !value.includes(`var(${source}`)) continue;
        const known = found.get(prop);
        if (!known) found.set(prop, [rule]);
        else if (!known.includes(rule)) known.push(rule);
        if (!known) collect(prop);
      }
  }
  collect(PREFIX);
  return found;
}

/** Selectors that read a viewport value, or a copy of one, on an element that does not have it. */
function uncovered(rules: readonly Rule[]) {
  const missing = rules.filter(
    (rule) => reads(rule, PREFIX) && (rule.pseudo !== "" || !isCovered(rule.selector)),
  );
  for (const [name, setters] of copies(rules)) {
    const owners = setters.flatMap(({ selector }) =>
      subjects(selector).map((subject) => subject.replace(/:where\(.*$/, "")),
    );
    missing.push(
      ...rules.filter(
        (rule) =>
          reads(rule, name) &&
          (rule.pseudo !== "" ||
            !subjects(rule.selector).every((subject) =>
              owners.some((owner) => isElement(subject, owner)),
            )),
      ),
    );
  }
  return missing.map(({ pseudo, selector }) => selector + pseudo);
}

async function moduleRules(extraCss = "") {
  const files = sourceFiles(/\.module\.css$/).map((file) => readFileSync(file, "utf8"));
  return (await loadStylesheet([], files.join("\n") + extraCss)).rules;
}

async function utilityRules(classNames: string[]) {
  const { rules } = await loadStylesheet(classNames);
  return rules.filter(({ selector }) => selector.includes(`\\(${PREFIX}`));
}

describe("elements that read the visual viewport", () => {
  it("are all covered by the rule that carries the values", async () => {
    const rules = await moduleRules();
    expect(rules.filter((rule) => reads(rule, PREFIX)).length).toBeGreaterThan(9);
    expect(uncovered(rules)).toEqual([]);

    const forgotten = await moduleRules(
      `.ui-new-sheet, .ui-dialog-sheet-extra, .ui-dialog-sheet .row, a:not(.ui-dialog-sheet),
      .ui-toast-viewport::after {
        bottom: var(${PREFIX}bottom-offset);
      }
      .new-action, .panel::before {
        bottom: var(--comments-sheet-bottom);
      }`,
    );
    expect(uncovered(forgotten)).toHaveLength(7);
  });

  it("are the elements that carry the class, not a child or pseudo-element of theirs", async () => {
    const classNames = sourceFiles(/\.tsx?$/)
      .filter((file) => !file.endsWith("viewport-coordinator.tsx"))
      .flatMap((file) => readFileSync(file, "utf8").match(UTILITY) ?? []);
    const rules = await utilityRules(classNames);
    expect(rules.length).toBeGreaterThanOrEqual(new Set(classNames).size);
    expect(uncovered(rules)).toEqual([]);

    const height = `max-h-[calc(var(${PREFIX}height)-15rem)]`;
    const forgotten = await utilityRules([`[&>div]:${height}`, `*:${height}`, `after:${height}`]);
    expect(uncovered(forgotten)).toHaveLength(3);
  });

  it("have the attribute that their CSS module asks for", () => {
    for (const path of sourceFiles(/\.css$/)) {
      const css = readFileSync(path, "utf8");
      const asks = [...css.matchAll(/\.([\w-]+):where\(\[data-visual-viewport\]\)/g)];
      // The form above is the only one in use, so this test sees every class that asks.
      expect(css.split("[data-visual-viewport]")).toHaveLength(asks.length + 1);
      if (asks.length === 0) continue;

      const users = sourceFiles(/\.tsx$/).flatMap((file) => {
        const imported = new RegExp(`import (\\w+) from "[^"]*/${basename(path)}"`);
        const styles = readFileSync(file, "utf8").match(imported)?.[1];
        if (!styles) return [];
        return jsxSites([file]).map((site) => ({
          ...site,
          uses: (className: string | undefined) =>
            new RegExp(`\\b${styles}\\.${className}\\b`).test(site.expression("className") ?? ""),
        }));
      });
      for (const [, className] of asks) {
        const elements = users.filter(({ uses }) => uses(className));
        expect(elements.length, className).toBeGreaterThan(0);
        expect(
          elements
            .filter(({ attributes }) => !attributes.includes("data-visual-viewport"))
            .map(({ file, line }) => `${file}:${line} .${className}`),
        ).toEqual([]);
      }
    }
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
  it("are the only elements a change restyles: neither the values nor copies of them inherit", async () => {
    const css = sourceFiles(/\.css$/)
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    const values = [...VISUAL_VIEWPORT_CSS.matchAll(/(--wallie-visual-viewport-[\w-]+):/g)].map(
      ([, name]) => name!,
    );
    const copied = [...copies(await moduleRules()).keys()];
    expect(values).toHaveLength(3);
    for (const name of [...values, ...copied])
      expect(css).toMatch(new RegExp(`@property ${name} \\{[^}]*inherits: false;`));

    const used = [...css.matchAll(/var\((--wallie-visual-viewport-[\w-]+)/g)].map(([, n]) => n!);
    expect(used.filter((name) => !values.includes(name))).toEqual([]);

    // Copies stay in the stylesheet that sets them, where the first test follows them.
    const scripts = sourceFiles(/\.tsx?$/).map((file) => readFileSync(file, "utf8"));
    expect(copied.filter((name) => scripts.some((text) => text.includes(name)))).toEqual([]);
  });
});

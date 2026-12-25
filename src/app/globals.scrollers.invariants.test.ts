// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

import {
  jsxSites,
  loadStylesheet,
  sourceRoot,
  type JsxSite,
  type Screen,
  type Stylesheet,
} from "./stylesheet.fixtures";

type Nested = JsxSite & { parent: Nested | null };

const SCREENS: Screen[] = [390, 700, 1280].map((width) => ({ width }));

/** Wrappers that still let hidden text out, and what that does. Remove a row once it is positioned. */
const KNOWN: [site: string, effect: string][] = [
  ["features/settings/bot-spend-table.tsx <div>", "none: the text is the table's caption"],
  ["features/wallie/runs-list-filters.tsx <div>", "four applied filters can widen a 390px page"],
];

/** The JSX elements of one file, each with the element it is written inside. */
function nest(file: string, sites: JsxSite[]): Nested[] {
  const text = readFileSync(join(sourceRoot, file), "utf8");
  const elements: Nested[] = [];
  const visit = (node: ts.Node, parent: Nested | null) => {
    if (ts.isJsxElement(node)) {
      const index = elements.length;
      visit(node.openingElement, parent);
      node.children.forEach((child) => visit(child, elements[index]!));
      return;
    }
    let inside = parent;
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const site = sites[elements.length];
      if (site?.tag !== node.tagName.getText()) throw new Error(`${file}: elements out of step`);
      inside = { ...site, parent };
      elements.push(inside);
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), null);
  return elements;
}

describe("sideways scrollers", () => {
  let elements: Nested[];
  let styles: Stylesheet;

  beforeAll(async () => {
    const files = new Map<string, JsxSite[]>();
    for (const site of jsxSites()) files.set(site.file, [...(files.get(site.file) ?? []), site]);
    elements = [...files].flatMap(([file, sites]) => nest(file, sites));
    styles = await loadStylesheet(
      new Set(elements.flatMap((site) => site.classVariants.join(" ").split(/\s+/))),
    );
  }, 60_000);

  const computed = new Map<string, string | null>();
  function style({ tag }: JsxSite, classes: string, prop: string, screen: Screen) {
    const key = [tag, classes, prop, screen.width].join("|");
    if (!computed.has(key)) {
      const element = document.createElement(/^[a-z]/.test(tag) ? tag : "div");
      element.className = classes;
      const props = prop === "overflow-x" ? ["overflow-x", "overflow"] : prop;
      computed.set(key, styles.value(element, props, screen));
    }
    return computed.get(key)!;
  }

  // Fix: 7bad3bff (#1067)
  it("are positioned wherever visually hidden text is written inside them, except two known ones, so the text cannot widen the page from outside the scroller", () => {
    let contained = 0;
    const escapes = new Set<Nested>();
    for (const hidden of elements) {
      if (!hidden.classVariants.some((classes) => /(?:^|[\s:])sr-only(?:\s|$)/.test(classes)))
        continue;
      for (const screen of SCREENS) {
        const outOfFlow = hidden.classVariants.some(
          (classes) => style(hidden, classes, "position", screen) === "absolute",
        );
        for (let box = outOfFlow ? hidden.parent : null; box; box = box.parent) {
          const site = box;
          const every = (test: (classes: string) => boolean) => site.classVariants.every(test);
          const scrolls = !every(
            (classes) => !/auto|scroll/.test(style(site, classes, "overflow-x", screen) ?? ""),
          );
          const positioned = every(
            (classes) => (style(site, classes, "position", screen) ?? "static") !== "static",
          );
          if (scrolls && positioned) contained += 1;
          if (scrolls && !positioned) escapes.add(site);
          if (scrolls || positioned) break;
        }
      }
    }
    const where = [...escapes].map(({ file, tag }) => `${file} <${tag}>`).sort();
    expect(where, where.join("\n")).toEqual(KNOWN.map(([site]) => site));
    expect(contained).toBeGreaterThan(20);
  });
});

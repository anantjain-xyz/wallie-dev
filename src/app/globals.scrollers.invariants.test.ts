// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from "vitest";

import {
  loadStylesheet,
  nestedJsxSites,
  type JsxSite,
  type NestedJsxSite,
  type Screen,
  type Stylesheet,
} from "./stylesheet.fixtures";

const SCREENS: Screen[] = [390, 700, 1280].map((width) => ({ width }));

/** Scrollers that are a tab stop without both a role and a name, and why. */
const UNNAMED: [site: string, reason: string][] = [
  [
    "app/w/[workspaceSlug]/(app)/failure-groups/[cohortId]/validation/[memberId]/page.tsx <pre>",
    "has a name but no role",
  ],
  ["features/sessions/detail/review-unified-diff.tsx <pre>", "has a name but no role"],
  ["features/sessions/detail/session-feedback-sheet.tsx <pre>", "its section has the name"],
  ["features/sessions/review/revision-review-panel.tsx <div>", "has a name but no role"],
];

/** Wrappers that still let hidden text out, and what that does. Remove a row once it is positioned. */
const KNOWN: [site: string, effect: string][] = [
  ["features/settings/bot-spend-table.tsx <div>", "none: the text is the table's caption"],
  ["features/wallie/runs-list-filters.tsx <div>", "four applied filters can widen a 390px page"],
];

describe("sideways scrollers", () => {
  let elements: NestedJsxSite[];
  let styles: Stylesheet;

  beforeAll(async () => {
    elements = nestedJsxSites();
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
      const props = prop.startsWith("overflow-") ? [prop, "overflow"] : prop;
      computed.set(key, styles.value(element, props, screen));
    }
    return computed.get(key)!;
  }

  // Fix: 7bad3bff (#1067)
  it("are positioned wherever visually hidden text is written inside them, except two known ones, so the text cannot widen the page from outside the scroller", () => {
    let contained = 0;
    const escapes = new Set<NestedJsxSite>();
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

  // Fix: 23ac211f (#285)
  it("have a role and a name wherever they are a tab stop, four known ones apart, so a screen reader says what focus landed on", () => {
    const stops = elements.filter((site) => {
      if (site.expression("tabIndex") !== "0") return false;
      return site.classVariants.some((classes) =>
        SCREENS.some((screen) =>
          (["overflow-x", "overflow-y"] as const).some((prop) =>
            /auto|scroll/.test(style(site, classes, prop, screen) ?? ""),
          ),
        ),
      );
    });
    const unnamed = stops.filter(
      ({ attributes }) =>
        !attributes.includes("role") ||
        !(attributes.includes("aria-label") || attributes.includes("aria-labelledby")),
    );
    expect(stops.length).toBeGreaterThan(UNNAMED.length + 10);
    expect(unnamed.map(({ file, tag }) => `${file} <${tag}>`).sort()).toEqual(
      UNNAMED.map(([site]) => site),
    );
  });
});

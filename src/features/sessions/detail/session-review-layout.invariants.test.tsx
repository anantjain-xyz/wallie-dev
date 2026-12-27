// @vitest-environment jsdom

import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import layout from "./session-review-layout.module.css";
import { SessionStageWorkspace } from "./session-stage-workspace";

type Rule = { media: string[]; selector: string; styles: Record<string, string> };

/** Flattens a stylesheet to its rules, each with the media queries around it. */
function parseRules(css: string, media: string[] = []): Rule[] {
  const rules: Rule[] = [];
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (let position = 0; position < source.length; ) {
    const open = source.indexOf("{", position);
    if (open < 0) break;
    let close = open + 1;
    for (let depth = 1; depth > 0; close += 1)
      depth += source[close] === "{" ? 1 : source[close] === "}" ? -1 : 0;
    const head = source.slice(position, open).trim();
    const body = source.slice(open + 1, close - 1);
    if (head.startsWith("@media")) {
      rules.push(...parseRules(body, [...media, head.slice(6).trim()]));
    } else if (head.startsWith("@supports")) {
      rules.push(...parseRules(body, media));
    } else if (!head.startsWith("@property")) {
      // `@property` registers a custom property and styles nothing.
      if (head.startsWith("@")) throw new Error(`Unhandled at-rule: ${head}`);
      const declarations = body.split(";").flatMap((line) => {
        const colon = line.indexOf(":");
        return colon < 0 ? [] : [[line.slice(0, colon).trim(), line.slice(colon + 1).trim()]];
      });
      rules.push({ media, selector: head, styles: Object.fromEntries(declarations) });
    }
    position = close;
  }
  return rules;
}

/** Whether `(width >= 64rem) and (height >= 28rem)` applies; throws on any other form. */
function mediaApplies(query: string, screen: { height: number; width: number }) {
  return query.split(/\s+and\s+/).every((feature) => {
    const match = feature.match(/^\((width|height) (>=|<) ([\d.]+)rem\)$/);
    if (!match) throw new Error(`Unhandled media feature: ${feature}`);
    const size = screen[match[1] as "height" | "width"];
    return match[2] === ">=" ? size >= Number(match[3]) : size < Number(match[3]);
  });
}

afterEach(cleanup);

describe("session review layout", () => {
  // Fix: e369454f (#1123)
  it("keeps the delivery panel in the first column and the rail beside every row, in every two-column state", () => {
    const rules = parseRules(
      readFileSync(join(import.meta.dirname, "session-review-layout.module.css"), "utf8"),
    ).map((rule) => ({
      ...rule,
      // The component renders the names Vitest gives this module's classes.
      selector: rule.selector.replace(/\.([a-zA-Z]\w*)/g, (_, name: string) => `.${layout[name]}`),
    }));
    /** Later rules win, which matches specificity for the properties read here. */
    const styleOf = (element: Element, screen: { height: number; width: number }) =>
      Object.assign(
        {},
        ...rules
          .filter(({ media }) => media.every((query) => mediaApplies(query, screen)))
          .filter(({ selector }) => element.matches(selector))
          .map(({ styles }) => styles),
      ) as Record<string, string>;
    /** Resolves `n`, `a / b` and `a / span n` against the two explicit tracks. */
    const span = (value: string | undefined): [number, number] | null => {
      if (!value || value === "auto") return null;
      const [start, end = String(Number(value) + 1)] = value.split("/").map((part) => part.trim());
      const from = Number(start);
      const to = end!.startsWith("span ")
        ? from + Number(end!.slice(5))
        : Number(end) < 0
          ? 4 + Number(end)
          : Number(end);
      if (!(from >= 1 && to > from)) throw new Error(`Unhandled grid line: ${value}`);
      return [from, to - 1];
    };

    let twoColumnStates = 0;
    const flags = [false, true];
    for (const decision of [null, "open", "drawer"] as const)
      for (const toc of flags)
        for (const commentsOpen of flags) {
          const { container, unmount } = render(
            <SessionStageWorkspace
              activity={null}
              artifact={<div data-comments-open={commentsOpen} />}
              decision={
                decision && (
                  <section
                    className={layout.decision}
                    data-drawer-open={decision === "drawer" ? "" : undefined}
                  />
                )
              }
              emptyText=""
              evidence={<p>Delivery readiness</p>}
              focus="artifact"
              stageName="Build"
              stageSlug="build"
              toc={toc ? <nav className={layout.toc} /> : null}
            />,
          );
          const workbench = container.querySelector(`.${layout.workbench}`)!;
          const [artifact, rail, delivery] = [...workbench.children];
          expect([rail, delivery].map((element) => element!.className)).toEqual([
            expect.stringContaining(layout.rail!),
            expect.stringContaining(layout.delivery!),
          ]);
          for (const width of [23, 48, 63, 64, 80, 120])
            for (const height of [20, 40]) {
              const screen = { height, width };
              if (styleOf(workbench, screen).display !== "grid") continue;
              twoColumnStates += 1;
              const area = (element: Element) => {
                const style = styleOf(element, screen);
                return { column: span(style["grid-column"]), row: span(style["grid-row"]) };
              };
              const state = JSON.stringify({ commentsOpen, decision, toc, ...screen });
              expect(area(artifact!), state).toEqual({ column: null, row: null });
              expect(area(delivery!), state).toEqual({ column: [1, 1], row: null });
              // Two auto-placed panels stack in column one, so the rail must cover both rows.
              expect(area(rail!), state).toEqual({ column: [2, 2], row: [1, 2] });
            }
          unmount();
        }
    expect(twoColumnStates).toBeGreaterThan(0);
  });

  // Fix: c982dac1 (#1055)
  it("stacks every positioned rule of a CSS module below the sticky shell header, apart from the comments sheet and the top bars of the landing and docs pages", () => {
    const source = join(process.cwd(), "src");
    const header = readFileSync(join(source, "components/app-shell/shell-header.tsx"), "utf8");
    const headerLayer = Number(/"ui-shell-header sticky [^"]*\bz-(\d+)\b/.exec(header)![1]);
    const sheet = "Below 64rem comments are a bottom sheet over the page, with its action on top.";
    const ownPage = "A page outside the shell: this bar is the page's only header.";
    const overlays: Record<string, { media: string; reason: string }> = {
      "docs.module.css .mastFrame": {
        media: "(width > 46rem) and (min-height: 32rem)",
        reason: ownPage,
      },
      "inline-artifact-review.module.css .panel": { media: "(width < 64rem)", reason: sheet },
      "inline-artifact-review.module.css .selectionAction": {
        media: "(width < 64rem)",
        reason: sheet,
      },
      "landing.module.css .mast": { media: "", reason: ownPage },
    };
    const modules = readdirSync(source, { encoding: "utf8", recursive: true }).filter((path) =>
      path.endsWith(".module.css"),
    );
    const layers = modules.flatMap((path) =>
      parseRules(readFileSync(join(source, path), "utf8"))
        .filter(({ styles }) => styles["z-index"] !== undefined)
        .map(({ media, selector, styles }) => ({
          media,
          name: `${basename(path)} ${selector}`,
          // A layer this cannot read as a number fails the comparison below.
          layer: Number(styles["z-index"]),
        })),
    );
    const covering = layers.filter(({ layer }) => !(layer < headerLayer));
    expect(layers.map(({ name }) => name).join()).toContain("session-review-layout.module.css");
    expect(
      covering.filter(
        ({ media, name }) => !(name in overlays && media.join() === overlays[name]!.media),
      ),
    ).toEqual([]);
    expect(covering.map(({ name }) => name).sort()).toEqual(Object.keys(overlays).sort());
  });
});

// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { compile } from "tailwindcss";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => null,
}));

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { PipelineLoadingSkeleton } from "@/features/pipeline/loading-skeleton";
import { PipelinePageClient } from "@/features/pipeline/pipeline-page-client";

/** Lengths are rem. The shell header covers `3rem + safeTop`, as globals.css defines it. */
type Screen = { height: number; safeBottom: number; safeTop: number; width: number };
type Styles = Record<string, string>;
type Block = { body: Block[]; head: string } | { prop: string; value: string };

const stylesheetPath = join(process.cwd(), "src/app/globals.css");
const require = createRequire(import.meta.url);
let buildCss: (classes: string[]) => string;
const compiledClasses = new Map<string, Block[]>();

beforeAll(async () => {
  const compiler = await compile(readFileSync(stylesheetPath, "utf8"), {
    base: dirname(stylesheetPath),
    loadStylesheet: async (id) => {
      const path = require.resolve(id === "tailwindcss" ? "tailwindcss/index.css" : id);
      return { base: dirname(path), content: readFileSync(path, "utf8"), path };
    },
  });
  buildCss = (classes) => compiler.build(classes);
});
afterEach(cleanup);

function parseCss(css: string): Block[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let position = 0;
  const body = (): Block[] => {
    const blocks: Block[] = [];
    let text = "";
    let depth = 0;
    while (position < source.length) {
      const character = source[position]!;
      position += 1;
      if (character === "\\") {
        text += character + source[position]!;
        position += 1;
        continue;
      }
      if (character === "(") depth += 1;
      if (character === ")") depth -= 1;
      if (depth > 0 || !"{};".includes(character)) {
        text += character;
        continue;
      }
      const head = text.trim();
      text = "";
      if (character === "{") blocks.push({ body: body(), head });
      else if (head.includes(":") && !head.startsWith("@")) {
        const colon = head.indexOf(":");
        blocks.push({ prop: head.slice(0, colon).trim(), value: head.slice(colon + 1).trim() });
      }
      if (character === "}") break;
    }
    return blocks;
  };
  return body();
}

function mediaApplies(query: string, screen: Screen): boolean {
  if (query === "print") return false;
  const negated = query.startsWith("not all and ");
  const applies = query
    .replace("not all and ", "")
    .split(" and ")
    .every((feature) => {
      const bound = feature.match(/^\((min-|max-)?(width|height)(:| >=| <) ([\d.]+)(rem|px)\)$/);
      if (!bound) {
        if (/^\((hover|pointer|prefers-|forced-colors)/.test(feature)) return false;
        throw new Error(`Unknown media feature ${feature}`);
      }
      const size = bound[2] === "width" ? screen.width : screen.height;
      const limit = Number(bound[4]) / (bound[5] === "px" ? 16 : 1);
      return bound[1] === "max-" || bound[3] === " <" ? size < limit : size >= limit;
    });
  return negated ? !applies : applies;
}

/** What an element's own utilities declare on a screen, through the app's real stylesheet. */
function stylesOf(element: Element, screen: Screen): Styles {
  const className = element.className;
  let blocks = compiledClasses.get(className);
  if (!blocks) {
    blocks = parseCss(buildCss(className.split(/\s+/)));
    compiledClasses.set(className, blocks);
  }
  // A later cascade layer wins, and a rule outside every layer beats them all.
  const layers = ["properties", "theme", "base", "components", "utilities"];
  const declared: { layer: number; prop: string; value: string }[] = [];
  const visit = (nodes: Block[], own: boolean, layer: number) => {
    for (const node of nodes) {
      if ("prop" in node) {
        if (own) declared.push({ layer, prop: node.prop, value: node.value });
      } else if (node.head.startsWith("@media ")) {
        if (mediaApplies(node.head.slice(7), screen)) visit(node.body, own, layer);
      } else if (node.head.startsWith("@layer ")) {
        visit(node.body, own, layers.indexOf(node.head.slice(7)));
      } else if (!own && /^\.(?:\\.|[\w-])+$/.test(node.head)) {
        if (element.classList.contains(node.head.slice(1).replace(/\\(.)/g, "$1")))
          visit(node.body, true, layer);
      }
    }
  };
  visit(blocks, false, layers.length);
  const styles: Styles = {};
  for (const { prop, value } of declared.sort((a, b) => a.layer - b.layer)) styles[prop] = value;
  return styles;
}

/** Resolves a compiled length: a sum of viewport, safe-area and rem terms. */
function lengthOf(value: string | undefined, screen: Screen): number | null {
  if (!value || value === "none" || value === "auto") return null;
  const spacing = value.match(/^calc\(var\(--spacing\) \* ([\d.]+)\)$/);
  if (spacing) return Number(spacing[1]) / 4;
  const terms = value
    .replace(/^calc\((.*)\)$/, "$1")
    .replaceAll("var(--shell-scroll-padding)", `${3 + screen.safeTop}rem`)
    .replaceAll("env(safe-area-inset-bottom)", `${screen.safeBottom}rem`)
    .replaceAll("env(safe-area-inset-top)", `${screen.safeTop}rem`)
    .replace(/100s?vh/g, `${screen.height}rem`)
    .split(/ (?=[-+] )/);
  return terms.reduce((sum, term) => {
    const parsed = term.match(/^([-+] )?([\d.]+)(rem)?$/);
    if (!parsed) throw new Error(`Unknown length ${value}`);
    return sum + (parsed[1] === "- " ? -1 : 1) * Number(parsed[2]);
  }, 0);
}

const boardGrid = (page: Element) => page.querySelector(".pipeline-board")!;
const isHidden = (element: Element, screen: Screen) => stylesOf(element, screen).display === "none";

/** The board's scroll area and its ancestors up to the page, outermost first. */
function pathToBoard(page: Element) {
  const path: Element[] = [];
  for (
    let element = boardGrid(page).parentElement!;
    element !== page;
    element = element.parentElement!
  )
    path.unshift(element);
  return [page, ...path];
}

/** Everything stacked above or below the board: header, filters and the stage strip. */
const besideBoard = (page: Element) =>
  pathToBoard(page).flatMap((element, index, path) =>
    index + 1 < path.length
      ? [...element.children].filter((child) => child !== path[index + 1])
      : [],
  );

const scrolls = (styles: Styles) =>
  ["auto", "scroll", "hidden"].includes(styles["overflow-y"] ?? styles.overflow ?? "visible");

/**
 * Stacks the page by the block or flex-column rules its compiled styles declare. `chrome` is the
 * height of each element beside the board, `content` the height of the tallest lane.
 */
function layOutBoard(page: Element, screen: Screen, chrome: number[], content: number) {
  const heights = new Map(besideBoard(page).map((element, index) => [element, chrome[index] ?? 0]));
  const path = pathToBoard(page);
  let top = 3 + screen.safeTop;
  let height = lengthOf(stylesOf(page, screen).height, screen);
  let clipped = scrolls(stylesOf(page, screen));
  path.slice(1).forEach((element, index) => {
    const parent = stylesOf(path[index]!, screen);
    const styles = stylesOf(element, screen);
    const siblings = [...path[index]!.children].filter(
      (child) => child !== element && !isHidden(child, screen),
    );
    const taken = siblings.reduce((sum, child) => sum + heights.get(child)!, 0);
    top += taken;
    const column = parent.display === "flex" && parent["flex-direction"] === "column";
    const fills = column && styles.flex === "1" && lengthOf(styles["min-height"], screen) === 0;
    // A sibling that may shrink would lose its own height to a tall board.
    const keepsSiblings = siblings.every((child) => stylesOf(child, screen)["flex-shrink"] === "0");
    height = height !== null && fills && keepsSiblings ? height - taken : null;
    if (element !== path.at(-1)) clipped ||= scrolls(styles);
  });
  const area = stylesOf(path.at(-1)!, screen);
  const limit = lengthOf(area["max-height"], screen);
  const boardHeight = height ?? Math.min(content, limit ?? Infinity);
  return { bottom: top + boardHeight, clipped, height: boardHeight, scrolls: scrolls(area) };
}

const LANES = 6;
/** The rendered board and its loading fallback for one workspace shape. */
function renderPages({
  factorySelector,
  sessions,
}: {
  factorySelector: boolean;
  sessions: number[];
}) {
  const board = render(
    <OverlayProvider>
      <PipelinePageClient
        enableRealtime={false}
        factorySelector={factorySelector ? <button type="button">Factory</button> : undefined}
        initialData={{
          hasAnySession: true,
          lanes: sessions.map((count, stage) => ({
            cards: Array.from({ length: count }, (_, index) => ({
              createdAt: "2026-07-17T00:00:00.000Z",
              currentStageId: `stage-${stage}`,
              id: `session-${stage}-${index}`,
              latestRunId: null,
              latestRunStatus: null,
              linearIssueId: null,
              linearIssueUrl: null,
              number: index + 1,
              phaseStatus: "in_progress" as const,
              pipelineId: "pipeline",
              pullRequests: [],
              rejectionCount: 0,
              title: `Session ${index}`,
              updatedAt: "2026-07-17T00:00:00.000Z",
              workspaceId: "workspace",
            })),
            cursor: null,
            description: "",
            id: `stage-${stage}`,
            name: `Stage ${stage}`,
            pipeline: { id: "pipeline", isDefault: true, name: "Default" },
            position: stage,
            slug: `stage-${stage}`,
            totalCount: count,
          })),
          onboarding: null,
          workspace: { id: "workspace", name: "Wallie", slug: "wallie" },
        }}
      />
    </OverlayProvider>,
  );
  const skeleton = render(
    <PipelineLoadingSkeleton showFactorySelector={factorySelector} stageCount={sessions.length} />,
  );
  return {
    page: board.container.querySelector(".pipeline-board")!.closest("div.flex.flex-col")!,
    skeleton: skeleton.container.firstElementChild!,
  };
}

const workspaceShape = fc.record({
  factorySelector: fc.boolean(),
  // The first lane always holds a session, or the page shows its empty state instead of a board.
  sessions: fc
    .tuple(fc.integer({ max: 2, min: 1 }), fc.array(fc.nat({ max: 2 }), { maxLength: LANES - 1 }))
    .map(([first, rest]) => [first, ...rest]),
});
const inset = fc.constantFrom(0, 1.25, 3);
const screens = (size: fc.Arbitrary<{ height: number; width: number }>) =>
  fc.array(
    fc.record({
      // Heights of the header with its filters, always leaving the board some room, and of the
      // stage strip.
      chrome: fc.tuple(fc.integer({ max: 22, min: 6 }), fc.integer({ max: 6, min: 2 })),
      content: fc.integer({ max: 400, min: 1 }),
      insets: fc.tuple(inset, inset),
      size,
    }),
    { maxLength: 20, minLength: 10 },
  );
const quarterRem = (min: number, max: number) =>
  fc.integer({ max: max * 4, min: min * 4 }).map((quarters) => quarters / 4);
const wideSize = fc.record({ height: quarterRem(32, 90), width: quarterRem(48, 160) });
const narrowSize = fc.oneof(
  fc.record({ height: quarterRem(20, 90), width: quarterRem(20, 47.75) }),
  fc.record({ height: quarterRem(20, 31.75), width: quarterRem(48, 160) }),
);
const screenOf = (size: { height: number; width: number }, [safeTop, safeBottom]: number[]) => ({
  ...size,
  safeBottom: safeBottom!,
  safeTop: safeTop!,
});

describe("pipeline layout invariants", () => {
  // Fix: e7e0d915 (#351)
  it("keeps the stage board's whole scroll area on screen under a header of any height that leaves it room, in the page and its skeleton, on screens at least 48rem by 32rem", () => {
    fc.assert(
      fc.property(workspaceShape, screens(wideSize), (shape, cases) => {
        const pages = renderPages(shape);
        try {
          for (const { chrome, content, insets, size } of cases) {
            const screen = screenOf(size, insets);
            for (const page of [pages.page, pages.skeleton]) {
              const board = layOutBoard(page, screen, chrome, content);
              expect(board.bottom).toBeLessThanOrEqual(screen.height - screen.safeBottom);
              expect(board.scrolls || content <= board.height).toBe(true);
            }
          }
        } finally {
          cleanup();
        }
      }),
      { numRuns: 12 },
    );
  });

  // Fix: 82a9bef3 (#437)
  it("lets the document scroll the full stage board, in the page and its skeleton, on screens narrower than 48rem or shorter than 32rem", () => {
    fc.assert(
      fc.property(workspaceShape, screens(narrowSize), (shape, cases) => {
        const pages = renderPages(shape);
        try {
          for (const { chrome, content, insets, size } of cases)
            for (const page of [pages.page, pages.skeleton])
              expect(layOutBoard(page, screenOf(size, insets), chrome, content)).toMatchObject({
                clipped: false,
                height: content,
                scrolls: false,
              });
        } finally {
          cleanup();
        }
      }),
      { numRuns: 12 },
    );
  });

  // Fix: 82a9bef3 (#437)
  it("gives the skeleton's page, controls area, stage tab area, scroll area, grid and lanes the same styles as the loaded stage board on every screen", () => {
    const regions = (page: Element) => {
      const lanes = [...boardGrid(page).children];
      return [
        ...pathToBoard(page).filter((_, index, path) => index === 0 || index === path.length - 1),
        ...besideBoard(page),
        boardGrid(page),
        ...lanes,
        ...lanes.map((lane) => lane.querySelector("header")!),
      ];
    };
    fc.assert(
      fc.property(workspaceShape, screens(fc.oneof(narrowSize, wideSize)), (shape, cases) => {
        const pages = renderPages(shape);
        try {
          for (const { insets, size } of cases) {
            const screen = screenOf(size, insets);
            expect(regions(pages.skeleton).map((element) => stylesOf(element, screen))).toEqual(
              regions(pages.page).map((element) => stylesOf(element, screen)),
            );
          }
        } finally {
          cleanup();
        }
      }),
      { numRuns: 12 },
    );
  });
});

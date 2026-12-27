// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => null,
}));

import {
  loadStylesheet,
  toPixels,
  type Screen as CssScreen,
  type Stylesheet,
} from "@/app/stylesheet.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { PipelineLoadingSkeleton } from "@/features/pipeline/loading-skeleton";
import { boardData, laneOf, newCard, stagesOf } from "@/features/pipeline/pipeline-board.fixtures";
import { PipelinePageClient } from "@/features/pipeline/pipeline-page-client";

type Screen = CssScreen & Required<Pick<CssScreen, "height" | "safeArea">>;
type Styles = Record<string, string | null>;

afterEach(cleanup);

/** Compiled for the classes of the pages rendered last. */
let css: Stylesheet;

/** What an element's own utilities declare on a screen, through the app's real stylesheet. */
function stylesOf(element: Element, screen: Screen): Styles {
  const props = css.rules
    .filter(({ pseudo, selector }) => !pseudo && selector[0] === "." && element.matches(selector))
    .flatMap(({ declarations }) => declarations.map(({ prop }) => prop));
  return Object.fromEntries(props.map((prop) => [prop, css.value(element, prop, screen)]));
}

const lengthOf = (value: string | null | undefined, screen: Screen) =>
  !value || value === "none" || value === "auto" ? null : toPixels(value, screen);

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
  let top = 48 + screen.safeArea.top;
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
async function renderPages({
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
        initialData={boardData(
          stagesOf(sessions.length).map((stage, position) =>
            laneOf(
              stage,
              Array.from({ length: sessions[position]! }, (_, index) =>
                newCard(position * 10 + index, stage),
              ),
            ),
          ),
        )}
      />
    </OverlayProvider>,
  );
  const skeleton = render(
    <PipelineLoadingSkeleton showFactorySelector={factorySelector} stageCount={sessions.length} />,
  );
  css = await loadStylesheet(
    [...document.querySelectorAll("*")].flatMap(({ classList }) => [...classList]),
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
const inset = fc.constantFrom(0, 20, 48);
const screens = (size: fc.Arbitrary<{ height: number; width: number }>) =>
  fc.array(
    fc.record({
      // Heights of the header with its filters, always leaving the board some room, and of the
      // stage strip.
      chrome: fc.tuple(fc.integer({ max: 352, min: 96 }), fc.integer({ max: 96, min: 32 })),
      content: fc.integer({ max: 6_400, min: 1 }),
      insets: fc.tuple(inset, inset),
      size,
    }),
    { maxLength: 20, minLength: 10 },
  );
const wideSize = fc.record({
  height: fc.integer({ max: 1_440, min: 512 }),
  width: fc.integer({ max: 2_560, min: 768 }),
});
const narrowSize = fc.oneof(
  fc.record({
    height: fc.integer({ max: 1_440, min: 320 }),
    width: fc.integer({ max: 767, min: 320 }),
  }),
  fc.record({
    height: fc.integer({ max: 511, min: 320 }),
    width: fc.integer({ max: 2_560, min: 768 }),
  }),
);
const screenOf = (size: { height: number; width: number }, [top, bottom]: number[]) => ({
  ...size,
  safeArea: { bottom: bottom!, left: 0, right: 0, top: top! },
});

describe("pipeline layout invariants", () => {
  // Fix: e7e0d915 (#351)
  it("keeps the stage board's whole scroll area on screen under a header of any height that leaves it room, in the page and its skeleton, on screens at least 48rem by 32rem", async () => {
    await fc.assert(
      fc.asyncProperty(workspaceShape, screens(wideSize), async (shape, cases) => {
        const pages = await renderPages(shape);
        try {
          for (const { chrome, content, insets, size } of cases) {
            const screen = screenOf(size, insets);
            for (const page of [pages.page, pages.skeleton]) {
              const board = layOutBoard(page, screen, chrome, content);
              expect(board.bottom).toBeLessThanOrEqual(screen.height - screen.safeArea.bottom);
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
  it("lets the document scroll the full stage board, in the page and its skeleton, on screens narrower than 48rem or shorter than 32rem", async () => {
    await fc.assert(
      fc.asyncProperty(workspaceShape, screens(narrowSize), async (shape, cases) => {
        const pages = await renderPages(shape);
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
  it("gives the skeleton's page, controls area, stage tab area, scroll area, grid and lanes the same styles as the loaded stage board on every screen", async () => {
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
    await fc.assert(
      fc.asyncProperty(
        workspaceShape,
        screens(fc.oneof(narrowSize, wideSize)),
        async (shape, cases) => {
          const pages = await renderPages(shape);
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
        },
      ),
      { numRuns: 12 },
    );
  });
});

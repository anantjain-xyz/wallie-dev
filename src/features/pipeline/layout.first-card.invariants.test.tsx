// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { loadStylesheet } from "@/app/stylesheet.fixtures";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";

import { PipelineLoadingSkeleton } from "./loading-skeleton";
import { boardData, laneOf, newCard, stagesOf } from "./pipeline-board.fixtures";
import { PipelinePageClient } from "./pipeline-page-client";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme",
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
setUpOverlayDom();

/** Lanes whose status counts range from one short phrase to several that need two lines. */
const lanes = fc
  .array(
    fc.uniqueArray(
      fc.constantFrom("awaiting_review", "in_progress", "approved", "rejected", "failed"),
      { maxLength: 5, minLength: 1 },
    ),
    { maxLength: 4, minLength: 1 },
  )
  .map((stages) =>
    stagesOf(stages.length).map((stage, position) =>
      laneOf(
        stage,
        stages[position]!.map((status, index) =>
          newCard(position * 10 + index + 1, stage, {
            latestRunStatus: status === "failed" ? "error" : null,
            phaseStatus: status === "failed" ? "in_progress" : status,
          }),
        ),
      ),
    ),
  );

/** Screens that show one stage at a time: narrower than 48rem or shorter than 32rem. */
const oneStage = fc.oneof(
  fc.record({ height: fc.integer({ max: 1_400, min: 320 }), width: fc.constant(320) }),
  fc.record({
    height: fc.integer({ max: 1_400, min: 320 }),
    width: fc.integer({ max: 767, min: 320 }),
  }),
  fc.record({
    height: fc.integer({ max: 511, min: 320 }),
    width: fc.integer({ max: 2_000, min: 768 }),
  }),
);
const SPACING = ["margin-top", "border-top-width", "padding-top"].map((prop) => [
  prop,
  prop.replace("-top", "-block"),
  prop.replace(/-top.*/, ""),
]);

describe("the first card of a stage", () => {
  // Fix: 93887585 (#628)
  it("starts at the same height in its lane on the loaded board as in the loading skeleton, whatever the lane's status counts say, on every screen showing one stage", async () => {
    let css: Awaited<ReturnType<typeof loadStylesheet>> | undefined;
    await fc.assert(
      fc.asyncProperty(lanes, oneStage, async (stages, screen) => {
        cleanup();
        const { container } = render(
          <OverlayProvider>
            <PipelinePageClient enableRealtime={false} initialData={boardData(stages)} />
            <PipelineLoadingSkeleton stageCount={stages.length} />
          </OverlayProvider>,
        );
        css ??= await loadStylesheet(
          [...container.querySelectorAll("*")].flatMap(({ classList }) => [...classList]),
        );
        const { value } = css;
        /** What stands above the first card of a lane: shown elements and the spacing it adds. */
        const above = (lane: Element) => {
          const shown: string[] = [];
          const spacing: string[] = [];
          let element = lane.querySelector("article")!;
          for (; ; element = element.parentElement!) {
            for (const props of SPACING) {
              const space = value(element, props, screen) ?? "0";
              spacing.push(/^0\b|\* 0\)$/.test(space) ? "0" : space);
            }
            if (element === lane) return { shown, spacing };
            for (
              let before = element.previousElementSibling;
              before;
              before = before.previousElementSibling
            )
              if (value(before, "display", screen) !== "none") shown.push(before.outerHTML);
          }
        };
        const boards = [...container.querySelectorAll(".pipeline-board")];
        expect(boards).toHaveLength(2);
        const [loaded, loading] = boards.map((board) => [...board.children].map(above));
        expect(loaded).toHaveLength(stages.length);
        expect(loaded!.flatMap(({ shown }) => shown)).toEqual([]);
        expect(loaded).toEqual(loading);
      }),
      { numRuns: 25 },
    );
  });
});

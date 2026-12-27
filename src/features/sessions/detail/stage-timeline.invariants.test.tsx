// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClassStyler, lengthInRem } from "@/components/ui/compiled-classes.fixtures";

import type { SessionReviewSession } from "./data";
import { newerStageExecution, type StageExecution } from "./stage-execution";
import {
  StageTimeline,
  buildStageTimeline,
  stageTimelineDisplayLabel,
  stageTimelineLabel,
  type StageTimelineEntry,
  type StageTimelineStatus,
} from "./stage-timeline";

const at = (minute: number) => new Date(Date.UTC(2026, 5, 7, 12, minute)).toISOString();

const stageOf = (index: number, name = `Stage ${index}`) => ({
  description: "",
  id: `stage-${index}`,
  name,
  position: index,
  slug: `slug-${index}`,
});

function makeSession(overrides: Partial<SessionReviewSession>, stageCount = 3) {
  return {
    archivedAt: null,
    artifacts: [],
    attachments: [],
    createdAt: at(0),
    currentArtifactVersion: 1,
    currentStageId: "stage-0",
    currentStageSlug: "slug-0",
    id: "session-1",
    linearIssueId: null,
    linearIssueUrl: null,
    number: 1,
    phaseCompletions: [],
    phaseStatus: "in_progress",
    pipeline: { stages: Array.from({ length: stageCount }, (_, index) => stageOf(index)) },
    promptMd: "prompt",
    pullRequests: [],
    title: "Session",
    updatedAt: at(0),
    ...overrides,
  } satisfies SessionReviewSession;
}

const runStatuses: StageExecution["status"][] = [
  "queued",
  "started",
  "running",
  "success",
  "error",
  "canceled",
];
const phases: SessionReviewSession["phaseStatus"][] = [
  "in_progress",
  "awaiting_review",
  "approved",
  "rejected",
];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("stage timeline status invariants", () => {
  // Fix: c4126609 (#411)
  it("shows Completed only for a recorded completion of that stage, or the current stage of an approved session", () => {
    const completion = fc.record({
      // null is a legacy row keyed by slug; "removed" is a deleted stage whose slug was reused.
      stageId: fc.constantFrom(null, "own", "removed"),
      target: fc.nat({ max: 4 }),
    });
    fc.assert(
      fc.property(
        fc.integer({ max: 5, min: 2 }),
        fc.nat({ max: 4 }),
        fc.constantFrom(...phases),
        fc.array(completion, { maxLength: 4 }),
        (stageCount, currentSeed, phaseStatus, completions) => {
          const current = currentSeed % stageCount;
          const session = makeSession(
            {
              currentStageId: `stage-${current}`,
              currentStageSlug: `slug-${current}`,
              phaseCompletions: completions.map(({ stageId, target }) => ({
                completedAt: at(1),
                stageId: stageId === "own" ? `stage-${target}` : stageId,
                stageSlug: `slug-${target}`,
              })),
              phaseStatus,
            },
            stageCount,
          );
          const shown = buildStageTimeline(session).map(
            (entry) => stageTimelineLabel(entry) === "Completed",
          );
          const recorded = new Set(
            completions.filter((row) => row.stageId !== "removed").map((row) => row.target),
          );
          expect(shown).toEqual(
            shown.map((_, index) =>
              index === current ? phaseStatus === "approved" : recorded.has(index),
            ),
          );
        },
      ),
      { numRuns: 300 },
    );
  });

  // Fix: 7e5efd62 (#621)
  it("labels the working or rejected current stage from its newest run, in any arrival order", () => {
    const runs = fc.uniqueArray(
      fc.record({
        minute: fc.integer({ max: 30, min: 1 }),
        status: fc.constantFrom(...runStatuses),
      }),
      { maxLength: 5, minLength: 1, selector: (run) => run.minute },
    );
    fc.assert(
      fc.property(
        runs,
        fc.constantFrom<"in_progress" | "rejected">("in_progress", "rejected"),
        fc.boolean(),
        fc.boolean(),
        (history, phaseStatus, failureRecorded, sessionMovedOn) => {
          const currentRun = history
            .map(
              ({ minute, status }): StageExecution => ({
                createdAt: at(minute),
                id: `run-${minute}`,
                stageId: "stage-0",
                status,
                updatedAt: at(minute),
              }),
            )
            .reduce<StageExecution | null>(newerStageExecution, null);
          const newest = history.reduce((a, b) => (b.minute > a.minute ? b : a));
          const [entry] = buildStageTimeline(
            makeSession({ phaseStatus, updatedAt: at(sessionMovedOn ? 40 : 0) }),
            { currentRun, failedStageSlug: failureRecorded ? "slug-0" : null },
          );
          const idle = phaseStatus === "rejected" ? "Changes requested" : "In progress";
          // A session restarted after a run ended is already working on the next one.
          const superseded = phaseStatus === "in_progress" && sessionMovedOn;
          const expected = {
            canceled: superseded ? idle : "Run stopped",
            error: superseded ? idle : "Failed",
            queued: "Queued",
            running: "In progress",
            started: "In progress",
            success: idle,
          }[newest.status];
          expect(stageTimelineLabel(entry!)).toBe(expected);
        },
      ),
      { numRuns: 300 },
    );
  });

  // Fix: 598e6b58 (#1056)
  it("says Changes requested exactly when the current stage is rejected with no active, failed or stopped run", () => {
    const flags = [false, true];
    const runs = [
      null,
      ...["stage-0", "stage-1"].flatMap((stageId) =>
        runStatuses.map((status) => ({ stageId, status })),
      ),
    ];
    for (const phaseStatus of phases)
      for (const archived of flags)
        for (const failureRecorded of flags)
          for (const run of runs) {
            const timeline = buildStageTimeline(
              makeSession({ archivedAt: archived ? at(5) : null, phaseStatus }),
              {
                currentRun: run && { ...run, createdAt: at(1), id: "run-1", updatedAt: at(1) },
                failedStageSlug: failureRecorded ? "slug-0" : null,
              },
            );
            const ownRun = run?.stageId === "stage-0" ? run : null;
            const waitsForSomeone =
              phaseStatus === "rejected" &&
              !archived &&
              (ownRun ? ownRun.status === "success" : !failureRecorded);
            const labels = timeline.map((entry) => stageTimelineDisplayLabel(entry, archived));
            const state = JSON.stringify({ archived, failureRecorded, phaseStatus, run });
            expect(labels[0] === "Changes requested", state).toBe(waitsForSomeone);
            expect(labels.slice(1), state).not.toContain("Changes requested");
          }
  });
});

describe("stage timeline chip invariants", () => {
  // Fix: 4ddb879b (#1028)
  it("outlines only the selected stage in forced colors, in every status, archived or not", () => {
    // A record, so a status added to the union must be listed here.
    const statuses: Record<StageTimelineStatus, true> = {
      completed: true,
      current: true,
      failed: true,
      not_running: true,
      queued: true,
      unapproved: true,
      upcoming: true,
      waiting: true,
    };
    const timeline = (Object.keys(statuses) as StageTimelineStatus[]).map(
      (status, index): StageTimelineEntry => ({
        phaseStatus: status === "completed" ? null : "in_progress",
        stage: stageOf(index),
        status,
      }),
    );
    for (const archived of [false, true]) {
      for (const selected of timeline) {
        const { container, unmount } = render(
          <StageTimeline
            archived={archived}
            onSelect={() => {}}
            selectedStageSlug={selected.stage.slug}
            timeline={timeline}
          />,
        );
        const outlined = Array.from(container.querySelectorAll("button"), (button) => {
          const classes = [...button.classList];
          return (
            classes.some((name) => /^forced-colors:outline-\d$/.test(name)) &&
            // Drawn inside the button, where the scrolling rail cannot clip it.
            classes.includes("forced-colors:-outline-offset-2") &&
            classes.includes("forced-colors:outline-[Highlight]")
          );
        });
        expect(outlined, `${selected.status}, archived: ${archived}`).toEqual(
          timeline.map((entry) => entry === selected),
        );
        unmount();
      }
    }
  });

  // Fix: 23ac211f (#285)
  it("bounds every stage chip's width and lets its name break anywhere, however long the name", async () => {
    const styleOf = await createClassStyler();
    const name = fc.oneof(
      fc.string({ maxLength: 300, minLength: 1, unit: "grapheme-ascii" }),
      fc.constantFrom("1", "Upcoming"),
    );
    fc.assert(
      fc.property(
        fc.array(name, {
          maxLength: 5,
          minLength: 1,
        }),
        fc.boolean(),
        fc.constantFrom(20, 40, 80),
        (names, archived, widthRem) => {
          cleanup();
          const { container } = render(
            <StageTimeline
              archived={archived}
              onSelect={() => {}}
              selectedStageSlug="slug-0"
              timeline={names.map((name, index) => ({
                phaseStatus: null,
                stage: stageOf(index, name),
                status: "upcoming",
              }))}
            />,
          );
          const buttons = [...container.querySelectorAll("button")];
          expect(buttons).toHaveLength(names.length);
          buttons.forEach((button, index) => {
            const style = (element: Element) =>
              styleOf(element.getAttribute("class") ?? "", { coarsePointer: false, widthRem });
            // The hidden marker holds the stage number, which can equal the name.
            const label = [...button.querySelectorAll("span:not([aria-hidden])")].find(
              (span) => !span.childElementCount && span.textContent === names[index],
            );
            // overflow-wrap is inherited: the nearest declaration at or above the text wins.
            let wrap: string | undefined;
            for (let node: Element | null = label!; node && !wrap; node = node.parentElement)
              wrap = style(node)["overflow-wrap"];
            expect(wrap).toBe("anywhere");
            const bound = lengthInRem(style(button)["max-width"]);
            expect(bound).not.toBeNull();
            expect(bound!).toBeLessThan(20);
          });
        },
      ),
      { numRuns: 10 },
    );
  });

  // Fix: 1673699c (#262)
  it("centres the selected stage as far as the rail can scroll and never moves another scroller", () => {
    const layout = { buttons: [] as { left: number; width: number }[], railWidth: 0 };
    const scrolled = new Map<Element, number>();
    const gap = 4;
    const contentWidth = () => {
      const last = layout.buttons.at(-1)!;
      return Math.max(layout.railWidth, last.left + last.width);
    };
    const boxOf = (element: HTMLElement) =>
      layout.buttons[
        [...document.querySelectorAll("button")].indexOf(element as HTMLButtonElement)
      ];
    const isRail = (element: Element) => element.tagName === "OL";
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return boxOf(this)?.left ?? 0;
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return boxOf(this)?.width ?? 0;
    });
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
      return isRail(this) ? layout.railWidth : 0;
    });
    vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function (this: Element) {
      return isRail(this) ? contentWidth() : 0;
    });
    // jsdom has no scrolling: like a browser, scrollTo clamps and scrollIntoView moves ancestors.
    const scrollTo = function (this: Element, options: ScrollToOptions) {
      const limit = isRail(this) ? contentWidth() - layout.railWidth : Infinity;
      scrolled.set(this, Math.min(limit, Math.max(0, options.left ?? 0)));
    };
    const scrollIntoView = function (this: Element) {
      for (let node = this.parentElement; node; node = node.parentElement) scrolled.set(node, 1);
    };
    const methods = { scrollIntoView, scrollTo };
    for (const [name, value] of Object.entries(methods))
      Object.defineProperty(Element.prototype, name, { configurable: true, value });

    try {
      fc.assert(
        fc.property(
          fc.integer({ max: 900, min: 100 }),
          fc.array(fc.integer({ max: 208, min: 44 }), { maxLength: 8, minLength: 1 }),
          fc.array(fc.nat({ max: 7 }), { maxLength: 3, minLength: 1 }),
          (railWidth, widths, selections) => {
            cleanup();
            let left = 0;
            layout.railWidth = railWidth;
            layout.buttons = widths.map((width) => {
              const box = { left, width };
              left += width + gap;
              return box;
            });
            scrolled.clear();
            const timeline = widths.map(
              (_, index): StageTimelineEntry => ({
                phaseStatus: null,
                stage: stageOf(index),
                status: "upcoming",
              }),
            );
            const ui = (selected: number) => (
              <StageTimeline
                onSelect={() => {}}
                selectedStageSlug={`slug-${selected}`}
                timeline={timeline}
              />
            );
            const { container, rerender } = render(ui(0));
            for (const seed of selections) {
              const selected = seed % widths.length;
              rerender(ui(selected));
              const rail = container.querySelector("ol")!;
              expect([...scrolled.keys()].filter((element) => element !== rail)).toEqual([]);
              const offset = scrolled.get(rail) ?? 0;
              const box = layout.buttons[selected]!;
              const error = box.left + box.width / 2 - (offset + railWidth / 2);
              // Off centre only when the rail is already at the end that would correct it.
              if (error > 0) expect(offset).toBe(contentWidth() - railWidth);
              if (error < 0) expect(offset).toBe(0);
            }
          },
        ),
        { numRuns: 40 },
      );
    } finally {
      for (const name of Object.keys(methods)) Reflect.deleteProperty(Element.prototype, name);
    }
  });
});

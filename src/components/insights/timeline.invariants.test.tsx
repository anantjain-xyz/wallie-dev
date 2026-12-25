// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { Timeline, type TimelineTick } from "./timeline";

afterEach(cleanup);

/** Average glyph of the 11px tabular axis text, a little under its real 6.2px. */
const CHAR_PX = 6;
const MIN_TRACK_PX = 120;
const start = Date.UTC(2026, 10, 30, 12);

type AxisText = {
  align: "center" | "end" | "start";
  hiddenBelow: number;
  isTick: boolean;
  maxShare: number;
  position: number;
  row: string;
  text: string;
};

/** Reads the drawn axis back from the markup: anchors, rows, width caps and container queries. */
function readAxis(container: HTMLElement): AxisText[] {
  return [...container.querySelectorAll<HTMLElement>("li[aria-hidden] .type-annotation")].map(
    (text) => {
      const anchor = text.closest<HTMLElement>("[style*='left']")!;
      return {
        align: text.classList.contains("-translate-x-full")
          ? "end"
          : text.classList.contains("-translate-x-1/2")
            ? "center"
            : "start",
        hiddenBelow: Number(/@max-\[(\d+)px\]:hidden/.exec(anchor.className)?.[1] ?? 0),
        isTick: text.classList.contains("text-muted"),
        maxShare: text.style.maxWidth ? parseFloat(text.style.maxWidth) / 100 : Infinity,
        position: parseFloat(anchor.style.left) / 100,
        row: text.style.top,
        text: text.textContent ?? "",
      };
    },
  );
}

function extent(label: AxisText, track: number) {
  const natural = label.text.length * CHAR_PX;
  const width = Math.min(natural, label.maxShare * track);
  const at = label.position * track;
  const left = label.align === "start" ? at : label.align === "end" ? at - width : at - width / 2;
  return { cut: width < natural - 0.5, left, right: left + width };
}

describe("Timeline axis invariants", () => {
  // Fix: e0f1cda4 (#1105)
  it("never overlaps axis labels, runs them past the track or cuts a tick short, from 120px up", () => {
    const label = fc.constantFrom("now", "13:06 queued", "13:07 started", "13:52:10 review ready");
    const scenario = fc
      .record({
        minutes: fc.integer({ min: 3, max: 60 * 72 }),
        markers: fc.array(fc.record({ at: fc.double({ min: 0, max: 1, noNaN: true }), label }), {
          maxLength: 4,
        }),
        trackWidth: fc.integer({ min: MIN_TRACK_PX, max: 900 }),
      })
      .map(({ minutes, markers, trackWidth }) => {
        const span = minutes * 60_000;
        return {
          end: start + span,
          markers: markers.map(
            (marker): TimelineTick => ({ at: start + marker.at * span, label: marker.label }),
          ),
          trackWidth,
        };
      });
    fc.assert(
      fc.property(scenario, ({ end, markers, trackWidth }) => {
        const { container, unmount } = render(
          <Timeline end={end} label="Attempt" lanes={[]} markers={markers} start={start} />,
        );
        const axis = readAxis(container);
        unmount();
        // Every marker stays; only round ticks may drop out.
        expect(axis.filter(({ isTick }) => !isTick)).toHaveLength(markers.length);
        for (const track of [MIN_TRACK_PX, trackWidth]) {
          const visible = axis
            .filter(({ hiddenBelow }) => track >= hiddenBelow)
            .map((text) => ({ ...text, ...extent(text, track) }));
          for (const text of visible) {
            const where = `"${text.text}" on a ${track}px track`;
            expect(text.left, `${where} starts inside`).toBeGreaterThanOrEqual(-0.5);
            expect(text.right, `${where} ends inside`).toBeLessThanOrEqual(track + 0.5);
            if (text.isTick) expect(text.cut, `${where} is cut short`).toBe(false);
          }
          for (const row of new Set(visible.map((text) => text.row))) {
            const inRow = visible
              .filter((text) => text.row === row)
              .sort((a, b) => a.left - b.left);
            for (const [index, next] of inRow.slice(1).entries()) {
              const previous = inRow[index];
              expect(
                next.left,
                `"${next.text}" overlaps "${previous.text}" on a ${track}px track`,
              ).toBeGreaterThanOrEqual(previous.right);
            }
          }
        }
      }),
      { numRuns: 60 },
    );
  });
});

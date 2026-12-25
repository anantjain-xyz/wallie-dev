// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { ChartFigure } from "./chart-figure";

afterEach(cleanup);

const marks = fc
  .array(fc.tuple(fc.nat({ max: 9_999 }), fc.nat({ max: 9_999 })), { minLength: 1, maxLength: 12 })
  .map((points) =>
    points.map((values, index) => ({
      rows: values.map((value, series) => ({ name: `Series ${series}`, value: `${value} runs` })),
      title: `Point ${index}`,
    })),
  );

describe("ChartFigure invariants", () => {
  // Fix: 5b040f51 (#1069)
  it("reads out the point a finger or pen taps, in the phone row and the tooltip, after it lifts", () => {
    fc.assert(
      fc.property(
        marks,
        fc.array(fc.tuple(fc.nat(), fc.constantFrom("touch", "pen")), {
          minLength: 1,
          maxLength: 5,
        }),
        (points, taps) => {
          const { container, unmount } = render(
            <ChartFigure
              chart={
                <svg>
                  {points.map(({ rows, title }) => (
                    <g data-tip={title} data-tip-rows={JSON.stringify(rows)} key={title}>
                      <rect />
                    </g>
                  ))}
                </svg>
              }
              dataKey="runs"
              markCount={points.length}
              table={<table />}
              title="Runs"
            />,
          );
          const figure = container.querySelector("figure")!;
          for (const [pick, pointerType] of taps) {
            const index = pick % points.length;
            const { rows, title } = points[index];
            fireEvent.pointerDown(container.querySelectorAll("rect")[index], { pointerType });
            fireEvent.pointerUp(container.querySelectorAll("rect")[index], { pointerType });
            fireEvent.pointerLeave(figure, { pointerType });

            const phoneRow = screen.getByRole("group", { name: "Values in Runs" });
            const tooltip = figure.querySelector(":scope > [aria-hidden=true]");
            for (const [place, readout] of [
              ["phone row", phoneRow],
              ["tooltip", tooltip],
            ] as const) {
              for (const text of [title, ...rows.flatMap(({ name, value }) => [name, value])])
                expect(readout?.textContent, `${place} after a ${pointerType} tap`).toContain(text);
            }
          }
          unmount();
        },
      ),
      { numRuns: 25 },
    );
  });
});

// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { ColumnChart, LineChart, ScatterChart } from "./charts";

afterEach(cleanup);

const HEIGHT = 200;
const PLOT_HEIGHT = HEIGHT - 32;
/** Average glyph of the 12px phone axis text. */
const CHAR_PX = 6;
/** Plots on phones: a 320px screen leaves about 200px; the `sm` breakpoint ends the range. */
const phonePlot = fc.oneof(fc.integer({ min: 200, max: 260 }), fc.integer({ min: 200, max: 600 }));

const dateLabels = fc
  .tuple(
    fc.integer({ min: 1, max: 24 }),
    fc.integer({ min: 0, max: 300 }),
    fc.constantFrom("day" as const, "range" as const),
  )
  .map(([count, from, style]) =>
    Array.from({ length: count }, (_, index) => {
      const day = (offset: number) =>
        new Date(Date.UTC(2026, 0, 1 + from + offset)).toLocaleDateString("en-US", {
          day: "numeric",
          month: "short",
          timeZone: "UTC",
        });
      return style === "day" ? day(index) : `${day(index * 7)} – ${day(index * 7 + 6)}`;
    }),
  );
const chart = fc.oneof(
  fc.record({ kind: fc.constantFrom("column" as const, "line" as const), labels: dateLabels }),
  fc.record({
    kind: fc.constant("scatter" as const),
    points: fc.array(
      fc.record({
        label: fc.constantFrom("model-a", "model-b"),
        x: fc.double({ min: 0.0001, max: 90_000, noNaN: true }),
        y: fc.double({ min: 0, max: 1, noNaN: true }),
      }),
      { minLength: 1, maxLength: 6 },
    ),
  }),
);
type Chart = typeof chart extends fc.Arbitrary<infer T> ? T : never;

function Drawn({ item, table }: { item: Chart; table?: boolean }) {
  const shared = {
    defaultView: table ? ("table" as const) : ("chart" as const),
    height: HEIGHT,
    title: "Runs",
  };
  if (item.kind === "scatter")
    return (
      <ScatterChart
        {...shared}
        points={item.points}
        xFormat="usd"
        xLabel="Cost"
        yFormat="pct"
        yLabel="Pass rate"
      />
    );
  const Category = item.kind === "column" ? ColumnChart : LineChart;
  return (
    <Category
      {...shared}
      categories={item.labels}
      series={[{ name: "Runs", values: item.labels.map((_, index) => index + 1) }]}
    />
  );
}

/** Where each x-axis label sits on a phone, and the plot width below which it hides. */
function readPhoneAxis(container: HTMLElement) {
  return [...container.querySelectorAll(`svg text[y="${PLOT_HEIGHT + 17}"]`)].map((text) => {
    const classes = text.getAttribute("class") ?? "";
    const query = /max-sm:@max-\[(\d+)px\]:hidden/.exec(classes);
    return {
      anchor: classes.includes("max-sm:[text-anchor:end]")
        ? "end"
        : text.getAttribute("text-anchor"),
      hiddenBelow: /(^| )max-sm:hidden( |$)/.test(classes) ? Infinity : Number(query?.[1] ?? 0),
      position: parseFloat(text.getAttribute("x") ?? "") / 100,
      text: text.textContent ?? "",
    };
  });
}

describe("Insights chart invariants", () => {
  // Fix: 5b040f51 (#1069)
  it.each(["column", "line", "scatter"] as const)(
    "drops x-axis labels of a %s chart on a phone until the rest fit or only the first and last are left",
    (kind) => {
      fc.assert(
        fc.property(
          chart.filter((item) => item.kind === kind),
          phonePlot,
          (item, plot) => {
            const { container, unmount } = render(<Drawn item={item} />);
            const labels = readPhoneAxis(container);
            unmount();
            expect(labels.length).toBeGreaterThan(0);
            const visible = labels.filter(({ hiddenBelow }) => plot >= hiddenBelow);
            expect(visible[0]).toBe(labels[0]);
            expect(visible.at(-1)).toBe(labels.at(-1));
            if (visible.length <= 2) return;
            const placed = visible.map((label) => {
              const width = label.text.length * CHAR_PX;
              const at = label.position * plot;
              const left =
                label.anchor === "start"
                  ? at
                  : label.anchor === "end"
                    ? at - width
                    : at - width / 2;
              return { left, right: left + width, text: label.text };
            });
            for (const [index, next] of placed.slice(1).entries()) {
              const previous = placed[index];
              expect(
                next.left,
                `"${next.text}" overlaps "${previous.text}" in a ${plot}px plot`,
              ).toBeGreaterThanOrEqual(previous.right);
            }
          },
        ),
        { numRuns: 60 },
      );
    },
  );

  // Fix: 5b040f51 (#1069)
  it("contains the screen-reader text of every chart's table inside the table's own scroller", () => {
    fc.assert(
      fc.property(chart, fc.boolean(), (item, table) => {
        const { container, unmount } = render(<Drawn item={item} table={table} />);
        const scrollers = [...container.querySelectorAll(".overflow-x-auto")];
        const escaping = scrollers.flatMap((scroller) =>
          [...scroller.querySelectorAll(".sr-only")].filter((hidden) => {
            // `sr-only` is absolute, so it is laid out against its nearest positioned ancestor.
            const container = hidden.parentElement?.closest(
              ".relative, .absolute, .fixed, .sticky, .sr-only",
            );
            return !container || !scroller.contains(container);
          }),
        );
        const texts = scrollers.map((scroller) => scroller.querySelectorAll(".sr-only").length);
        unmount();
        expect(texts.length).toBeGreaterThan(0);
        expect(Math.min(...texts)).toBeGreaterThan(0);
        expect(escaping.map((element) => element.outerHTML)).toEqual([]);
      }),
      { numRuns: 20 },
    );
  });
});

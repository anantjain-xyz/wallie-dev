// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ColumnChart, LineChart, ScatterChart } from "./charts";

afterEach(cleanup);

const categories = ["1 Jan", "2 Jan", "3 Jan"];

function tableRows(caption: string) {
  const table = screen.getByRole("table", { name: caption });
  return within(table)
    .getAllByRole("row")
    .map((row) => [...row.querySelectorAll("th, td")].map((cell) => cell.textContent));
}

describe("ColumnChart", () => {
  it("names the figure by its title and the SVG by a summary", () => {
    render(
      <ColumnChart
        categories={categories}
        series={[{ name: "Merged", values: [2, 4, 3] }]}
        title="Merged PRs per day"
      />,
    );
    expect(screen.getByRole("figure", { name: "Merged PRs per day" })).toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAccessibleName(
      "Column chart: Merged PRs per day, 3 points from 1 Jan to 3 Jan. The same numbers are in the table.",
    );
  });

  it("draws no legend for one series and a legend for two", () => {
    const { rerender } = render(
      <ColumnChart
        categories={categories}
        series={[{ name: "Merged", values: [1, 2, 3] }]}
        title="One"
      />,
    );
    expect(screen.queryByRole("list", { name: "Series" })).not.toBeInTheDocument();

    rerender(
      <ColumnChart
        categories={categories}
        series={[
          { name: "This period", values: [1, 2, 3] },
          { color: "muted", name: "Previous period", values: [1, 1, 1] },
        ]}
        title="Two"
      />,
    );
    const legend = screen.getByRole("list", { name: "Series" });
    expect(
      within(legend)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["This period", "Previous period"]);
  });

  it("can hide the legend or replace it", () => {
    render(
      <ColumnChart
        categories={categories}
        legend={false}
        series={[
          { name: "A", values: [1, 2, 3] },
          { name: "B", values: [1, 1, 1] },
        ]}
        title="Hidden"
      />,
    );
    expect(screen.queryByRole("list", { name: "Series" })).not.toBeInTheDocument();
  });

  it("renders a table twin with the same numbers, unavailable for gaps and a stacked total", () => {
    render(
      <ColumnChart
        categories={categories}
        categoryTitle="Day (UTC)"
        series={[
          { color: "good", name: "Passed", values: [3, 0, 5] },
          { color: "bad", name: "Failed", values: [1, 2, null] },
        ]}
        stacked
        title="Runs per day"
      />,
    );
    expect(tableRows("Runs per day")).toEqual([
      ["Day (UTC)", "Passed", "Failed", "Total"],
      ["1 Jan", "3", "1", "4"],
      ["2 Jan", "0", "2", "2"],
      ["3 Jan", "5", "unavailable", "unavailable"],
    ]);
  });

  it("draws one bar per available positive value and never one for a gap", () => {
    const { container } = render(
      <ColumnChart
        categories={categories}
        series={[{ name: "Failed", values: [2, null, 0] }]}
        title="Failed runs"
      />,
    );
    // A rounded bar is drawn as two rects (body and squared base).
    expect(container.querySelectorAll("rect.ui-viz-bar")).toHaveLength(2);
  });

  it("mutes the legend key of a 7th uncoloured series, as it mutes its bars", () => {
    const series = Array.from({ length: 7 }, (_, index) => ({
      name: `S${index + 1}`,
      values: [1, 2, 3],
    }));
    render(<ColumnChart categories={categories} series={series} title="Seven" />);
    const keys = within(screen.getByRole("list", { name: "Series" }))
      .getAllByRole("listitem")
      .map((item) => item.querySelector<HTMLElement>("i")?.style.background);
    expect(keys[0]).toBe("var(--viz-1)");
    expect(keys[5]).toBe("var(--viz-6)");
    expect(keys[6]).toBe("var(--viz-muted)");
  });

  it("keeps grouped bars wider than zero when many categories share a narrow plot", () => {
    const many = Array.from({ length: 90 }, (_, index) => `d${index}`);
    const values = many.map(() => 1);
    // Server markup keeps the CSS exactly as written; jsdom rewrites calc(min()).
    const html = renderToStaticMarkup(
      <ColumnChart
        categories={many}
        series={[
          { name: "A", values },
          { name: "B", values },
          { name: "C", values },
        ]}
        title="Dense"
      />,
    );
    const width = /class="ui-viz-bar"[^>]*style="width:calc\(([^"]*?)\);x:/.exec(html)![1]!;
    // Evaluate the CSS length for a 300px plot: px are pixels, % are of the plot width.
    const plot = 300;
    const js = width
      .replace(/min\(/g, "Math.min(")
      .replace(/([\d.]+)px/g, "$1")
      .replace(/([\d.]+)%/g, `($1 * ${plot} / 100)`);
    expect(Function(`return ${js}`)()).toBeGreaterThan(0);
  });

  it("labels markers and reference lines", () => {
    const { container } = render(
      <ColumnChart
        categories={categories}
        markers={[{ index: 1, label: "Release #3" }]}
        reference={{ label: "Limit 5", value: 5 }}
        series={[{ name: "Runs", values: [1, 2, 3] }]}
        title="Runs"
      />,
    );
    expect(container.querySelector(".ui-viz-marker text")).toHaveTextContent("Release #3");
    expect(container.querySelector(".ui-viz-reference text")).toHaveTextContent("Limit 5");
  });

  it("turns a marker label past the middle leftwards on phones only", () => {
    const { container } = render(
      <ColumnChart
        categories={["a", "b", "c", "d"]}
        markers={[{ index: 2, label: "Release #4" }]}
        series={[{ name: "Runs", values: [1, 2, 3, 4] }]}
        title="Runs"
      />,
    );
    const [desktop, phone] = [...container.querySelectorAll(".ui-viz-marker text")];
    expect(desktop).toHaveAttribute("text-anchor", "start");
    expect(desktop).toHaveClass("max-sm:hidden");
    expect(phone).toHaveAttribute("text-anchor", "end");
    expect(phone!.parentElement).toHaveClass("sm:hidden");
  });

  it("puts tooltip rows on each category", () => {
    const { container } = render(
      <ColumnChart
        categories={categories}
        format="usd"
        series={[{ name: "Spend", values: [1.5, null, 2] }]}
        title="Spend per day (USD)"
      />,
    );
    const second = container.querySelectorAll("[data-tip]")[1]!;
    expect(second).toHaveAttribute("data-tip", "2 Jan");
    expect(JSON.parse(second.getAttribute("data-tip-rows")!)).toEqual([
      { color: "var(--viz-1)", name: "Spend", value: "unavailable" },
    ]);
  });

  it("switches between the chart and the table", () => {
    const { container } = render(
      <ColumnChart
        categories={categories}
        series={[{ name: "Runs", values: [1, 2, 3] }]}
        title="Runs"
      />,
    );
    const table = screen.getByRole("table", { name: "Runs" });
    expect(table.parentElement?.parentElement).toHaveClass("sr-only");

    fireEvent.click(screen.getByRole("button", { name: "Show Runs as a table" }));
    expect(table.parentElement?.parentElement).not.toHaveClass("sr-only");
    expect(container.querySelector("svg[role=img]")?.parentElement?.parentElement).toHaveClass(
      "hidden",
    );

    fireEvent.click(screen.getByRole("button", { name: "Show Runs as a chart" }));
    expect(table.parentElement?.parentElement).toHaveClass("sr-only");
  });

  it("reads out a tapped column on phones and steps with previous and next", () => {
    const { container } = render(
      <ColumnChart
        categories={categories}
        series={[
          { name: "This period", values: [2, 4, 3] },
          { color: "muted", name: "Previous period", values: [1, null, 2] },
        ]}
        title="Runs"
      />,
    );
    const readout = screen.getByRole("group", { name: "Values in Runs" });
    expect(readout).toHaveClass("sm:hidden");
    expect(readout).toHaveTextContent("Tap for exact values");

    const columns = container.querySelectorAll("[data-tip]");
    fireEvent.pointerDown(columns[1]!.querySelector("rect")!, { pointerType: "touch" });
    expect(readout).toHaveTextContent("2 Jan This period 4 Previous period unavailable");
    expect(columns[1]).toHaveAttribute("data-selected");

    fireEvent.click(within(readout).getByRole("button", { name: "Next point" }));
    expect(readout).toHaveTextContent("3 Jan This period 3 Previous period 2");
    expect(columns[1]).not.toHaveAttribute("data-selected");
    expect(columns[2]).toHaveAttribute("data-selected");
    expect(within(readout).getByRole("button", { name: "Next point" })).toBeDisabled();

    fireEvent.click(within(readout).getByRole("button", { name: "Previous point" }));
    expect(readout).toHaveTextContent("2 Jan");

    // A lifted finger keeps the selection; a mouse leaving does not touch it.
    fireEvent.pointerLeave(container.querySelector("figure")!, { pointerType: "touch" });
    expect(readout).toHaveTextContent("2 Jan");

    // Tapping the plot away from a mark clears it.
    fireEvent.pointerDown(container.querySelector("svg[role=img]")!, { pointerType: "touch" });
    expect(readout).toHaveTextContent("Tap for exact values");
    expect(container.querySelector("[data-selected]")).toBeNull();
  });

  it("starts previous and next from the ends and drops the read-out in the table view", () => {
    render(
      <ColumnChart
        categories={categories}
        series={[{ name: "Runs", values: [1, 2, 3] }]}
        title="Runs"
      />,
    );
    const readout = screen.getByRole("group", { name: "Values in Runs" });
    fireEvent.click(within(readout).getByRole("button", { name: "Previous point" }));
    expect(readout).toHaveTextContent("3 Jan Runs 3");
    fireEvent.click(screen.getByRole("button", { name: "Show Runs as a table" }));
    expect(screen.queryByRole("group", { name: "Values in Runs" })).not.toBeInTheDocument();
  });

  it("drops a reading when the plotted data changes", () => {
    const chart = (values: number[]) => (
      <ColumnChart categories={categories} series={[{ name: "Runs", values }]} title="Runs" />
    );
    const { container, rerender } = render(chart([1, 2, 3]));
    const readout = screen.getByRole("group", { name: "Values in Runs" });
    fireEvent.pointerDown(container.querySelectorAll("[data-tip]")[1]!.querySelector("rect")!, {
      pointerType: "touch",
    });
    expect(readout).toHaveTextContent("2 Jan Runs 2");

    rerender(chart([1, 2, 3]));
    expect(readout).toHaveTextContent("2 Jan Runs 2");

    rerender(chart([5, 6, 7]));
    expect(readout).toHaveTextContent("Tap for exact values");
    expect(container.querySelector("[data-selected]")).toBeNull();
    fireEvent.pointerDown(container.querySelectorAll("[data-tip]")[1]!.querySelector("rect")!, {
      pointerType: "touch",
    });
    expect(readout).toHaveTextContent("2 Jan Runs 6");
  });

  it("keeps the hover tooltip for a mouse", () => {
    const { container } = render(
      <ColumnChart
        categories={categories}
        series={[{ name: "Runs", values: [1, 2, 3] }]}
        title="Runs"
      />,
    );
    const figure = container.querySelector("figure")!;
    fireEvent.pointerMove(container.querySelectorAll("[data-tip] rect")[0]!, {
      pointerType: "mouse",
    });
    const tip = figure.querySelector("div[aria-hidden=true].absolute");
    expect(tip).toHaveTextContent("1 JanRuns1");
    expect(tip).not.toHaveClass("max-sm:hidden");
    expect(screen.getByRole("group", { name: "Values in Runs" })).toHaveTextContent(
      "Tap for exact values",
    );
    fireEvent.pointerLeave(figure, { pointerType: "mouse" });
    expect(figure.querySelector("div[aria-hidden=true].absolute")).toBeNull();
  });

  it("thins crowded axis labels on narrow phone plots and ends the last one at its column", () => {
    const { container } = render(
      <ColumnChart
        categories={["5 Oct", "12 Oct", "19 Oct", "26 Oct (3 days)"]}
        series={[{ name: "Merged", values: [14, 19, 22, 9] }]}
        title="Merged PRs per week"
      />,
    );
    const labels = [...container.querySelectorAll("svg[role=img] > g > text")].filter(
      (node) => node.getAttribute("y") === String(200 - 32 + 17),
    );
    expect(labels.map((node) => node.getAttribute("class"))).toEqual([
      null,
      "max-sm:@max-[480px]:hidden",
      "max-sm:@max-[480px]:hidden",
      "max-sm:[text-anchor:end]",
    ]);
    // Desktop keeps the centred labels.
    expect(labels.every((node) => node.getAttribute("text-anchor") === "middle")).toBe(true);
  });

  it("can start in the table view", () => {
    render(
      <ColumnChart
        categories={categories}
        defaultView="table"
        series={[{ name: "Runs", values: [1, 2, 3] }]}
        title="Runs"
      />,
    );
    expect(screen.getByRole("button", { name: "Show Runs as a chart" })).toHaveTextContent("Chart");
  });
});

describe("LineChart", () => {
  it("breaks the line at gaps instead of drawing zero", () => {
    const { container } = render(
      <LineChart
        categories={["a", "b", "c", "d", "e"]}
        series={[{ area: true, name: "Median", values: [1, 2, null, 3, 4] }]}
        title="Median duration"
      />,
    );
    const paths = [...container.querySelectorAll("path")].map((path) => path.getAttribute("d"));
    const line = paths.find((d) => d && !d.includes("Z"))!;
    expect(line.match(/M/g)).toHaveLength(2);
    const area = paths.find((d) => d?.includes("Z"))!;
    expect(area.match(/Z/g)).toHaveLength(2);
    expect(tableRows("Median duration")[3]).toEqual(["c", "unavailable"]);
  });

  it("draws a previous period dashed and keys it as dashed in the legend", () => {
    const { container } = render(
      <LineChart
        categories={categories}
        format="dur"
        series={[
          { name: "This period", values: [60, 120, 180] },
          { color: "muted", dashed: true, name: "Previous 7 days", values: [90, 90, 90] },
        ]}
        title="Median run duration per day"
      />,
    );
    expect(container.querySelector('path[stroke-dasharray="4 4"]')).toHaveAttribute(
      "stroke",
      "var(--viz-muted)",
    );
    expect(
      screen.getByRole("list", { name: "Series" }).querySelector("line[stroke-dasharray]"),
    ).not.toBeNull();
    expect(tableRows("Median run duration per day")[1]).toEqual(["1 Jan", "1m", "2m"]);
  });

  it("marks only the latest point of non-muted series", () => {
    const { container } = render(
      <LineChart
        categories={categories}
        series={[
          { name: "Now", values: [1, 2, 3] },
          { color: "muted", name: "Before", values: [1, 1, 1] },
        ]}
        title="Two lines"
      />,
    );
    expect(container.querySelectorAll("circle.ui-viz-dot")).toHaveLength(1);
  });
});

describe("ScatterChart", () => {
  const points = [
    { emphasis: true, frontier: true, label: "cheap", note: "Recommended", x: 0.2, y: 0.84 },
    { frontier: true, label: "baseline", x: 0.7, y: 0.9 },
    { label: "beaten", x: 0.5, y: 0.7 },
  ];

  it("lists every point in the table twin with notes", () => {
    render(
      <ScatterChart
        pointTitle="Configuration"
        points={points}
        title="Pass rate against cost per trial (USD)"
        xFormat="usd"
        xLabel="Cost per trial"
        yFormat="pct"
        yLabel="Pass rate"
      />,
    );
    expect(tableRows("Pass rate against cost per trial (USD)")).toEqual([
      ["Configuration", "Cost per trial", "Pass rate", "Note"],
      ["cheap", "$0.20", "84%", "Recommended"],
      ["baseline", "$0.70", "90%", ""],
      ["beaten", "$0.50", "70%", ""],
    ]);
  });

  it("draws points that share a label without a duplicate-key warning", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { container } = render(
      <ScatterChart
        points={[
          { label: "same", x: 0.1, y: 0.5 },
          { label: "same", x: 0.2, y: 0.6 },
        ]}
        title="Repeated labels"
        xFormat="usd"
        xLabel="Cost"
        yFormat="pct"
        yLabel="Pass rate"
      />,
    );
    expect(container.querySelectorAll('[data-tip="same"]')).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("joins frontier points with a step line and rings the emphasised point", () => {
    const { container } = render(
      <ScatterChart
        points={points}
        title="Quality against cost"
        xFormat="usd"
        xLabel="Cost"
        yFormat="pct"
        yLabel="Pass rate"
      />,
    );
    const step = [...container.querySelectorAll("path")].find((path) =>
      path.getAttribute("d")?.includes("H"),
    );
    expect(step).toBeDefined();
    expect(container.querySelectorAll('circle[r="9.5"]')).toHaveLength(1);
    // Labels: both frontier points; the beaten point is unlabelled.
    const labels = [...container.querySelectorAll("text.ui-viz-label")].map(
      (node) => node.textContent,
    );
    expect(labels).toEqual(["cheap", "baseline"]);
    // No legend unless the caller passes one.
    expect(screen.queryByRole("list", { name: "Series" })).not.toBeInTheDocument();
  });
});

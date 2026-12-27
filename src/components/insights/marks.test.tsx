// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Legend } from "./legend";
import { changeSentiment, Dumbbell, Meter, RangeMark, RankedBars, SegmentBar } from "./marks";

afterEach(cleanup);

describe("Meter", () => {
  it("exposes the ratio as a meter", () => {
    render(<Meter label="Candidate sessions" max={20} target={20} value={11} />);
    const meter = screen.getByRole("meter", { name: "Candidate sessions" });
    expect(meter).toHaveAttribute("aria-valuenow", "11");
    expect(meter).toHaveAttribute("aria-valuemax", "20");
    expect(meter).toHaveAttribute("aria-valuetext", "11 of 20");
  });

  it("clamps an overrun to the limit but still says the real value", () => {
    render(<Meter label="Repairs" max={3} value={4} />);
    const meter = screen.getByRole("meter");
    expect(meter).toHaveAttribute("aria-valuenow", "3");
    expect(meter).toHaveAttribute("aria-valuetext", "4 of 3");
  });

  it("keeps aria-valuenow within the bounds for a negative value", () => {
    render(<Meter label="Balance" max={10} value={-2} />);
    const meter = screen.getByRole("meter");
    expect(meter).toHaveAttribute("aria-valuenow", "0");
    expect(meter).toHaveAttribute("aria-valuetext", "−2 of 10");
  });

  it.each([
    [null, 20],
    [5, null],
    [5, 0],
  ])("says unavailable for value %s of %s", (value, max) => {
    render(<Meter label="Budget" max={max} value={value} />);
    expect(screen.queryByRole("meter")).not.toBeInTheDocument();
    expect(screen.getByText("unavailable")).toBeInTheDocument();
  });
});

describe("SegmentBar", () => {
  it("names every part, including unavailable ones", () => {
    render(
      <SegmentBar
        label="Merged PRs by outcome"
        segments={[
          { label: "merged", value: 46 },
          { label: "closed", value: 22 },
          { label: "open", value: null },
        ]}
      />,
    );
    expect(screen.getByRole("img")).toHaveAccessibleName(
      "Merged PRs by outcome: merged 46, closed 22, open unavailable",
    );
  });

  it("shows what is left of a limit", () => {
    const { container } = render(
      <SegmentBar
        format="dur"
        label="Execution time"
        segments={[
          { color: "muted", label: "Earlier runs", value: 600 },
          { label: "This attempt", value: 1_200 },
        ]}
        total={3_600}
      />,
    );
    expect(screen.getByRole("img")).toHaveAccessibleName(
      "Execution time: Earlier runs 10m, This attempt 20m, 30m left of 1h",
    );
    expect(container.querySelector<HTMLElement>(".bg-control-muted")?.style.flexGrow).toBe("50");
  });

  it("fills the track when the total is a fraction", () => {
    const { container } = render(
      <SegmentBar
        format="num"
        label="Hours"
        segments={[{ label: "Used", value: 0.25 }]}
        total={0.5}
      />,
    );
    const [used, rest] = container.querySelectorAll<HTMLElement>("[role=img] > span");
    // Grow factors below 1 in total would leave half the track unpainted.
    expect(used?.style.flexGrow).toBe("50");
    expect(rest?.style.flexGrow).toBe("50");
  });

  it("prints labels inside tall segments", () => {
    render(<SegmentBar label="Outcome" segments={[{ label: "merged", value: 9 }]} size="tall" />);
    expect(screen.getByText("9 merged")).toBeInTheDocument();
  });
});

describe("RankedBars", () => {
  it("is a table that keeps each number with its label", () => {
    render(
      <RankedBars
        label="Failed runs by stage"
        rows={[
          {
            href: "/runs?stage=build",
            label: "build",
            note: "of 58",
            previous: 6,
            value: 11,
          },
          { label: "deploy", value: null },
        ]}
      />,
    );
    const table = screen.getByRole("table", { name: "Failed runs by stage" });
    const rows = within(table).getAllByRole("row");
    expect(within(rows[1]!).getByRole("rowheader")).toHaveTextContent("build");
    const titleLink = within(rows[1]!).getByRole("link", { name: "build" });
    expect(titleLink).toHaveAttribute("href", "/runs?stage=build");
    expect(titleLink.className).not.toMatch(/\bunderline\b/);
    expect(titleLink).toHaveClass("hover:text-accent");
    expect(rows[1]).toHaveTextContent("11of 58, previous period 6");
    expect(rows[2]).toHaveTextContent("unavailable");
  });

  it("scales bars to the largest value or previous value", () => {
    const { container } = render(
      <RankedBars
        label="By model"
        rows={[
          { label: "a", previous: 20, value: 10 },
          { label: "b", value: 5 },
        ]}
      />,
    );
    const bars = container.querySelectorAll<HTMLElement>("td[aria-hidden] span span");
    expect(bars[0]).toHaveStyle({ width: "50%" });
    expect(bars[1]).toHaveStyle({ left: "calc(100% - 1px)" });
    expect(bars[2]).toHaveStyle({ width: "25%" });
  });

  it("shows headers and extra columns on request", () => {
    render(
      <RankedBars
        barHeader="Merged PRs"
        columns={[{ label: "Runs per merged PR", numeric: true }]}
        label="Merged PRs by model"
        nameHeader="Model"
        rows={[{ cells: ["2.5"], label: "model-a", value: 24 }]}
        showHeader
        valueHeader="Now"
      />,
    );
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Model",
      "Merged PRs",
      "Now",
      "Runs per merged PR",
    ]);
    expect(screen.getByRole("cell", { name: "2.5" })).toHaveClass("text-right");
  });
});

describe("Dumbbell", () => {
  it.each([
    [0.7, 0.8, "higher", "good"],
    [0.7, 0.6, "higher", "bad"],
    [0.3, 0.2, "lower", "good"],
    [0.3, 0.3, "higher", "neutral"],
    [0.3, 0.5, "neither", "neutral"],
  ] as const)("judges %s → %s with %s better as %s", (before, after, better, sentiment) => {
    expect(changeSentiment(before, after, better)).toBe(sentiment);
  });

  it("says the change and whether it is better", () => {
    render(<Dumbbell after={0.64} before={0.79} better="higher" label="Approval rate" />);
    expect(screen.getByRole("img")).toHaveAccessibleName("Approval rate: 79% to 64%, worse");
  });

  it("says unavailable when either end is unknown", () => {
    render(<Dumbbell after={null} before={0.79} better="higher" label="Approval rate" />);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("unavailable")).toBeInTheDocument();
  });
});

describe("RangeMark", () => {
  it("names the value, its range and the reference", () => {
    render(
      <RangeMark
        high={0.92}
        label="Pass rate"
        low={0.83}
        min={0.5}
        reference={0.8}
        value={0.861}
      />,
    );
    expect(screen.getByRole("img")).toHaveAccessibleName(
      "Pass rate: 86%, range 83% to 92%, reference 80%",
    );
  });
});

describe("Legend", () => {
  it("lists keys with optional counts and hides the swatches", () => {
    const { container } = render(
      <Legend
        items={[
          { label: "Measured", shape: "dot", value: 131 },
          { color: "muted", label: "No cost yet", shape: "dot", value: 5 },
        ]}
        label="Cost coverage"
      />,
    );
    const list = screen.getByRole("list", { name: "Cost coverage" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Measured131", "No cost yet5"]);
    expect(container.querySelectorAll('i[aria-hidden="true"]')).toHaveLength(2);
  });

  it("renders nothing without items", () => {
    const { container } = render(<Legend items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

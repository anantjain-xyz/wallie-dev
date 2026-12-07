// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Legend } from "./legend";
import {
  changeSentiment,
  Dumbbell,
  heatLevel,
  HeatStrip,
  Meter,
  RangeMark,
  RankedBars,
  SegmentBar,
  StepTrack,
} from "./marks";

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

describe("StepTrack", () => {
  it("names each step's state", () => {
    render(
      <StepTrack
        caption="2 of 3 · Qualification"
        label="Proposal progress"
        steps={[
          { label: "Evidence", state: "done" },
          { label: "Qualification", state: "failed" },
          { label: "Adoption", state: "upcoming" },
        ]}
      />,
    );
    expect(screen.getByRole("img")).toHaveAccessibleName(
      "Proposal progress: Evidence done, Qualification failed, Adoption not reached",
    );
    expect(screen.getByText("2 of 3 · Qualification")).toBeInTheDocument();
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
            share: 0.19,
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
    expect(rows[1]).toHaveTextContent("1119%of 58, previous period 6");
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

describe("HeatStrip", () => {
  it("maps values to five levels", () => {
    expect(heatLevel(0, 10)).toBe(0);
    expect(heatLevel(1, 10)).toBe(1);
    expect(heatLevel(5, 10)).toBe(3);
    expect(heatLevel(10, 10)).toBe(5);
    expect(heatLevel(3, 0)).toBe(0);
  });

  it("reports the observed peak when the ramp maximum is set higher", () => {
    render(
      <HeatStrip
        cells={[
          { label: "1 Jan", value: 0 },
          { label: "2 Jan", value: 4 },
          { label: "3 Jan", value: null },
        ]}
        label="Failed runs per day"
        max={10}
      />,
    );
    expect(screen.getByRole("img")).toHaveAccessibleName(
      "Failed runs per day: 3 cells, highest 4 on 2 Jan, 1 unavailable",
    );
  });

  it("lists every reading for screen readers, outside the image", () => {
    render(
      <HeatStrip
        cells={[
          { label: "13:02", value: 3 },
          { label: "13:07", value: null },
        ]}
        label="Events per 5 min"
      />,
    );
    const list = screen.getByRole("list", { name: "Events per 5 min, each value" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["13:02: 3", "13:07: unavailable"]);
    expect(screen.getByRole("img")).not.toContainElement(list);
  });

  it("summarises the peak and counts unavailable cells", () => {
    const { container } = render(
      <HeatStrip
        cells={[
          { label: "1 Jan", value: 0 },
          { label: "2 Jan", value: 4 },
          { label: "3 Jan", value: null },
        ]}
        label="Failed runs per day"
      />,
    );
    expect(screen.getByRole("img")).toHaveAccessibleName(
      "Failed runs per day: 3 cells, highest 4 on 2 Jan, 1 unavailable",
    );
    const cells = container.querySelectorAll("i");
    expect(cells[0]).toHaveStyle({ background: "var(--control-muted)" });
    expect(cells[1]).toHaveStyle({ background: "var(--viz-seq-5)" });
    expect(cells[2]).toHaveClass("border-dashed");
    expect(cells[2]).toHaveAttribute("title", "3 Jan: unavailable");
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

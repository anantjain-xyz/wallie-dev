// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { compareMeasures, Delta, Sparkline, StatTile, StatTiles } from "./stat-tiles";

afterEach(cleanup);

describe("compareMeasures", () => {
  it("returns direction, magnitude and whether it is good", () => {
    expect(compareMeasures(46, 37, { better: "higher" })).toEqual({
      direction: "up",
      sentiment: "good",
      text: "9",
    });
    expect(compareMeasures(7_200, 9_000, { better: "lower", format: "dur" })).toEqual({
      direction: "down",
      sentiment: "good",
      text: "30m",
    });
    expect(compareMeasures(0.135, 0.082, { better: "lower", mode: "points" })).toEqual({
      direction: "up",
      sentiment: "bad",
      text: "5.3 pts",
    });
    expect(compareMeasures(120, 100, { better: "neither", mode: "relative" })).toEqual({
      direction: "up",
      sentiment: "neutral",
      text: "20%",
    });
    expect(compareMeasures(5, 5, { better: "higher" })).toEqual({
      direction: "flat",
      sentiment: "neutral",
      text: "0",
    });
  });

  it("never compares against an unknown", () => {
    expect(compareMeasures(null, 3, { better: "higher" })).toBeNull();
    expect(compareMeasures(3, undefined, { better: "higher" })).toBeNull();
    expect(compareMeasures(3, 0, { better: "higher", mode: "relative" })).toBeNull();
  });
});

describe("Delta", () => {
  it("speaks the direction and judgement the arrow and colour show", () => {
    const { container } = render(
      <Delta direction="down" sentiment="bad" text="2.8 pts" versus="vs baseline 89%" />,
    );
    expect(container).toHaveTextContent("Down 2.8 pts, worse vs baseline 89%");
    expect(screen.getByText("↓")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("2.8 pts", { exact: false }).closest("span")).toHaveClass(
      "text-danger",
    );
  });

  it("stays muted when the direction is neither good nor bad", () => {
    const { container } = render(<Delta direction="flat" text="0" />);
    expect(container.firstElementChild?.firstElementChild).toHaveClass("text-muted");
  });
});

describe("StatTile", () => {
  it("renders label, value with unit, delta and note in a list item", () => {
    render(
      <StatTiles label="Outcomes">
        <StatTile
          delta={{
            direction: "up",
            sentiment: "good",
            text: "9",
            versus: "vs previous 30 days (37)",
          }}
          label="Merged PRs"
          note="Each PR counted once"
          unit="%"
          value="46"
        />
      </StatTiles>,
    );
    const list = screen.getByRole("list", { name: "Outcomes" });
    const tile = within(list).getByRole("listitem");
    expect(tile).toHaveTextContent(
      "Merged PRs 46% ↑Up 9, better vs previous 30 days (37) Each PR counted once",
    );
  });

  it("says Unavailable for an unknown value and never shows zero", () => {
    render(
      <StatTiles>
        <StatTile
          label="Cost"
          note="This harness does not report cost. This is not $0."
          value={null}
        />
      </StatTiles>,
    );
    expect(screen.getByText("Unavailable")).toHaveClass("text-muted");
    expect(screen.getByRole("listitem")).not.toHaveTextContent(/\b0\b(?!\.)/);
  });

  it("links the whole tile when it has an href", () => {
    render(
      <StatTiles>
        <StatTile href="#throughput" label="Merged PRs" value="46" />
      </StatTiles>,
    );
    expect(screen.getByRole("link", { name: "Merged PRs 46" })).toHaveAttribute(
      "href",
      "#throughput",
    );
  });

  it("uses the hero size only when asked", () => {
    render(
      <StatTiles>
        <StatTile hero label="Merged PRs" value="46" />
        <StatTile label="Reverted" value="1" />
      </StatTiles>,
    );
    expect(screen.getByText("46")).toHaveClass("text-[48px]");
    expect(screen.getByText("1")).toHaveClass("text-[26px]");
  });

  it("keeps two columns on phones, with the hero across both", () => {
    render(
      <StatTiles label="Outcomes">
        <StatTile hero label="Merged PRs" value="46" />
        <StatTile label="Reverted" value="1" />
      </StatTiles>,
    );
    const list = screen.getByRole("list", { name: "Outcomes" });
    expect(list).toHaveClass("grid-cols-2", "sm:grid-cols-[repeat(auto-fit,minmax(170px,1fr))]");
    const [hero, plain] = within(list).getAllByRole("listitem");
    expect(hero).toHaveClass("max-sm:col-span-2");
    expect(plain).not.toHaveClass("max-sm:col-span-2");
    expect(screen.getByText("46")).toHaveClass("max-sm:text-[28px]");
    expect(screen.getByText("1")).toHaveClass("max-sm:text-[22px]");
    expect(screen.getByText("Reverted")).toHaveClass("max-sm:line-clamp-2");
  });

  it("says Unavailable at body size on phones", () => {
    render(
      <StatTiles>
        <StatTile label="Cost" note="Not reported." value={null} />
      </StatTiles>,
    );
    expect(screen.getByText("Unavailable")).toHaveClass("text-[26px]", "max-sm:text-[15px]");
  });

  it("states a shared comparison once on phones and hides it on each delta there", () => {
    render(
      <StatTiles comparison="vs previous 21 days" label="Outcomes">
        <StatTile
          delta={{ direction: "up", sentiment: "good", text: "12", versus: "vs previous 21 days" }}
          label="Merged PRs"
          value="64"
        />
      </StatTiles>,
    );
    const caption = screen.getByText("vs previous 21 days", { selector: "p" });
    expect(caption).toHaveClass("sm:hidden");
    expect(screen.getByRole("list", { name: "Outcomes" })).toHaveAttribute("data-comparison");
    expect(screen.getByText("vs previous 21 days", { selector: "li span" })).toHaveClass(
      "max-sm:group-data-[comparison]/tiles:hidden",
    );
  });

  it("draws no comparison caption unless asked", () => {
    const { container } = render(
      <StatTiles label="Outcomes">
        <StatTile label="Merged PRs" value="64" />
      </StatTiles>,
    );
    expect(container.querySelector("p")).toBeNull();
    expect(screen.getByRole("list", { name: "Outcomes" })).not.toHaveAttribute("data-comparison");
  });

  it("renders a meter with its accessible value", () => {
    render(
      <StatTiles>
        <StatTile
          label="Ready"
          meter={{ label: "Failed runs ready to investigate", max: 96, value: 47 }}
          value="3"
        />
      </StatTiles>,
    );
    expect(screen.getByRole("meter", { name: "Failed runs ready to investigate" })).toHaveAttribute(
      "aria-valuetext",
      "47 of 96",
    );
  });
});

describe("Sparkline", () => {
  it("is decorative by default and skips gaps", () => {
    const { container } = render(<Sparkline values={[1, null, 3, 4]} />);
    const svg = container.querySelector("svg")!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg.querySelector("path")!.getAttribute("d")!.match(/M/g)).toHaveLength(2);
  });

  it("is named when it carries information alone", () => {
    render(<Sparkline label="Failed runs, last 8 weeks" values={[1, 2]} />);
    expect(screen.getByRole("img", { name: "Failed runs, last 8 weeks" })).toBeInTheDocument();
  });

  it("includes zero at the top of a zero-based scale for negative values", () => {
    const { container } = render(<Sparkline height={24} values={[-10, -5]} />);
    const d = container.querySelector("path")!.getAttribute("d")!;
    const ys = [...d.matchAll(/[ML]\s*[\d.]+[ ,]([\d.]+)/g)].map((match) => Number(match[1]));
    // Height 24 with 3px insets: -10 at the bottom (21), -5 halfway to zero (12), not the top (3).
    expect(ys).toEqual([21, 12]);
  });

  it("draws nothing with fewer than two known points", () => {
    const { container } = render(<Sparkline values={[null, 3]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

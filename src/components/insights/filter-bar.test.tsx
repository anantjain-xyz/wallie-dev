// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";

import { FilterBar, FilterButton, FilterChip, Freshness, SegmentedControl } from "./filter-bar";
import { FilterSelect } from "./filter-select";

afterEach(cleanup);

const controlHeight = FILTER_CONTROL_CLASS.split(" ").filter((token) => token.includes("h-"));

describe("FilterBar", () => {
  it("groups the controls and puts freshness under them, outside the control row", () => {
    render(
      <FilterBar
        freshness={<Freshness>Data current as of 2 Jan, 10:00 UTC</Freshness>}
        label="Run filters"
      >
        <FilterButton>Clear</FilterButton>
      </FilterBar>,
    );
    const group = screen.getByRole("group", { name: "Run filters" });
    const row = screen.getByRole("button", { name: "Clear" }).parentElement!;
    const caption = screen.getByText("Data current as of 2 Jan, 10:00 UTC");
    expect(group).toContainElement(caption);
    expect(row).not.toContainElement(caption);
    expect(group).toHaveClass("rounded-panel", "bg-panel");
  });

  it("drops the rules above and below in the plain variant", () => {
    render(
      <FilterBar label="Reporting filters" variant="plain">
        <FilterButton>Clear</FilterButton>
      </FilterBar>,
    );
    const group = screen.getByRole("group", { name: "Reporting filters" });
    expect(group).not.toHaveClass("border-y");
    expect(group).not.toHaveClass("py-3");
    expect(group).toHaveClass("mb-6");
  });
});

describe("filter row height", () => {
  it("gives chips, buttons, segmented controls and selects the same control height", () => {
    render(
      <>
        <FilterChip count={3} pressed={false}>
          Open
        </FilterChip>
        <FilterButton>Clear</FilterButton>
        <SegmentedControl items={[{ label: "7d", value: "7d" }]} label="Period" value="7d" />
        <FilterSelect label="Stage" options={[{ label: "Any", value: "" }]} value="" />
      </>,
    );
    const controls = [
      screen.getByRole("button", { name: /Open/ }),
      screen.getByRole("button", { name: "Clear" }),
      screen.getByRole("group", { name: "Period" }),
      screen.getByRole("combobox"),
    ];
    for (const control of controls) expect(control).toHaveClass(...controlHeight);
    // The shared chip class is 32px elsewhere; the kit overrides it here only.
    expect(controls[0]).toHaveClass("ui-filter-chip");
  });
});

describe("FilterChip", () => {
  it("is a toggle button with its count", () => {
    const onClick = vi.fn();
    render(
      <FilterChip count={8} onClick={onClick} pressed>
        Open
      </FilterChip>,
    );
    const chip = screen.getByRole("button", { name: "Open 8" });
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(chip).toHaveClass("ui-filter-chip-active");
    fireEvent.click(chip);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("renders as a link with aria-current when it has an href", () => {
    render(
      <>
        <FilterChip count={2} href="?state=dismissed" pressed>
          Dismissed
        </FilterChip>
        <FilterChip href="?state=split" pressed={false}>
          Split
        </FilterChip>
      </>,
    );
    expect(screen.getByRole("link", { name: "Dismissed 2" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(screen.getByRole("link", { name: "Split" })).not.toHaveAttribute("aria-current");
  });

  it("omits an unavailable count rather than showing zero", () => {
    render(
      <FilterChip count={null} pressed={false}>
        Stuck
      </FilterChip>,
    );
    expect(screen.getByRole("button")).toHaveAccessibleName("Stuck");
  });
});

describe("SegmentedControl", () => {
  it("uses pressed buttons and reports the chosen value", () => {
    const onValueChange = vi.fn();
    render(
      <SegmentedControl
        items={[
          { label: "7d", value: "7d" },
          { label: "30d", value: "30d" },
        ]}
        label="Period"
        onValueChange={onValueChange}
        value="30d"
      />,
    );
    const group = screen.getByRole("group", { name: "Period" });
    expect(within(group).getByRole("button", { name: "30d" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(group).getByRole("button", { name: "7d" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    fireEvent.click(within(group).getByRole("button", { name: "7d" }));
    expect(onValueChange).toHaveBeenCalledWith("7d");
  });

  it("announces a panel a button option opens, and only for that option", () => {
    const items = (expanded: boolean) => [
      { label: "7d", value: "7d" },
      { controls: "dates", expanded, label: "Custom", value: "custom" },
    ];
    const { rerender } = render(
      <SegmentedControl items={items(false)} label="Period" value="7d" />,
    );
    const custom = screen.getByRole("button", { name: "Custom" });
    expect(custom).toHaveAttribute("aria-expanded", "false");
    expect(custom).not.toHaveAttribute("aria-controls");
    expect(screen.getByRole("button", { name: "7d" })).not.toHaveAttribute("aria-expanded");
    rerender(<SegmentedControl items={items(true)} label="Period" value="7d" />);
    expect(custom).toHaveAttribute("aria-expanded", "true");
    expect(custom).toHaveAttribute("aria-controls", "dates");
  });

  it("uses links with aria-current for server pages", () => {
    render(
      <SegmentedControl
        items={[
          { href: "?range=7d", label: "7d", value: "7d" },
          { href: "?range=30d", label: "30d", value: "30d" },
        ]}
        label="Period"
        value="7d"
      />,
    );
    expect(screen.getByRole("link", { name: "7d" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("link", { name: "30d" })).toHaveAttribute("href", "?range=30d");
  });
});

describe("FilterSelect", () => {
  it("names the combobox by its label and current value", () => {
    render(
      <FilterSelect
        label="Compare"
        options={[
          { label: "Previous 30 days", value: "previous" },
          { label: "No comparison", value: "none" },
        ]}
        value="previous"
      />,
    );
    expect(screen.getByRole("combobox")).toHaveAccessibleName("Compare Previous 30 days");
  });

  it("reports a new choice", () => {
    const onValueChange = vi.fn();
    render(
      <FilterSelect
        label="Stage"
        onValueChange={onValueChange}
        options={[
          { label: "Any", value: "" },
          { label: "build", value: "build" },
        ]}
        value=""
      />,
    );
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("option", { name: "build" }));
    expect(onValueChange).toHaveBeenCalledWith("build");
  });

  it("shows the default again after its form resets", () => {
    const { container } = render(
      <form>
        <FilterSelect
          defaultValue="previous"
          label="Compare"
          name="compare"
          options={[
            { label: "Previous 30 days", value: "previous" },
            { label: "No comparison", value: "none" },
          ]}
        />
      </form>,
    );
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("option", { name: "No comparison" }));
    expect(screen.getByRole("combobox")).toHaveAccessibleName("Compare No comparison");
    act(() => container.querySelector("form")!.reset());
    expect(screen.getByRole("combobox")).toHaveAccessibleName("Compare Previous 30 days");
    expect(new FormData(container.querySelector("form")!).get("compare")).toBe("previous");
  });
});

describe("disabled link variants", () => {
  it("render disabled buttons instead of links", () => {
    render(
      <>
        <FilterChip disabled href="?status=open" pressed={false}>
          Open
        </FilterChip>
        <FilterButton disabled href="?">
          Clear
        </FilterButton>
        <SegmentedControl
          disabled
          items={[{ href: "?period=7d", label: "7d", value: "7d" }]}
          label="Period"
          value="7d"
        />
      </>,
    );
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Open" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "7d" })).toBeDisabled();
  });
});

describe("FilterButton", () => {
  it("keeps the accessible name and handlers on its link variant", () => {
    const onClick = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <FilterButton aria-label="Clear filters" href="?" id="clear" onClick={onClick}>
        <svg aria-hidden="true" />
      </FilterButton>,
    );
    const link = screen.getByRole("link", { name: "Clear filters" });
    expect(link).toHaveAttribute("id", "clear");
    fireEvent.click(link);
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe("Freshness", () => {
  it("keeps the state in text and adds an optional action", () => {
    render(
      <Freshness action={<a href="?refresh">Refresh</a>} tone="warn">
        Updated 2 Jan, 10:00 UTC
      </Freshness>,
    );
    expect(screen.getByText("Updated 2 Jan, 10:00 UTC")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Refresh" })).toBeInTheDocument();
  });
});

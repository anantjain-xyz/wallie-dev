// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { analyticsFilterSummary, checkCustomRange } from "./analytics-filter-model";
import { AnalyticsFilterSheet } from "./analytics-filter-sheet";

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      matches: false,
      media: query,
      removeEventListener: vi.fn(),
    })),
  });
});

afterEach(cleanup);

const presets = [
  {
    value: "7d",
    label: "7d",
    href: "/a?from=2026-11-29",
    days: 7,
    changes: { from: "2026-11-29", to: "2026-12-06" },
    rangeLabel: "29 Nov to 5 Dec 2026, UTC",
  },
  {
    value: "30d",
    label: "30d",
    href: "/a",
    days: 30,
    changes: { from: undefined, to: undefined },
    rangeLabel: "6 Nov to 5 Dec 2026, UTC",
  },
];

function renderSheet(overrides: Partial<Parameters<typeof AnalyticsFilterSheet>[0]> = {}) {
  const onApply = vi.fn();
  render(
    <OverlayProvider>
      <AnalyticsFilterSheet
        comparing
        core={{ factory: "f", from: "2026-11-01", to: "2026-11-08", environment: "production" }}
        days={7}
        environmentOptions={[
          { label: "All", value: "__all__" },
          { label: "production", value: "production" },
          { label: "staging", value: "staging" },
        ]}
        environmentsUnavailable={false}
        onApply={onApply}
        onOpenChange={vi.fn()}
        open
        preset="custom"
        presets={presets}
        rangeLabel="1 to 7 Nov 2026, UTC"
        returnFocus={createRef()}
        {...overrides}
      />
    </OverlayProvider>,
  );
  return { onApply, dialog: screen.getByRole("dialog", { name: "Filters" }) };
}

it("states the applied filters in words for the phone summary row", () => {
  expect(
    analyticsFilterSummary({ preset: "30d", rangeLabel: "x", days: 30, comparing: true }),
  ).toBe("Last 30 days · vs previous period");
  expect(
    analyticsFilterSummary({
      preset: "custom",
      rangeLabel: "5 to 25 Oct 2026, UTC",
      days: 21,
      comparing: false,
      environment: "production",
    }),
  ).toBe("5 to 25 Oct 2026, UTC · No comparison · production");
  expect(checkCustomRange("2026-10-05", "2026-10-25")).toEqual({ ok: true, days: 21 });
  expect(checkCustomRange("2026-10-25", "2026-10-05")).toMatchObject({ ok: false });
});

it("opens on the applied filters and batches changes behind Apply", () => {
  const { dialog, onApply } = renderSheet();
  const period = within(dialog).getByRole("group", { name: "Period" });
  expect(within(period).getByRole("button", { name: "Custom" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(within(dialog).getByLabelText("Last day")).toHaveValue("2026-11-07");
  expect(within(dialog).getByRole("button", { name: "production" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  fireEvent.click(within(period).getByRole("button", { name: "7d" }));
  expect(within(dialog).getByText("29 Nov to 5 Dec 2026, UTC")).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Off" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "staging" }));
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
  expect(onApply).toHaveBeenCalledWith({
    from: "2026-11-29",
    to: "2026-12-06",
    compare: "off",
    environment: "staging",
  });
});

it("labels the comparison with the chosen period's length", () => {
  const { dialog } = renderSheet();
  expect(within(dialog).getByRole("button", { name: "Previous 7 days" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "30d" }));
  expect(within(dialog).getByRole("button", { name: "Previous 30 days" })).toBeVisible();
});

it("resets to the default 30 days with the default comparison and every environment", () => {
  const { dialog, onApply } = renderSheet({
    core: { from: "2026-11-01", to: "2026-11-08", compare: "off" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Reset" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
  expect(onApply).toHaveBeenCalledWith({
    from: undefined,
    to: undefined,
    compare: undefined,
    environment: undefined,
  });
});

it("previews the default comparison after Reset clears an applied Off", () => {
  const { dialog } = renderSheet({
    comparing: false,
    core: { compare: "off" },
    days: 30,
    preset: "30d",
    rangeLabel: "6 Nov to 5 Dec 2026, UTC",
  });
  const previous = within(dialog).getByRole("button", { name: "Previous 30 days" });
  expect(previous).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(within(dialog).getByRole("button", { name: "Reset" }));
  expect(previous).toHaveAttribute("aria-pressed", "true");
});

it("keeps Off selected when the applied default comparison has no earlier period", () => {
  const { dialog } = renderSheet({
    comparing: false,
    core: {},
    days: 30,
    preset: "30d",
    rangeLabel: "6 Nov to 5 Dec 2026, UTC",
  });
  expect(within(dialog).getByRole("button", { name: "Previous 30 days" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});

it("turns custom dates into the exclusive end and rejects an inverted range", () => {
  const { dialog, onApply } = renderSheet();
  fireEvent.change(within(dialog).getByLabelText("First day"), {
    target: { value: "2026-10-09" },
  });
  fireEvent.change(within(dialog).getByLabelText("Last day"), { target: { value: "2026-10-01" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
  expect(within(dialog).getByRole("alert")).toHaveTextContent("Choose a first day on or before");
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.change(within(dialog).getByLabelText("Last day"), { target: { value: "2026-10-31" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
  expect(onApply).toHaveBeenCalledWith(
    expect.objectContaining({ from: "2026-10-09", to: "2026-11-01" }),
  );
});

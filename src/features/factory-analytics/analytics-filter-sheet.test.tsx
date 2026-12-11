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
    href: "/a",
    days: 7,
    changes: { from: undefined, to: undefined },
    rangeLabel: "29 Nov to 5 Dec 2026, UTC",
  },
  {
    value: "30d",
    label: "30d",
    href: "/a?from=2026-11-06",
    days: 30,
    changes: { from: "2026-11-06", to: "2026-12-06" },
    rangeLabel: "6 Nov to 5 Dec 2026, UTC",
  },
];

function renderSheet(overrides: Partial<Parameters<typeof AnalyticsFilterSheet>[0]> = {}) {
  const onApply = vi.fn();
  render(
    <OverlayProvider>
      <AnalyticsFilterSheet
        core={{
          factory: "f",
          from: "2026-11-01",
          to: "2026-11-08",
          compare: "previous",
          environment: "production",
        }}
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

  fireEvent.click(within(period).getByRole("button", { name: "30d" }));
  expect(within(dialog).getByText("6 Nov to 5 Dec 2026, UTC")).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Off" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "staging" }));
  expect(onApply).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
  expect(onApply).toHaveBeenCalledWith({
    from: "2026-11-06",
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

it("resets to the default 7 days with no comparison and every environment", () => {
  const { dialog, onApply } = renderSheet();
  fireEvent.click(within(dialog).getByRole("button", { name: "Reset" }));
  expect(within(dialog).getByRole("button", { name: "7d" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(within(dialog).getByRole("button", { name: "Off" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
  expect(onApply).toHaveBeenCalledWith({
    from: undefined,
    to: undefined,
    compare: undefined,
    environment: undefined,
  });
});

it("shows comparison off when the URL leaves it out", () => {
  const { dialog } = renderSheet({
    core: {},
    days: 7,
    preset: "7d",
    rangeLabel: "29 Nov to 5 Dec 2026, UTC",
  });
  expect(within(dialog).getByRole("button", { name: "Previous 7 days" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(within(dialog).getByRole("button", { name: "Off" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

it("leaves out the deploy environment when the row hides it", () => {
  const { dialog, onApply } = renderSheet({
    core: { from: "2026-11-01", to: "2026-11-08" },
    environmentOptions: [],
    environmentsUnavailable: false,
  });
  expect(within(dialog).queryByRole("group", { name: "Deploy environment" })).toBeNull();
  expect(within(dialog).queryByText(/Couldn’t load deploy environments/)).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));
  expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ environment: undefined }));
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

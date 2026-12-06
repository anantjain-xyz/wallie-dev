// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { AnalyticsFilterBar } from "./analytics-filter-bar";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));

const factoryId = "58200000-0000-4000-8000-000000000001";
const action = "/w/demo/analytics";
const core = {
  factory: factoryId,
  from: "2026-11-01",
  to: "2026-11-08",
  compare: "previous",
  dimension: "model",
  environment: "production",
};

const preset30 = {
  value: "30d",
  label: "30d",
  href: action,
  days: 30,
  changes: {},
  rangeLabel: "8 Oct to 6 Nov 2026, UTC",
};

function renderBar(overrides: Partial<Parameters<typeof AnalyticsFilterBar>[0]> = {}) {
  return render(
    <AnalyticsFilterBar
      action={action}
      comparing
      core={core}
      days={7}
      environments={["production", "staging"]}
      preset="custom"
      presets={[
        { ...preset30, value: "7d", label: "7d", href: `${action}?from=a`, days: 7 },
        preset30,
      ]}
      rangeLabel="1 to 7 Nov 2026, UTC"
      scorer={{ scorerRevision: "revision" }}
      {...overrides}
    />,
  );
}

afterEach(() => {
  cleanup();
  push.mockClear();
});

function pushed() {
  const [href] = push.mock.calls.at(-1)!;
  return Object.fromEntries(new URL(href as string, "http://localhost").searchParams);
}

it("puts period, comparison and environment in one labelled row", () => {
  renderBar();
  expect(screen.getByRole("group", { name: "Reporting filters" })).toBeVisible();
  expect(screen.getByRole("link", { name: "7d" })).toHaveAttribute("href", `${action}?from=a`);
  expect(screen.getByRole("button", { name: "Custom" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("1 to 7 Nov 2026, UTC")).toBeVisible();
  expect(screen.getByRole("combobox", { name: /Compare/ })).toHaveTextContent("Previous 7 days");
  expect(screen.getByRole("combobox", { name: /Deploy environment/ })).toHaveTextContent(
    "production",
  );
});

it("writes an explicit compare=off so the default comparison stays off", () => {
  renderBar();
  fireEvent.click(screen.getByRole("combobox", { name: /Compare/ }));
  fireEvent.click(screen.getByRole("option", { name: "Off" }));
  expect(pushed()).toMatchObject({
    compare: "off",
    from: "2026-11-01",
    scorerRevision: "revision",
  });
});

it("clears the environment with the All option", () => {
  renderBar();
  fireEvent.click(screen.getByRole("combobox", { name: /Deploy environment/ }));
  fireEvent.click(screen.getByRole("option", { name: "All" }));
  expect(pushed()).not.toHaveProperty("environment");
});

it("turns an inclusive last day into the exclusive end the URL keeps", () => {
  renderBar({ preset: "30d" });
  fireEvent.click(screen.getByRole("button", { name: "Custom" }));
  const form = screen.getByRole("form", { name: "Custom dates" });
  expect(screen.getByLabelText("Last day")).toHaveValue("2026-11-07");
  fireEvent.change(screen.getByLabelText("First day"), { target: { value: "2026-10-01" } });
  fireEvent.change(screen.getByLabelText("Last day"), { target: { value: "2026-10-31" } });
  fireEvent.submit(form);
  expect(pushed()).toMatchObject({ from: "2026-10-01", to: "2026-11-01" });
});

it("rejects a last day before the first day without navigating", () => {
  renderBar();
  fireEvent.click(screen.getByRole("button", { name: "Custom" }));
  fireEvent.change(screen.getByLabelText("First day"), { target: { value: "2026-10-09" } });
  fireEvent.change(screen.getByLabelText("Last day"), { target: { value: "2026-10-01" } });
  fireEvent.submit(screen.getByRole("form", { name: "Custom dates" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Choose a first day on or before");
  expect(push).not.toHaveBeenCalled();
});

it("explains a saved environment with no deployments and a failed environment read", () => {
  renderBar({ core: { ...core, environment: "retired" } });
  expect(screen.getByRole("link", { name: "Clear environment" })).toHaveAttribute(
    "href",
    expect.not.stringContaining("environment="),
  );
  cleanup();
  renderBar({ environments: null });
  expect(screen.getByText(/Couldn’t load deploy environments/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
});

it("keeps the applied preset selected while the custom form is open", () => {
  renderBar({ preset: "30d" });
  fireEvent.click(screen.getByRole("button", { name: "Custom" }));
  expect(screen.getByRole("form", { name: "Custom dates" })).toBeVisible();
  expect(screen.getByRole("link", { name: "30d" })).toHaveAttribute("aria-current", "true");
  expect(screen.getByRole("button", { name: "Custom" })).toHaveAttribute("aria-pressed", "false");
});

it("announces whether the custom dates form is open", () => {
  renderBar({ preset: "30d" });
  const custom = screen.getByRole("button", { name: "Custom" });
  expect(custom).toHaveAttribute("aria-expanded", "false");
  expect(custom).not.toHaveAttribute("aria-controls");
  fireEvent.click(custom);
  expect(custom).toHaveAttribute("aria-expanded", "true");
  expect(custom).toHaveAttribute(
    "aria-controls",
    screen.getByRole("form", { name: "Custom dates" }).id,
  );
  fireEvent.click(custom);
  expect(custom).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("form", { name: "Custom dates" })).toBeNull();
});

it("resets an edited custom draft when another range is applied", () => {
  const { rerender } = renderBar({ preset: "30d" });
  fireEvent.click(screen.getByRole("button", { name: "Custom" }));
  fireEvent.change(screen.getByLabelText("First day"), { target: { value: "2026-01-01" } });
  rerender(
    <AnalyticsFilterBar
      action={action}
      comparing
      core={{ ...core, from: "2026-10-01", to: "2026-11-01" }}
      days={31}
      environments={["production", "staging"]}
      preset="30d"
      presets={[preset30]}
      rangeLabel="1 to 31 Oct 2026, UTC"
      scorer={{ scorerRevision: "revision" }}
    />,
  );
  expect(screen.getByLabelText("First day")).toHaveValue("2026-10-01");
  expect(screen.getByLabelText("Last day")).toHaveValue("2026-10-31");
});

it("shows the comparison the report uses when the URL leaves it to the default", () => {
  renderBar({ core: { ...core, compare: undefined } });
  expect(screen.getByRole("combobox", { name: /Compare/ })).toHaveTextContent("Previous 7 days");
});

it("puts a summary row in words and Export in front of the controls for phones", () => {
  renderBar({ exportMenu: <button type="button">Export</button> });
  const summary = screen.getByRole("button", { name: /^Filters:/ });
  expect(summary).toHaveTextContent("1 to 7 Nov 2026, UTC · vs previous 7 days · production");
  expect(summary).toHaveAttribute("aria-haspopup", "dialog");
  expect(summary).toHaveAttribute("aria-expanded", "false");
  expect(summary.parentElement).toHaveClass("sm:hidden");
  expect(summary.parentElement).toContainElement(screen.getByRole("button", { name: "Export" }));
  expect(screen.getByRole("button", { name: "Custom" }).closest(".max-sm\\:hidden")).not.toBeNull();
});

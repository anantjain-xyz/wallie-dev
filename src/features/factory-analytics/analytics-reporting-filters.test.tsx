// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { recoverAnalyticsFilters } from "./analytics-query";
import { AnalyticsReportingFilters } from "./analytics-reporting-filters";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));

const factoryId = "58200000-0000-4000-8000-000000000001";
const action = "/w/demo/analytics";

afterEach(() => {
  cleanup();
  push.mockClear();
});

it("keeps the applied factory and every reporting field in the recovery form", () => {
  const { query } = recoverAnalyticsFilters({
    from: "2026-11-01",
    to: "2026-11-08",
    compare: "previous",
    dimension: "model",
    environment: "production",
  });
  render(
    <AnalyticsReportingFilters
      action={action}
      environments={["production"]}
      errors={{}}
      factoryId={factoryId}
      query={query}
      scorerFields={{}}
    />,
  );
  const from = screen.getByLabelText("First day (UTC)", { exact: true });
  const form = from.closest("form")!;
  expect(form).toHaveAttribute("action", action);
  expect(form).toHaveAttribute("method", "get");
  expect(Object.fromEntries(new FormData(form))).toMatchObject({
    factory: factoryId,
    from: "2026-11-01",
    to: "2026-11-08",
    compare: "previous",
    dimension: "model",
    environment: "production",
  });
});

it("reports a failed environment read in the recovery form without calling it stale", () => {
  const { query } = recoverAnalyticsFilters({ environment: "production" });
  render(
    <AnalyticsReportingFilters
      action={action}
      environments={null}
      errors={{}}
      factoryId={factoryId}
      query={query}
      scorerFields={{}}
    />,
  );
  expect(screen.getByRole("combobox", { name: "Deploy environment" })).toHaveTextContent(
    "production",
  );
  expect(screen.getByText(/Could not load deployment environments/)).toBeVisible();
  expect(screen.queryByText("Saved environment (not listed)")).not.toBeInTheDocument();
});

it.each([
  ["no recorded environment", []],
  ["one recorded environment", ["production"]],
  ["a failed environment read", null],
])("leaves out a deploy environment control with %s and none saved", (_, environments) => {
  const { query } = recoverAnalyticsFilters({ from: "2026-11-01", to: "2026-11-08" });
  render(
    <AnalyticsReportingFilters
      action={action}
      environments={environments}
      errors={{}}
      factoryId={factoryId}
      query={query}
      scorerFields={{}}
    />,
  );
  expect(screen.queryByRole("combobox", { name: "Deploy environment" })).toBeNull();
  expect(screen.queryByText(/Could not load deployment environments/)).toBeNull();
  const form = screen.getByLabelText("First day (UTC)", { exact: true }).closest("form")!;
  expect(new FormData(form).has("environment")).toBe(false);
});

it("marks rejected comparison, dimension and environment controls with their errors", () => {
  const recovered = recoverAnalyticsFilters({
    from: "2026-11-01",
    to: "2026-11-08",
    compare: "last",
    dimension: "unsupported",
    environment: "Production",
  });
  render(
    <AnalyticsReportingFilters
      {...recovered}
      action={action}
      environments={["production"]}
      factoryId={factoryId}
      scorerFields={{}}
    />,
  );
  for (const [control, message] of [
    [screen.getByRole("combobox", { name: "Compare" }), /The previous period is invalid/],
    [
      screen.getByRole("combobox", { name: "Break down merged PRs by" }),
      /Select a supported throughput breakdown/,
    ],
    [
      screen.getByRole("combobox", { name: "Deploy environment" }),
      /Choose a deployment environment/,
    ],
  ] as const) {
    expect(control).toHaveAttribute("aria-invalid", "true");
    expect(control).toHaveAccessibleDescription(message);
  }
});

it.each([
  { from: "2026-11-08", to: "2026-11-07" },
  { from: "", to: "" },
])("keeps displayed date drafts when clearing a saved environment ($from, $to)", (dates) => {
  const recovered = recoverAnalyticsFilters({
    ...dates,
    factory: factoryId,
    environment: "retired",
  });
  render(
    <AnalyticsReportingFilters
      {...recovered}
      action={action}
      environments={["production"]}
      factoryId={factoryId}
      scorerFields={{}}
    />,
  );
  const clear = screen.getByRole("link", { name: "Clear environment" });
  const query = new URL(clear.getAttribute("href") ?? "", "http://localhost").searchParams;
  expect(query.get("factory")).toBe(factoryId);
  expect(query.get("from")).toBe(dates.from);
  expect(query.get("to")).toBe(dates.to);
  expect(query.has("environment")).toBe(false);
});

it("shows why a saved evidence link was rejected and keeps the reporting values", () => {
  const recovery = recoverAnalyticsFilters({
    from: "2026-11-01",
    to: "2026-11-08",
    compare: "previous",
    dimension: "model",
    metric: "unknown-metric",
  });
  expect(recovery.errors.other).toBeDefined();
  render(
    <AnalyticsReportingFilters
      action={action}
      dates={recovery.dates}
      environments={["production"]}
      errors={recovery.errors}
      factoryId={factoryId}
      query={recovery.query}
      scorerFields={{}}
    />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "The saved evidence or factory filter is invalid.",
  );
  const form = screen.getByLabelText("First day (UTC)", { exact: true }).closest("form")!;
  expect(Object.fromEntries(new FormData(form))).toMatchObject({
    from: "2026-11-01",
    to: "2026-11-08",
    compare: "previous",
    dimension: "model",
  });
});

function submitted() {
  const [href] = push.mock.calls.at(-1)!;
  return Object.fromEntries(new URL(href as string, "http://localhost").searchParams);
}

it("submits no comparison when the URL had none and only the dates are repaired", () => {
  const recovery = recoverAnalyticsFilters({ from: "2026-11-08", to: "2026-11-01" });
  render(
    <AnalyticsReportingFilters
      action={action}
      dates={recovery.dates}
      environments={["production"]}
      errors={recovery.errors}
      factoryId={factoryId}
      query={recovery.query}
      scorerFields={{}}
    />,
  );
  fireEvent.change(screen.getByLabelText("First day (UTC)", { exact: true }), {
    target: { value: "0001-01-01" },
  });
  fireEvent.change(screen.getByLabelText("End date (UTC, not included)", { exact: true }), {
    target: { value: "0001-01-02" },
  });
  fireEvent.submit(screen.getByLabelText("First day (UTC)", { exact: true }).closest("form")!);
  expect(submitted()).toMatchObject({ from: "0001-01-01", to: "0001-01-02" });
  expect(submitted()).not.toHaveProperty("compare");
});

it("submits the comparison the user chose in the recovery form", () => {
  const recovery = recoverAnalyticsFilters({ from: "2026-11-08", to: "2026-11-01" });
  render(
    <AnalyticsReportingFilters
      action={action}
      dates={recovery.dates}
      environments={["production"]}
      errors={recovery.errors}
      factoryId={factoryId}
      query={recovery.query}
      scorerFields={{}}
    />,
  );
  fireEvent.click(screen.getByRole("combobox", { name: /^Compare/ }));
  fireEvent.click(screen.getByRole("option", { name: "Previous period" }));
  fireEvent.change(screen.getByLabelText("First day (UTC)", { exact: true }), {
    target: { value: "2026-11-01" },
  });
  fireEvent.change(screen.getByLabelText("End date (UTC, not included)", { exact: true }), {
    target: { value: "2026-11-08" },
  });
  fireEvent.submit(screen.getByLabelText("First day (UTC)", { exact: true }).closest("form")!);
  expect(submitted()).toMatchObject({ from: "2026-11-01", compare: "previous" });
});

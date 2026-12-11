// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { BenchmarkCatalogFilters } from "./benchmark-catalog-filters";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

afterEach(() => {
  cleanup();
  push.mockClear();
  vi.useRealTimers();
});

it("debounces name edits and navigates with the current purpose and factory", () => {
  vi.useFakeTimers();
  const path = "/w/example/benchmarks";
  render(
    <BenchmarkCatalogFilters
      path={path}
      clearHref={path + "?factory=test"}
      factoryId="test"
      name=""
      purpose="regression"
    />,
  );
  const input = screen.getByRole("searchbox", { name: "Suite name" });
  fireEvent.change(input, { target: { value: "Inv" } });
  act(() => vi.advanceTimersByTime(200));
  fireEvent.change(input, { target: { value: " Invoice " } });
  act(() => vi.advanceTimersByTime(200));
  expect(push).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(150));
  expect(push).toHaveBeenCalledExactlyOnceWith(
    path + "?factory=test&q=Invoice&purpose=regression",
    { scroll: false },
  );
});

it("commits the pending draft with a new purpose and does not submit it twice", () => {
  vi.useFakeTimers();
  const path = "/w/example/benchmarks";
  render(
    <BenchmarkCatalogFilters
      path={path}
      clearHref={path + "?factory=test"}
      factoryId="test"
      name=""
      purpose=""
    />,
  );
  fireEvent.change(screen.getByRole("searchbox", { name: "Suite name" }), {
    target: { value: "Invoice" },
  });
  const purpose = screen.getByRole("group", { name: "Purpose" });
  expect(within(purpose).getByRole("button", { name: "All" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.click(within(purpose).getByRole("button", { name: "Holdout" }));
  act(() => vi.runAllTimers());
  expect(push).toHaveBeenCalledExactlyOnceWith(path + "?factory=test&q=Invoice&purpose=holdout", {
    scroll: false,
  });
});

it("discards an uncommitted search on browser back or forward", () => {
  vi.useFakeTimers();
  const path = "/w/example/benchmarks";
  render(
    <BenchmarkCatalogFilters
      path={path}
      clearHref={path + "?factory=test"}
      factoryId="test"
      name="Invoice"
      purpose="regression"
    />,
  );
  const input = screen.getByRole<HTMLInputElement>("searchbox", { name: "Suite name" });
  fireEvent.change(input, { target: { value: "New draft" } });
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  act(() => vi.runAllTimers());
  expect(input.value).toBe("Invoice");
  expect(push).not.toHaveBeenCalled();
});

it("keeps every filter control at the filter-row height and offers a clear link", () => {
  const path = "/w/example/benchmarks";
  render(
    <BenchmarkCatalogFilters
      path={path}
      clearHref={path + "?factory=test"}
      factoryId="test"
      freshness={<p>Trial counts current as of 2 Dec, 14:05 UTC</p>}
      name="Invoice"
      purpose="holdout"
    />,
  );
  const row = screen.getByRole("group", { name: "Suite filters" });
  const controls = [
    within(row).getByRole("searchbox", { name: "Suite name" }),
    ...within(row).getAllByRole("button"),
    within(row).getByRole("link", { name: "Clear filters" }),
  ];
  for (const control of controls) expect(control.className).toMatch(/md:h-9/);
  expect(within(row).getByRole("button", { name: "Holdout" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(within(row).getByText(/Trial counts current as of/)).toBeVisible();
});

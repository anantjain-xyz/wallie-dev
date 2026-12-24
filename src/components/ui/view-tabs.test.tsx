// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ViewTab, ViewTabs } from "./view-tabs";

afterEach(cleanup);

function renderTabs(current: "all" | "review") {
  render(
    <ViewTabs aria-label="Item type" value={current}>
      <ViewTab count={1200} current={current === "all"} href="/inbox">
        <span>
          All <span className="max-sm:sr-only">items</span>
        </span>
      </ViewTab>
      <ViewTab count={3} current={current === "review"} href="/inbox?kind=review">
        Reviews
      </ViewTab>
      <ViewTab current={false} href="/inbox?kind=other">
        Other
      </ViewTab>
    </ViewTabs>,
  );
  return screen.getByRole("navigation", { name: "Item type" });
}

describe("ViewTab", () => {
  it("marks only the current view and keeps the label and count in the link name", () => {
    const nav = renderTabs("review");

    const all = within(nav).getByRole("link", { name: "All items 1,200" });
    const reviews = within(nav).getByRole("link", { name: "Reviews 3" });
    expect(all).toHaveAttribute("href", "/inbox");
    expect(all).not.toHaveAttribute("aria-current");
    expect(reviews).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Other" })).toBeInTheDocument();
  });

  it("draws the selected pill inside the current view only", () => {
    const nav = renderTabs("review");
    const highlights = nav.querySelectorAll("[data-glass-highlight]");

    expect(highlights).toHaveLength(1);
    expect(within(nav).getByRole("link", { name: "Reviews 3" })).toContainElement(
      highlights[0] as HTMLElement,
    );
  });

  it("separates the 44px tap target from the visible pill", () => {
    const nav = renderTabs("all");
    const all = within(nav).getByRole("link", { name: "All items 1,200" });

    expect(all).toHaveClass("ui-view-tab");
    const pill = all.querySelector(":scope > .ui-view-tab-pill");
    expect(pill).not.toBeNull();
    expect(pill?.querySelector(".ui-view-tab-count")).toHaveTextContent("1,200");
    expect(
      within(nav).getByRole("link", { name: "Other" }).querySelector(".ui-view-tab-count"),
    ).toBeNull();
  });
});

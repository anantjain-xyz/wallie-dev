// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OnThisPage, PinnedBar } from "@/components/ui/page-sections-client";

type Entry = Pick<IntersectionObserverEntry, "isIntersecting" | "target">;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.style.scrollPaddingBlockStart = "";
});

describe("OnThisPage", () => {
  it("lists numbered items with badges in each tone", () => {
    render(
      <OnThisPage
        groups={[
          {
            label: "Configure",
            items: [
              { id: "one", label: "Trigger", number: 1, badge: { tone: "edited", text: "Edited" } },
              { id: "two", label: "Grants", badge: { tone: "warning", text: "1 expiring" } },
              { id: "three", label: "Checks", badge: { tone: "issue", text: "2 issues" } },
              { id: "four", label: "History", badge: { tone: "neutral", text: "1 waiting" } },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByRole("navigation", { name: "On this page" })).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Configure" })).toBeInTheDocument();
    const trigger = screen.getByRole("link", { name: "Trigger Edited" });
    expect(trigger).toHaveAttribute("href", "#one");
    expect(screen.getByText("1")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("Edited")).toHaveClass("bg-accent-soft", "text-accent");
    expect(screen.getByText("1 expiring")).toHaveClass("bg-warning-soft", "text-warning");
    expect(screen.getByText("2 issues")).toHaveClass("bg-danger-soft", "text-danger");
    expect(screen.getByText("1 waiting")).toHaveClass("bg-control-muted", "text-muted");
    expect(screen.getByRole("link", { name: "Grants 1 expiring" })).toBeInTheDocument();
  });

  it("marks the first section in view as the current location", () => {
    let report: (entries: Entry[]) => void = () => undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: Entry[]) => void) {
          report = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    render(
      <>
        <OnThisPage
          groups={[
            {
              label: "Configure",
              items: [
                { id: "stages", label: "Stages" },
                { id: "repositories", label: "Repositories" },
              ],
            },
          ]}
        />
        <section id="stages" />
        <section id="repositories" />
      </>,
    );
    const section = (id: string) => document.getElementById(id) as HTMLElement;
    const current = () =>
      screen
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current") === "location")
        .map((link) => link.textContent);

    expect(current()).toEqual([]);
    act(() =>
      report([
        { isIntersecting: true, target: section("repositories") },
        { isIntersecting: true, target: section("stages") },
      ]),
    );
    expect(current()).toEqual(["Stages"]);
    expect(screen.getByRole("link", { name: "Stages" })).toHaveClass("settings-anchor-active");

    const move = (id: string, isIntersecting: boolean) =>
      act(() => report([{ isIntersecting, target: section(id) }]));
    move("stages", false);
    expect(current()).toEqual(["Repositories"]);

    // Scrolling back: only Repositories reports leaving, yet Stages must become current again.
    move("stages", true);
    move("repositories", false);
    expect(current()).toEqual(["Stages"]);

    move("stages", false);
    expect(current()).toEqual([]);
  });
});

describe("PinnedBar", () => {
  it("renders its children and clears the scroll padding it set when unmounted", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const { unmount } = render(
      <PinnedBar>
        <p>Status</p>
      </PinnedBar>,
    );
    expect(screen.getByText("Status").parentElement).toHaveClass("md:sticky");
    document.documentElement.style.scrollPaddingBlockStart = "10px";
    unmount();
    expect(document.documentElement.style.scrollPaddingBlockStart).toBe("");
  });

  it("pins to the bottom on phones and pads the page by its height", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const realGetComputedStyle = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) =>
        ({ ...realGetComputedStyle(element, pseudo), position: "fixed" }) as CSSStyleDeclaration,
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      height: 72.4,
    } as DOMRect);
    const root = document.documentElement;
    const { unmount } = render(
      <PinnedBar>
        <p>Status</p>
      </PinnedBar>,
    );
    expect(screen.getByText("Status").parentElement).toHaveClass(
      "max-md:fixed",
      "max-md:bottom-0",
      "max-md:pb-[max(0.5rem,env(safe-area-inset-bottom))]",
    );
    expect(root.style.getPropertyValue("--wallie-pinned-bar-height")).toBe("73px");
    expect(root.style.scrollPaddingBlockEnd).toBe("89px");
    expect(root.style.scrollPaddingBlockStart).toBe("");
    unmount();
    expect(root.style.getPropertyValue("--wallie-pinned-bar-height")).toBe("");
    expect(root.style.scrollPaddingBlockEnd).toBe("");
    vi.restoreAllMocks();
  });
});

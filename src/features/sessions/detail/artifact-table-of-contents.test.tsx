// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MarkdownHeading } from "@/components/shared/markdown-headings";
import { ArtifactTableOfContents } from "./artifact-table-of-contents";

const elements = new Map<string, HTMLElement>();
const tops = new Map<string, number>();

function heading(id: string, level: 1 | 2 | 3 | 4, text: string): MarkdownHeading {
  return { id, level, text };
}

function addHeading(id: string, level: 1 | 2 | 3 | 4, top: number): HTMLElement {
  const element = document.createElement(`h${level}`);
  element.id = id;
  element.textContent = id;
  element.getBoundingClientRect = () =>
    ({
      top: tops.get(id) ?? 0,
      bottom: (tops.get(id) ?? 0) + 20,
      height: 20,
      left: 0,
      right: 0,
      width: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  document.body.appendChild(element);
  elements.set(id, element);
  tops.set(id, top);
  return element;
}

function activeText(): string | null {
  const link = screen
    .getAllByRole("link")
    .find((candidate) => candidate.getAttribute("aria-current") === "location");
  return link?.textContent ?? null;
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }));
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 720 });
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
  Object.defineProperty(document.documentElement, "scrollHeight", {
    configurable: true,
    value: 5000,
  });
});

afterEach(() => {
  cleanup();
  for (const element of elements.values()) element.remove();
  elements.clear();
  tops.clear();
  delete document.documentElement.dataset.reducedMotion;
  vi.unstubAllGlobals();
});

describe("ArtifactTableOfContents", () => {
  it("renders headings in order with relative indentation and an initial active item", () => {
    addHeading("a", 2, 0);
    addHeading("b", 3, 400);
    render(
      <ArtifactTableOfContents headings={[heading("a", 2, "Alpha"), heading("b", 3, "Beta")]} />,
    );

    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Alpha", "Beta"]);
    expect(links[0]?.getAttribute("aria-current")).toBe("location");
    expect(links[0]?.style.paddingInlineStart).toBe("0.75rem");
    expect(links[1]?.style.paddingInlineStart).toBe("1.5rem");
    expect(screen.getByRole("navigation", { name: "Table of contents" })).toBeTruthy();
  });

  it("renders nothing when there are no headings", () => {
    const { container } = render(<ArtifactTableOfContents headings={[]} />);
    expect(container.querySelector("nav")).toBeNull();
  });

  it("highlights the last heading at or above the activation line", async () => {
    addHeading("a", 1, -300);
    addHeading("b", 2, -100);
    addHeading("c", 3, 200);
    render(
      <ArtifactTableOfContents
        headings={[heading("a", 1, "A"), heading("b", 2, "B"), heading("c", 3, "C")]}
      />,
    );

    await waitFor(() => expect(activeText()).toBe("B"));
    tops.set("c", 60);
    fireEvent.scroll(window);
    await waitFor(() => expect(activeText()).toBe("C"));
  });

  it("keeps the first heading active above the first section", async () => {
    addHeading("a", 1, 120);
    addHeading("b", 2, 400);
    render(<ArtifactTableOfContents headings={[heading("a", 1, "A"), heading("b", 2, "B")]} />);

    await waitFor(() => expect(activeText()).toBe("A"));
  });

  it("highlights a short trailing section at the bottom of the page", async () => {
    Object.defineProperty(window, "scrollY", { configurable: true, value: 3500 });
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 4000,
    });
    addHeading("a", 1, -1000);
    addHeading("b", 2, -500);
    addHeading("c", 3, 500);
    render(
      <ArtifactTableOfContents
        headings={[heading("a", 1, "A"), heading("b", 2, "B"), heading("c", 3, "C")]}
      />,
    );

    await waitFor(() => expect(activeText()).toBe("C"));
  });

  it("scrolls to the heading, marks it active, and leaves the URL hash untouched", () => {
    const target = addHeading("a", 2, 500);
    const scrollIntoView = vi.fn();
    target.scrollIntoView = scrollIntoView;
    render(<ArtifactTableOfContents headings={[heading("a", 2, "Alpha")]} />);

    const link = screen.getByRole("link", { name: "Alpha" });
    fireEvent.click(link, { detail: 1 });

    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      behavior: "smooth",
    });
    expect(window.location.hash).toBe("");
    expect(link.getAttribute("aria-current")).toBe("location");
  });

  it("moves focus to the heading on keyboard activation", () => {
    const target = addHeading("a", 2, 500);
    target.scrollIntoView = vi.fn();
    target.focus = vi.fn();
    render(<ArtifactTableOfContents headings={[heading("a", 2, "Alpha")]} />);

    fireEvent.click(screen.getByRole("link", { name: "Alpha" }), { detail: 0 });

    expect(target.tabIndex).toBe(-1);
    expect(target.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("uses instant scrolling when reduced motion is requested", () => {
    document.documentElement.dataset.reducedMotion = "reduce";
    const target = addHeading("a", 2, 500);
    const scrollIntoView = vi.fn();
    target.scrollIntoView = scrollIntoView;
    render(<ArtifactTableOfContents headings={[heading("a", 2, "Alpha")]} />);

    fireEvent.click(screen.getByRole("link", { name: "Alpha" }), { detail: 1 });

    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      behavior: "instant",
    });
  });
});

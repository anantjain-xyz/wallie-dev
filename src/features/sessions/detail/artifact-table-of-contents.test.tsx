// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MarkdownHeading } from "@/components/shared/markdown-headings";
import {
  ArtifactTableOfContents,
  ArtifactTableOfContentsPlaceholder,
} from "./artifact-table-of-contents";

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
  window.history.replaceState(null, "", window.location.pathname);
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

  it("counts a heading resting at its jump destination as current", async () => {
    // A jump leaves the heading below the shell padding by its scroll margin.
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
      const style = computed(element, pseudo);
      return new Proxy(style, {
        get(target, property) {
          if (property === "scrollPaddingBlockStart") {
            return element === document.documentElement ? "48px" : "auto";
          }
          if (property === "scrollMarginBlockStart") {
            return element === document.documentElement ? "0px" : "64px";
          }
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });
    addHeading("a", 2, -400);
    addHeading("b", 2, 112);
    addHeading("c", 2, 600);
    render(
      <ArtifactTableOfContents
        headings={[heading("a", 2, "A"), heading("b", 2, "B"), heading("c", 2, "C")]}
      />,
    );

    await waitFor(() => expect(activeText()).toBe("B"));
    vi.mocked(window.getComputedStyle).mockRestore();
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

  it("jumps to the heading named by the URL fragment once its outline arrives", () => {
    const target = addHeading("artifact-section-café", 2, 900);
    const scrollIntoView = vi.fn();
    target.scrollIntoView = scrollIntoView;
    window.history.replaceState(null, "", "#artifact-section-caf%C3%A9");
    const headings = [heading("artifact-section-café", 2, "Café")];

    const first = render(<ArtifactTableOfContents headings={headings} />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });

    // Switching views remounts the outline; the reader is not pulled back.
    first.unmount();
    const second = render(<ArtifactTableOfContents headings={headings} />);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    // Another session can reuse the heading ID and gets its own jump.
    second.unmount();
    const firstPath = window.location.pathname;
    window.history.replaceState(null, "", "/other-session#artifact-section-caf%C3%A9");
    render(<ArtifactTableOfContents headings={headings} />);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    window.history.replaceState(null, "", firstPath);
  });

  it("ignores fragments that are malformed or name something else", () => {
    const target = addHeading("a", 2, 500);
    const scrollIntoView = vi.fn();
    target.scrollIntoView = scrollIntoView;

    for (const fragment of ["#session-run-activity", "#%E0%A4%A"]) {
      window.history.replaceState(null, "", fragment);
      render(<ArtifactTableOfContents headings={[heading("a", 2, "Alpha")]} />);
      cleanup();
    }

    expect(scrollIntoView).not.toHaveBeenCalled();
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

describe("ArtifactTableOfContentsPlaceholder", () => {
  it("reserves the rail in server HTML and disappears once hydrated", async () => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(<ArtifactTableOfContentsPlaceholder />);
    document.body.appendChild(container);
    const placeholder = container.querySelector('nav[aria-label="Table of contents"]');
    expect(placeholder?.getAttribute("aria-busy")).toBe("true");
    expect(placeholder?.querySelector("a")).toBeNull();

    const root = await act(async () =>
      hydrateRoot(container, <ArtifactTableOfContentsPlaceholder />),
    );
    expect(container.querySelector("nav")).toBeNull();

    await act(async () => root.unmount());
    container.remove();
  });

  it("renders nothing when mounted after navigation in the browser", () => {
    const { container } = render(<ArtifactTableOfContentsPlaceholder />);
    expect(container.querySelector("nav")).toBeNull();
  });
});

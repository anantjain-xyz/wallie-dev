// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ViewportCoordinator } from "@/components/ui/viewport-coordinator";

class VisualViewportStub extends EventTarget {
  height = 700;
  offsetTop = 0;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("style");
});

/** Height, top offset and bottom offset of the visual viewport, as an element reads them. */
function valuesSeenBy(className: string) {
  const element = document.createElement("div");
  element.className = className;
  document.body.append(element);
  const style = getComputedStyle(element);
  const values = ["height", "offset-top", "bottom-offset"].map((name) =>
    style.getPropertyValue(`--wallie-visual-viewport-${name}`),
  );
  element.remove();
  return values;
}

describe("ViewportCoordinator", () => {
  // Every phone keyboard and URL bar step used to restyle the whole page once per value.
  it("reads every viewport value before it writes one, and writes nothing to an element", () => {
    const steps: string[] = [];
    const viewport = new VisualViewportStub();
    const read = (name: string, value: number) => ({
      configurable: true,
      get: () => {
        steps.push(`read ${name}`);
        return value;
      },
    });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    const view = render(<ViewportCoordinator />);
    const styled = () =>
      [...document.querySelectorAll("[style]")].map((element) => element.getAttribute("style"));
    expect(styled()).toEqual([]);

    const innerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight")!;
    Object.defineProperty(viewport, "height", read("height", 300));
    Object.defineProperty(viewport, "offsetTop", read("offsetTop", 40));
    Object.defineProperty(window, "innerHeight", read("innerHeight", 700));
    const { cssRules } = view.container.querySelector("style")!.sheet!;
    const { style } = cssRules[0] as CSSStyleRule;
    const setProperty = style.setProperty.bind(style);
    vi.spyOn(style, "setProperty").mockImplementation((name, value) => {
      steps.push("write");
      setProperty(name, value);
    });
    try {
      viewport.dispatchEvent(new Event("resize"));
    } finally {
      Object.defineProperty(window, "innerHeight", innerHeight);
    }

    expect(cssRules).toHaveLength(1);
    expect(steps.lastIndexOf("write") - steps.indexOf("write")).toBe(2);
    expect(steps.slice(0, steps.indexOf("write")).sort()).toEqual([
      "read height",
      "read innerHeight",
      "read offsetTop",
    ]);
    expect(steps).toHaveLength(6);
    expect(styled()).toEqual([]);
    expect(valuesSeenBy("ui-toast-viewport")).toEqual(["300px", "40px", "360px"]);
    expect(valuesSeenBy("")).toEqual(["", "", ""]);
  });

  it("gives readers the full page height until the first measurement", () => {
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: new VisualViewportStub(),
    });
    render(<ViewportCoordinator />);
    expect(valuesSeenBy("h-[calc(var(--wallie-visual-viewport-height)-1rem)]")).toEqual([
      "100dvh",
      "0px",
      "0px",
    ]);
  });

  it("tracks the visual viewport and scrolls linked validation content above the keyboard", () => {
    const viewport = new VisualViewportStub();
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: viewport,
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    const scrollBy = vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);

    const view = render(
      <>
        <ViewportCoordinator />
        <header data-shell-header="" />
        <input aria-describedby="field-error" aria-label="Field" />
        <p id="field-error" role="alert">
          Fix this value.
        </p>
      </>,
    );
    const header = view.container.querySelector("header")!;
    const field = view.getByLabelText("Field");
    const error = view.getByRole("alert");
    vi.spyOn(header, "getBoundingClientRect").mockReturnValue({
      bottom: 60,
    } as DOMRect);
    vi.spyOn(field, "getBoundingClientRect").mockReturnValue({
      bottom: 294,
      top: 250,
    } as DOMRect);
    vi.spyOn(error, "getBoundingClientRect").mockReturnValue({
      bottom: 340,
      top: 300,
    } as DOMRect);

    field.focus();
    viewport.height = 300;
    viewport.dispatchEvent(new Event("resize"));

    expect(valuesSeenBy("ui-dialog-content")).toEqual(["300px", "0px", "468px"]);
    expect(scrollBy).toHaveBeenLastCalledWith({ behavior: "instant", top: 56 });
  });

  it("prioritizes the focused field when its description group cannot fit", () => {
    const viewport = new VisualViewportStub();
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      value: viewport,
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    const scrollBy = vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);

    const view = render(
      <>
        <ViewportCoordinator />
        <header data-shell-header="" />
        <textarea aria-describedby="long-error" aria-label="Prompt" />
        <p id="long-error" role="alert">
          A distant validation summary.
        </p>
      </>,
    );
    const header = view.container.querySelector("header")!;
    const field = view.getByLabelText("Prompt");
    const error = view.getByRole("alert");
    vi.spyOn(header, "getBoundingClientRect").mockReturnValue({ bottom: 60 } as DOMRect);
    vi.spyOn(field, "getBoundingClientRect").mockReturnValue({
      bottom: 344,
      top: 300,
    } as DOMRect);
    vi.spyOn(error, "getBoundingClientRect").mockReturnValue({
      bottom: 700,
      top: 640,
    } as DOMRect);

    field.focus();
    viewport.height = 300;
    viewport.dispatchEvent(new Event("resize"));

    expect(scrollBy).toHaveBeenLastCalledWith({ behavior: "instant", top: 60 });
  });

  describe("while a focused field is scrolled off screen", () => {
    function renderScrolledAway() {
      Object.defineProperty(window, "visualViewport", {
        configurable: true,
        value: new VisualViewportStub(),
      });
      vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
        callback(0);
        return 1;
      });
      vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
      const scrollBy = vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);
      const page = ({
        error = "",
        linked = false,
        label = "just now",
        toast = false,
      }: { error?: string; label?: string; linked?: boolean; toast?: boolean } = {}) => (
        <>
          <ViewportCoordinator />
          <input
            aria-describedby={linked ? "field-hint field-error" : "field-hint"}
            aria-label="Field"
          />
          <p id="field-hint">Hint</p>
          {linked ? (
            <div>
              <p id="field-error" role="alert">
                {error}
              </p>
            </div>
          ) : null}
          <time>{label}</time>
          {toast ? <div role="status">Saved elsewhere.</div> : null}
        </>
      );
      const view = render(page());
      const field = view.getByLabelText("Field");
      vi.spyOn(field, "getBoundingClientRect").mockReturnValue({
        bottom: -956,
        top: -1000,
      } as DOMRect);
      field.focus();
      scrollBy.mockClear();
      const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
      return {
        scrollBy,
        async update(state: Parameters<typeof page>[0]) {
          view.rerender(page(state));
          await settle();
        },
      };
    }

    it("leaves the reader in place when text elsewhere on the page changes", async () => {
      const { scrollBy, update } = renderScrolledAway();
      await update({ label: "1m ago" });
      await update({ label: "1m ago", toast: true });
      expect(scrollBy).not.toHaveBeenCalled();
    });

    it("scrolls to the field's own message when it appears, fills in or changes", async () => {
      const { scrollBy, update } = renderScrolledAway();
      await update({ error: "Required.", linked: true });
      expect(scrollBy).toHaveBeenCalledOnce();
      await update({ error: "Too long.", linked: true });
      expect(scrollBy).toHaveBeenCalledTimes(2);
      await update({ error: "", linked: true });
      scrollBy.mockClear();
      await update({ error: "Required.", linked: true });
      expect(scrollBy).toHaveBeenCalledOnce();
    });
  });
});

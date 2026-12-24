// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarResizeHandle } from "@/components/app-shell/sidebar-resize-handle";
import {
  readSidebarWidth,
  writeSidebarWidth,
} from "@/components/app-shell/sidebar-width-preference";
import {
  SIDEBAR_WIDTH_CSS_VAR,
  SIDEBAR_WIDTH_STORAGE_KEY,
} from "@/components/app-shell/sidebar-width";

const railWidth = () => document.documentElement.style.getPropertyValue(SIDEBAR_WIDTH_CSS_VAR);
const stored = () => window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);

/** The handle inside a stand-in rail whose measured width the test sets. */
function mountHandle(measuredWidth = 264) {
  const view = render(
    <aside data-shell-rail="">
      <SidebarResizeHandle />
    </aside>,
  );
  const rail = view.container.querySelector("aside")!;
  vi.spyOn(rail, "getBoundingClientRect").mockReturnValue({ width: measuredWidth } as DOMRect);
  return screen.getByRole("separator", { name: "Resize sidebar" });
}

beforeEach(() => {
  for (const name of ["setPointerCapture", "releasePointerCapture"] as const) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: vi.fn() });
  }
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  document.documentElement.style.removeProperty(SIDEBAR_WIDTH_CSS_VAR);
  vi.restoreAllMocks();
});

describe("SidebarResizeHandle", () => {
  it("is a focusable vertical separator that reports the width in pixels", () => {
    const handle = mountHandle();
    expect(handle).toHaveAttribute("aria-orientation", "vertical");
    expect(handle).toHaveAttribute("aria-valuemin", "200");
    expect(handle).toHaveAttribute("aria-valuemax", "400");
    expect(handle).toHaveAttribute("aria-valuenow", "264");
    expect(handle).toHaveAttribute("tabindex", "0");
  });

  it("renders the default width on the server so hydration matches", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    expect(renderToStaticMarkup(<SidebarResizeHandle />)).toContain('aria-valuenow="264"');
  });

  it("reads the saved width after hydration", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "320");
    expect(mountHandle()).toHaveAttribute("aria-valuenow", "320");
  });

  it("resizes live while dragging and saves the width on release", () => {
    const handle = mountHandle(264);
    fireEvent.pointerDown(handle, { button: 0, clientX: 264, pointerId: 1 });
    expect(handle).toHaveAttribute("data-dragging");
    expect(document.documentElement).toHaveAttribute("data-sidebar-resizing");
    expect(HTMLElement.prototype.setPointerCapture).toHaveBeenCalledWith(1);

    fireEvent.pointerMove(handle, { clientX: 364, pointerId: 1 });
    expect(stored()).toBeNull();
    fireEvent.pointerUp(handle, { clientX: 364, pointerId: 1 });

    expect(railWidth()).toBe("364px");
    expect(stored()).toBe("364");
    expect(handle).toHaveAttribute("aria-valuenow", "364");
    expect(handle).not.toHaveAttribute("data-dragging");
    expect(document.documentElement).not.toHaveAttribute("data-sidebar-resizing");
  });

  it.each([
    [10_000, "400"],
    [-10_000, "200"],
  ])("stops at the limits when dragged %spx", (dx, saved) => {
    const handle = mountHandle(264);
    fireEvent.pointerDown(handle, { button: 0, clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 300 + dx, pointerId: 1 });
    fireEvent.pointerCancel(handle, { pointerId: 1 });
    expect(stored()).toBe(saved);
    expect(railWidth()).toBe(`${saved}px`);
  });

  it("ignores secondary buttons and other pointers", () => {
    const handle = mountHandle(264);
    fireEvent.pointerDown(handle, { button: 2, clientX: 264, pointerId: 1 });
    expect(handle).not.toHaveAttribute("data-dragging");

    fireEvent.pointerDown(handle, { button: 0, clientX: 264, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 400, pointerId: 2 });
    fireEvent.pointerUp(handle, { clientX: 400, pointerId: 2 });
    expect(handle).toHaveAttribute("data-dragging");
    fireEvent.pointerUp(handle, { clientX: 264, pointerId: 1 });
    expect(stored()).toBe("264");
  });

  it("steps with the arrow keys and jumps to the limits with Home and End", () => {
    const handle = mountHandle();
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(handle).toHaveAttribute("aria-valuenow", "280");
    expect(stored()).toBe("280");
    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    expect(handle).toHaveAttribute("aria-valuenow", "216");
    fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
    expect(handle).toHaveAttribute("aria-valuenow", "200");
    fireEvent.keyDown(handle, { key: "End" });
    expect(stored()).toBe("400");
    expect(railWidth()).toBe("400px");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(handle).toHaveAttribute("aria-valuenow", "200");
    expect(railWidth()).toBe("200px");
    fireEvent.keyDown(handle, { key: "Enter" });
    expect(stored()).toBe("200");
  });

  it("restores the default width and forgets the saved one on double-click", () => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "360");
    const handle = mountHandle();
    fireEvent.doubleClick(handle);
    expect(stored()).toBeNull();
    expect(handle).toHaveAttribute("aria-valuenow", "264");
    expect(railWidth()).toBe("264px");
  });

  it("follows a width saved in another tab", () => {
    const handle = mountHandle();
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, "333");
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: SIDEBAR_WIDTH_STORAGE_KEY }));
    });
    expect(handle).toHaveAttribute("aria-valuenow", "333");
    expect(railWidth()).toBe("333px");
  });

  it("does not leave the page unselectable when unmounted mid-drag", () => {
    const handle = mountHandle();
    fireEvent.pointerDown(handle, { button: 0, clientX: 264, pointerId: 1 });
    cleanup();
    expect(document.documentElement).not.toHaveAttribute("data-sidebar-resizing");
  });
});

describe("sidebar width storage", () => {
  it.each([
    ["wide", 264],
    ["NaN", 264],
    ["120", 200],
    ["9000", 400],
  ])("reads a stored %j as %s", (value, width) => {
    window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, value);
    expect(readSidebarWidth()).toBe(width);
  });

  it("uses the default when getItem throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readSidebarWidth()).toBe(264);
  });

  it("keeps the width for this tab when setItem throws", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => writeSidebarWidth(310)).not.toThrow();
    expect(readSidebarWidth()).toBe(310);
    expect(railWidth()).toBe("310px");
  });
});

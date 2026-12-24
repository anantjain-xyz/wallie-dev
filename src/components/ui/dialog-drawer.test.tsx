// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { hasOpenBlockingOverlay } from "@/components/app-shell/workspace-shortcuts";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { OVERLAY_ROOT_ID } from "@/components/ui/portal-root";

const DOCK_QUERY = "(min-width: 48rem)";
const ROOT_ATTRIBUTE = "data-wallie-drawer-docked";

function stubViewport({ docks }: { docks: boolean }) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      addEventListener: vi.fn(),
      matches: docks && query === DOCK_QUERY,
      media: query,
      removeEventListener: vi.fn(),
    })),
  );
}

beforeAll(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.stubGlobal("PointerEvent", MouseEvent);
  document.body.removeAttribute("data-scroll-locked");
  document.body.removeAttribute("style");
});

function NotesDrawer({ onEscapeKeyDown }: { onEscapeKeyDown?: (event: KeyboardEvent) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <OverlayProvider>
      <main>
        <button onClick={() => setOpen(true)} type="button">
          Open notes
        </button>
        <label>
          Page field
          <input />
        </label>
      </main>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent
          description="Kept beside the page."
          onEscapeKeyDown={onEscapeKeyDown}
          title="Notes"
          variant="drawer"
        >
          <label>
            Note
            <textarea />
          </label>
          <DialogFooter>
            <DialogClose asChild>
              <button type="button">Done</button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </OverlayProvider>
  );
}

async function openDrawer() {
  const opener = screen.getByRole("button", { name: "Open notes" });
  await userEvent.click(opener);
  return { drawer: await screen.findByRole("dialog", { name: "Notes" }), opener };
}

describe("dialog drawer presentation", () => {
  it("is a modal bottom sheet where there is no room to dock", async () => {
    stubViewport({ docks: false });
    render(<NotesDrawer />);
    const { drawer } = await openDrawer();

    expect(drawer).toHaveClass("ui-dialog-content", "ui-dialog-sheet");
    expect(drawer).not.toHaveAttribute("data-wallie-docked-drawer");
    expect(document.querySelector(".ui-overlay-backdrop")).not.toBeNull();
    expect(document.documentElement).not.toHaveAttribute(ROOT_ATTRIBUTE);
    expect(drawer.querySelector("footer")).toHaveClass("ui-dialog-sheet-footer");
  });

  it("docks beside a page that stays in use", async () => {
    stubViewport({ docks: true });
    render(<NotesDrawer />);
    const { drawer } = await openDrawer();

    expect(drawer).toHaveClass("ui-drawer-content");
    expect(drawer).not.toHaveClass("ui-dialog-content");
    expect(drawer).toHaveAttribute("data-wallie-docked-drawer");
    expect(drawer).toHaveAccessibleDescription("Kept beside the page.");
    await waitFor(() => expect(drawer).toHaveFocus());
    expect(drawer.querySelector("footer")).toHaveClass("ui-drawer-footer");

    // No backdrop, scroll lock or isolation: the page beside the drawer is still the page.
    expect(document.querySelector(".ui-overlay-backdrop")).toBeNull();
    expect(document.body).not.toHaveAttribute("data-scroll-locked");
    const pageField = screen.getByRole("textbox", { name: "Page field" });
    expect(pageField.closest("[aria-hidden='true'], [inert]")).toBeNull();
    expect(document.documentElement).toHaveAttribute(ROOT_ATTRIBUTE);
    expect(hasOpenBlockingOverlay(document.getElementById(OVERLAY_ROOT_ID))).toBe(false);

    const results = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it("closes on Escape only from inside, then returns focus to its opener", async () => {
    stubViewport({ docks: true });
    const onEscapeKeyDown = vi.fn();
    render(<NotesDrawer onEscapeKeyDown={onEscapeKeyDown} />);
    const { drawer, opener } = await openDrawer();

    const pageField = screen.getByRole("textbox", { name: "Page field" });
    pageField.focus();
    await userEvent.keyboard("{Escape}");
    expect(drawer).toBeInTheDocument();
    expect(onEscapeKeyDown).not.toHaveBeenCalled();

    within(drawer).getByRole("textbox", { name: "Note" }).focus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onEscapeKeyDown).toHaveBeenCalledOnce();
    expect(document.documentElement).not.toHaveAttribute(ROOT_ATTRIBUTE);
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("lets a caller keep the drawer open on Escape", async () => {
    stubViewport({ docks: true });
    render(<NotesDrawer onEscapeKeyDown={(event) => event.preventDefault()} />);
    const { drawer } = await openDrawer();

    within(drawer).getByRole("textbox", { name: "Note" }).focus();
    await userEvent.keyboard("{Escape}");
    expect(drawer).toBeInTheDocument();
  });

  it("leaves focus with a reader who has moved on to the page", async () => {
    stubViewport({ docks: true });
    render(<NotesDrawer />);
    const { drawer } = await openDrawer();

    const pageField = screen.getByRole("textbox", { name: "Page field" });
    pageField.focus();
    // A synthetic click closes the drawer without moving focus into it first.
    fireEvent.click(within(drawer).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pageField).toHaveFocus();
  });

  it("makes room on the page and keeps toasts clear from md up", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(
      /@media \(width >= 48rem\) \{\s*:root\[data-wallie-drawer-docked\] body \{\s*padding-inline-end: var\(--drawer-inline-size\);/,
    );
    expect(css).toMatch(
      /@media \(width >= 48rem\) \{\s*:root\[data-wallie-drawer-docked\] \.ui-toast-viewport \{/,
    );
    expect(css).toMatch(/\.ui-drawer-content \{[^}]*width: var\(--drawer-inline-size\);/);
  });

  it("keeps the docked title bar as tall as the app's top bar beside it", () => {
    // jsdom has no layout, so this pins the two declarations the geometry depends on: the
    // shell header's 3rem row (`sm:min-h-12`) and the drawer header's matching minimum.
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toMatch(
      /\.ui-drawer-header \{[^}]*min-height: calc\(3rem \+ 1px \+ env\(safe-area-inset-top\)\);/,
    );
    expect(css).toMatch(
      /\.ui-drawer-header \{[^}]*padding: calc\(env\(safe-area-inset-top\) \+ 0\.75rem\) 3\.25rem 0\.75rem 1\.25rem;/,
    );
    expect(css).toMatch(
      /\.ui-drawer-content > \.ui-dialog-close \{\s*top: calc\(env\(safe-area-inset-top\) \+ 0\.5rem\);/,
    );
    const shellHeader = readFileSync(
      join(process.cwd(), "src/components/app-shell/shell-header.tsx"),
      "utf8",
    );
    expect(shellHeader).toMatch(/data-shell-header=""[\s\S]*?sm:min-h-12/);
  });

  it("keeps the fixed inline-comment surfaces beside a docked drawer", () => {
    // Between the dock breakpoint and the comments grid, these are fixed to the viewport edge the
    // drawer covers, so the page offset alone would leave "Add comment" underneath it.
    const css = readFileSync(
      join(process.cwd(), "src/features/sessions/review/inline-artifact-review.module.css"),
      "utf8",
    );
    const docked = css.slice(css.indexOf("@media (48rem <= width < 64rem)"));
    expect(docked).toMatch(
      /:global\(:root\[data-wallie-drawer-docked\]\) \.panel \{\s*inset-inline-end: var\(--drawer-inline-size\);/,
    );
    expect(docked).toMatch(
      /:global\(:root\[data-wallie-drawer-docked\]\) \.selectionAction \{\s*inset-inline-end: calc\(\s*var\(--drawer-inline-size\) \+/,
    );
  });
});

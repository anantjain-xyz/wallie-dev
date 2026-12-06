// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { OverlayProvider } from "@/components/ui/overlay-provider";

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      matches: false,
      media: query,
      removeEventListener: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  document.body.removeAttribute("data-scroll-locked");
  document.body.removeAttribute("style");
});

function renderWithOverlays(children: React.ReactNode) {
  return render(<OverlayProvider>{children}</OverlayProvider>);
}

function SheetDialog({ nested }: { nested?: React.ReactNode }) {
  return (
    <Dialog defaultOpen>
      <DialogContent description="Narrow the list." title="Filter sessions" variant="sheet">
        <label>
          Search
          <input />
        </label>
        {nested}
        <DialogFooter>
          <DialogClose asChild>
            <button type="button">Clear filters</button>
          </DialogClose>
          <button type="button">Show sessions</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

describe("dialog bottom-sheet presentation", () => {
  it("adds the sheet chrome to a sheet dialog without changing its semantics", async () => {
    renderWithOverlays(<SheetDialog />);

    const dialog = await screen.findByRole("dialog", { name: "Filter sessions" });
    expect(dialog).toHaveClass("ui-dialog-content", "ui-dialog-sheet");
    expect(dialog).toHaveAccessibleDescription("Narrow the list.");

    const handle = dialog.querySelector(".ui-dialog-sheet-handle");
    expect(handle).toHaveAttribute("aria-hidden", "true");
    expect(handle).toBe(dialog.firstElementChild);

    expect(dialog.querySelector("header")).toHaveClass("ui-dialog-sheet-header");
    const close = within(dialog).getByRole("button", { name: "Close dialog" });
    expect(close).toHaveClass("ui-dialog-close", "ui-dialog-sheet-close");

    const footer = dialog.querySelector("footer");
    expect(footer).toHaveClass("ui-dialog-sheet-footer");
    expect(footer?.parentElement).toHaveClass("ui-dialog-sheet-body");
  });

  it("keeps a sheet's width guards ahead of caller width utilities below sm", async () => {
    renderWithOverlays(
      <Dialog defaultOpen>
        <DialogContent className="max-w-md" title="Narrow" variant="sheet">
          Body
        </DialogContent>
      </Dialog>,
    );

    const dialog = await screen.findByRole("dialog", { name: "Narrow" });
    expect(dialog).toHaveClass("max-w-md", "max-sm:max-w-none", "max-sm:w-full");
  });

  it("leaves the default and navigation dialogs without sheet chrome", async () => {
    renderWithOverlays(
      <Dialog defaultOpen>
        <DialogContent title="Edit profile">
          <DialogFooter>
            <button type="button">Save</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );

    const dialog = await screen.findByRole("dialog", { name: "Edit profile" });
    expect(dialog.className).not.toMatch(/ui-dialog-sheet|max-sm:/);
    expect(dialog.querySelector(".ui-dialog-sheet-handle")).toBeNull();
    expect(dialog.querySelector("footer")?.className).toBe("mt-6 flex justify-end gap-2");
    expect(dialog.querySelector("header")?.className).toBe("shrink-0 space-y-1.5 pr-8");
  });

  it("does not leak sheet footers into a centred dialog nested inside a sheet", async () => {
    renderWithOverlays(
      <SheetDialog
        nested={
          <Dialog defaultOpen>
            <DialogContent title="Nested">
              <DialogFooter>
                <button type="button">Nested save</button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        }
      />,
    );

    const nestedSave = await screen.findByText("Nested save");
    const nested = nestedSave.closest(".ui-dialog-content");
    expect(nested).not.toBeNull();
    expect(nested).not.toHaveClass("ui-dialog-sheet");
    expect(nestedSave.closest("footer")).not.toHaveClass("ui-dialog-sheet-footer");
    expect(screen.getByText("Show sessions").closest("footer")).toHaveClass(
      "ui-dialog-sheet-footer",
    );
  });

  it("moves focus into the sheet, traps it and closes from the 44px close button", async () => {
    const user = userEvent.setup();
    renderWithOverlays(<SheetDialog />);

    const dialog = await screen.findByRole("dialog", { name: "Filter sessions" });
    await waitFor(() => expect(screen.getByLabelText("Search")).toHaveFocus());
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("has no detectable axe violations while a sheet is open", async () => {
    renderWithOverlays(<SheetDialog />);
    await screen.findByRole("dialog", { name: "Filter sessions" });

    const results = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});

describe("alert dialog action sheet", () => {
  it("presents every alert dialog as a sheet with a stacking footer", async () => {
    renderWithOverlays(
      <AlertDialog defaultOpen>
        <AlertDialogContent description="This cannot be undone." title="Delete sandbox?">
          <AlertDialogFooter className="flex-wrap">
            <AlertDialogCancel>Keep sandbox</AlertDialogCancel>
            <AlertDialogAction>Delete sandbox</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>,
    );

    const dialog = await screen.findByRole("alertdialog", { name: "Delete sandbox?" });
    expect(dialog).toHaveClass("ui-dialog-content", "ui-dialog-sheet");
    expect(dialog.querySelector(".ui-dialog-sheet-handle")).toHaveAttribute("aria-hidden", "true");
    expect(dialog.querySelector("header")).toHaveClass("ui-dialog-sheet-header");
    const footer = dialog.querySelector("footer");
    expect(footer).toHaveClass("ui-dialog-sheet-footer", "flex-wrap");
    expect(footer?.parentElement).toHaveClass("ui-dialog-sheet-body");
    await waitFor(() => expect(screen.getByRole("button", { name: "Keep sandbox" })).toHaveFocus());
  });

  it("orders a destructive confirmation so the action stacks above Cancel", async () => {
    renderWithOverlays(
      <DestructiveConfirmationDialog
        actionLabel="Remove member"
        cancelLabel="Keep member"
        description="They lose workspace access immediately."
        onConfirm={() => undefined}
        onOpenChange={() => undefined}
        open
        pending={false}
        pendingLabel="Removing…"
        title="Remove Wallie from the workspace?"
      />,
    );

    const dialog = await screen.findByRole("alertdialog", {
      name: "Remove Wallie from the workspace?",
    });
    expect(dialog).toHaveClass("ui-dialog-sheet", "max-sm:max-w-none");
    const footer = dialog.querySelector("footer.ui-dialog-sheet-footer");
    // The footer is `column-reverse` below sm: the last DOM child is drawn on top.
    expect(Array.from(footer?.children ?? []).map((child) => child.textContent)).toEqual([
      "Keep member",
      "Remove member",
    ]);
  });
});

describe("sheet stylesheet contract", () => {
  const stylesheet = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
  const sheetBlock = stylesheet.slice(
    stylesheet.indexOf("@media (width < 40rem) {\n    .ui-dialog-sheet {"),
  );

  it("hides the handle by default and scopes sheet geometry below sm", () => {
    expect(stylesheet).toMatch(/\.ui-dialog-sheet-handle \{\s*display: none;/);
    expect(sheetBlock.length).toBeLessThan(stylesheet.length);
    expect(sheetBlock).toMatch(/bottom: var\(--wallie-visual-viewport-bottom-offset\)/);
    expect(sheetBlock).toMatch(
      /max-height: calc\(var\(--wallie-visual-viewport-height\) - var\(--overlay-gutter-block-start\)\)/,
    );
    expect(sheetBlock).toMatch(
      /padding: 0 var\(--overlay-gutter-inline\) var\(--overlay-gutter-block-end\)/,
    );
    expect(sheetBlock).toMatch(
      /border-radius: var\(--overlay-radius\) var\(--overlay-radius\) 0 0/,
    );
    expect(sheetBlock).toMatch(
      /\.ui-dialog-sheet-footer \{[^}]*position: sticky;[^}]*column-reverse/,
    );
  });

  it("caps the fixed header so a long description cannot push the actions out of view", () => {
    expect(sheetBlock).toMatch(
      /\.ui-dialog-sheet-header \{[^}]*max-height: calc\([^}]*\* 0\.45\s*\);[^}]*overflow-y: auto;/,
    );
  });
});

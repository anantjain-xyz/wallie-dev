// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import axe from "axe-core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { KeyboardShortcutsDialog } from "@/components/app-shell/keyboard-shortcuts-dialog";
import type { RegisteredShortcut } from "@/components/app-shell/workspace-shortcuts";
import { OverlayProvider } from "@/components/ui/overlay-provider";

const shortcuts: readonly RegisteredShortcut[] = [
  {
    id: "save-session",
    keys: ["S"],
    label: "Save session",
    section: "page",
    sequence: ["s"],
  },
  {
    ariaKeyShortcuts: "c",
    id: "new-session",
    keys: ["C"],
    label: "New session",
    section: "actions",
    sequence: ["c"],
  },
  {
    id: "inbox",
    keys: ["G", "I"],
    label: "Inbox",
    section: "navigation",
    sequence: ["g", "i"],
  },
];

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

function renderShortcutsDialog() {
  render(
    <OverlayProvider>
      <KeyboardShortcutsDialog
        enabled
        onEnabledChange={vi.fn()}
        onOpenChange={vi.fn()}
        open
        shortcuts={shortcuts}
      />
    </OverlayProvider>,
  );
}

describe("KeyboardShortcutsDialog scroll containers", () => {
  it("keeps the outer dialog non-scrolling so only the body scrolls", async () => {
    renderShortcutsDialog();

    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(dialog).toHaveAttribute("data-wallie-shortcuts-dialog");
    expect(dialog).toHaveClass("flex", "flex-col", "overflow-hidden");
  });

  it("hides both scrollbars and limits overflow to the vertical axis on the body", async () => {
    renderShortcutsDialog();

    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    const body = dialog.querySelector(".overflow-y-auto");

    expect(body).not.toBeNull();
    expect(body).toHaveClass(
      "min-h-0",
      "overflow-x-hidden",
      "overflow-y-auto",
      "overscroll-contain",
      "[scrollbar-width:none]",
      "[&::-webkit-scrollbar]:hidden",
    );
  });

  it("renders every shortcut section, the toggle, and the close action", async () => {
    renderShortcutsDialog();

    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(dialog).getByRole("heading", { name: "On this page" })).toBeVisible();
    expect(within(dialog).getByRole("heading", { name: "Actions" })).toBeVisible();
    expect(within(dialog).getByRole("heading", { name: "Navigation" })).toBeVisible();
    expect(within(dialog).getByRole("heading", { name: "Dialogs & forms" })).toBeVisible();
    expect(
      within(dialog).getByRole("checkbox", { name: /Single-key shortcuts/u }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /^Close$/u })).toBeVisible();
  });

  it("has no detectable axe violations", async () => {
    renderShortcutsDialog();
    await screen.findByRole("dialog", { name: "Keyboard shortcuts" });

    const results = await axe.run(document.body, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});

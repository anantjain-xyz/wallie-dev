// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountMenu } from "@/components/app-shell/account-menu";
import { OverlayProvider } from "@/components/ui/overlay-provider";

beforeEach(() => {
  class ResizeObserverStub {
    disconnect() {}
    observe() {}
    unobserve() {}
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.themePreference;
});

describe("AccountMenu", () => {
  it("uses the shared menu, focuses its first action, and restores trigger focus", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <OverlayProvider>
        <AccountMenu email="owner@example.com" />
      </OverlayProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Account: owner@example.com" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).not.toHaveAttribute("title");
    expect(trigger).toHaveTextContent("O");

    await user.click(trigger);
    const menu = await screen.findByRole("menu", { name: "Account" });
    expect(menu).toBeVisible();
    // Below `sm` the shared menu docks as a bottom sheet with its title row.
    expect(menu).toHaveClass("ui-menu-sheet");
    expect(menu.querySelector(".ui-popup-sheet-title")).toHaveTextContent("Account");
    expect(screen.getByRole("menuitem", { name: "Sign out everywhere" })).toHaveFocus();
    expect(screen.getByText("owner@example.com")).toBeVisible();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Account" })).toBeNull());
    expect(trigger).toHaveFocus();

    const results = await axe.run(container, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it("falls back to a generic accessible name when no email is known", () => {
    render(
      <OverlayProvider>
        <AccountMenu email={null} />
      </OverlayProvider>,
    );

    expect(screen.getByRole("button", { name: "Account" })).toHaveTextContent("?");
  });

  it("offers the theme switch before sign-out only when the phone header asks for it", async () => {
    const user = userEvent.setup();
    document.documentElement.dataset.theme = "light";
    const { rerender } = render(
      <OverlayProvider>
        <AccountMenu email="owner@example.com" />
      </OverlayProvider>,
    );
    const trigger = screen.getByRole("button", { name: "Account: owner@example.com" });

    await user.click(trigger);
    await screen.findByRole("menu", { name: "Account" });
    expect(screen.queryByRole("menuitem", { name: /^Theme: / })).toBeNull();
    await user.keyboard("{Escape}");

    rerender(
      <OverlayProvider>
        <AccountMenu email="owner@example.com" phoneThemeItem />
      </OverlayProvider>,
    );
    await user.click(trigger);
    const items = await screen.findAllByRole("menuitem");
    // Sign-out stays last in the phone sheet; at `sm` and up the theme item is not displayed.
    expect(items.map((item) => item.textContent)).toEqual(["Theme: System", "Sign out everywhere"]);
    expect(items[0]).toHaveClass("sm:hidden");
    expect(items[1]).not.toHaveClass("sm:hidden");

    await user.click(items[0]!);
    expect(document.documentElement.dataset.theme).toBe("dark");

    // The item cycles System → Dark → Light → System, naming the current setting each time.
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "Theme: Dark" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    await user.click(trigger);
    expect(await screen.findByRole("menuitem", { name: "Theme: Light" })).toBeVisible();
  });

  it("starts sign-out before the menu can unmount its form", async () => {
    const requestSubmit = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => undefined);
    const user = userEvent.setup();

    render(
      <OverlayProvider>
        <AccountMenu email="owner@example.com" />
      </OverlayProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Account: owner@example.com" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out everywhere" }));

    expect(requestSubmit).toHaveBeenCalledOnce();
    expect(screen.getByRole("menu", { name: "Account" })).toBeVisible();
  });
});

// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SESSIONS_VIEW_STORAGE_KEY } from "@/components/app-shell/sessions-view-preference";
import { SessionsViewNavigation } from "@/features/sessions/components/sessions-view-navigation";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("SessionsViewNavigation", () => {
  it("stores board on an unmodified primary Board click", () => {
    render(<SessionsViewNavigation factory="all" view="list" workspaceSlug="acme" />);

    fireEvent.click(screen.getByRole("link", { name: "Board" }), { button: 0 });

    expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBe("board");
  });

  it("stores list on an unmodified primary List click", () => {
    render(<SessionsViewNavigation factory="all" view="board" workspaceSlug="acme" />);

    fireEvent.click(screen.getByRole("link", { name: "List" }), { button: 0 });

    expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBe("list");
  });

  it.each([{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }])(
    "ignores a modified click %j",
    (modifiers) => {
      render(<SessionsViewNavigation factory="all" view="list" workspaceSlug="acme" />);

      fireEvent.click(screen.getByRole("link", { name: "Board" }), {
        button: 0,
        ...modifiers,
      });

      expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBeNull();
    },
  );

  it("keeps the current view as a non-link with aria-current", () => {
    render(<SessionsViewNavigation factory="all" view="board" workspaceSlug="acme" />);

    const current = screen.getByText("Board");
    expect(current).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("link", { name: "Board" })).toBeNull();
  });
});

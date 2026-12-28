// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SessionsViewNavigation } from "@/features/sessions/components/sessions-view-navigation";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

afterEach(cleanup);

describe("SessionsViewNavigation", () => {
  it("keeps the current view as a non-link with aria-current", () => {
    render(<SessionsViewNavigation factory="all" view="board" workspaceSlug="acme" />);

    const current = screen.getByText("Board");
    expect(current).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("link", { name: "Board" })).toBeNull();
  });
});

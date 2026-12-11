// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PendingInboxState } from "./inbox-pending-context";

const state = vi.hoisted(() => ({
  current: null as PendingInboxState | null,
}));

vi.mock("./inbox-pending-context", () => ({
  useOptionalPendingInbox: () => state.current,
}));

import { InboxNavBadge } from "./inbox-nav-badge";

function pending(total: number, status: PendingInboxState["status"] = "ready"): PendingInboxState {
  return status === "ready"
    ? {
        counts: { clarification: 0, review: total },
        reportVerifiedCounts: vi.fn(),
        status,
        total,
      }
    : { counts: null, reportVerifiedCounts: vi.fn(), status, total: null };
}

beforeEach(() => {
  state.current = null;
});

afterEach(() => {
  cleanup();
});

describe("InboxNavBadge", () => {
  it("keeps the Inbox link accessible name while showing the count", () => {
    state.current = pending(3);
    render(
      <a href="#inbox">
        Inbox
        <InboxNavBadge />
      </a>,
    );
    expect(screen.getByRole("link", { name: "Inbox" })).toBeVisible();
    expect(screen.getByText("3")).toHaveAttribute("aria-hidden", "true");
  });

  it("uses the theme's paired primary colors", () => {
    state.current = pending(1);
    const { container } = render(<InboxNavBadge />);
    const badge = container.querySelector("[data-inbox-pending-badge]");
    expect(badge).toHaveClass("bg-primary", "text-primary-foreground");
    expect(badge).not.toHaveClass("text-white");
  });

  it("caps a large count at 99+", () => {
    state.current = pending(120);
    render(<InboxNavBadge />);
    expect(screen.getByText("99+")).toBeVisible();
  });

  it("hides a zero or unverified count", () => {
    state.current = pending(0);
    const view = render(<InboxNavBadge />);
    expect(view.container).toBeEmptyDOMElement();

    state.current = pending(0, "loading");
    view.rerender(<InboxNavBadge />);
    expect(view.container).toBeEmptyDOMElement();

    state.current = null;
    view.rerender(<InboxNavBadge />);
    expect(view.container).toBeEmptyDOMElement();
  });
});

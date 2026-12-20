// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BotNavBadge, BotUnreadCount } from "./bot-nav-badge";
import type { BotUnreadState } from "./bot-unread-context";

const state = vi.hoisted(() => ({ value: null as BotUnreadState | null }));
vi.mock("./bot-unread-context", () => ({ useOptionalBotUnread: () => state.value }));

afterEach(() => {
  cleanup();
  state.value = null;
});

const report = vi.fn();

describe("BotNavBadge", () => {
  it("shows a verified unread count, hidden from the link's name", () => {
    state.value = { status: "ready", botId: "b", unread: 3, reportVerifiedUnread: report };
    const { container } = render(
      <span role="link">
        Wallie
        <BotNavBadge />
      </span>,
    );
    expect(screen.getByRole("link", { name: "Wallie" })).toBeInTheDocument();
    const badge = container.querySelector("[data-bot-unread-badge]");
    expect(badge).toHaveTextContent("3");
    expect(badge).toHaveAttribute("aria-hidden", "true");
  });

  it.each([
    ["no provider", null],
    ["nothing unread", { status: "ready", botId: "b", unread: 0, reportVerifiedUnread: report }],
    [
      "a count being read",
      { status: "loading", botId: null, unread: null, reportVerifiedUnread: report },
    ],
    ["no bot", { status: "none", botId: null, unread: null, reportVerifiedUnread: report }],
    ["a failed read", { status: "error", botId: null, unread: null, reportVerifiedUnread: report }],
  ] as const)("shows nothing for %s", (_label, value) => {
    state.value = value as BotUnreadState | null;
    const { container } = render(<BotNavBadge />);
    expect(container).toBeEmptyDOMElement();
  });

  it("caps the count at 99+", () => {
    const { container } = render(<BotUnreadCount count={100} />);
    expect(container).toHaveTextContent("99+");
  });
});

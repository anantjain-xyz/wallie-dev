// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PendingInboxState } from "./inbox-pending-context";

const state = vi.hoisted(() => ({
  current: { counts: null, status: "loading", total: null } as PendingInboxState,
}));
const controller = vi.hoisted(() => ({
  clear: vi.fn(),
  dispose: vi.fn(),
  show: vi.fn(async () => {}),
}));

vi.mock("./inbox-pending-context", () => ({
  usePendingInbox: () => state.current,
}));
vi.mock("./inbox-favicon-controller", () => ({
  createInboxFaviconController: () => controller,
}));

import { InboxFaviconBadge } from "./inbox-favicon-badge";

beforeEach(() => {
  controller.clear.mockClear();
  controller.dispose.mockClear();
  controller.show.mockClear();
  state.current = {
    counts: null,
    reportVerifiedCounts: vi.fn(),
    status: "loading",
    total: null,
  };
});

afterEach(() => {
  cleanup();
});

describe("InboxFaviconBadge", () => {
  it("shows the formatted count once the workspace count is verified", () => {
    state.current = {
      counts: { clarification: 1, review: 2 },
      reportVerifiedCounts: vi.fn(),
      status: "ready",
      total: 3,
    };
    render(<InboxFaviconBadge />);
    expect(controller.show).toHaveBeenCalledWith("3");
    expect(controller.clear).not.toHaveBeenCalled();
  });

  it("passes 0 through to the controller once verified", () => {
    state.current = {
      counts: { clarification: 0, review: 0 },
      reportVerifiedCounts: vi.fn(),
      status: "ready",
      total: 0,
    };
    render(<InboxFaviconBadge />);
    expect(controller.show).toHaveBeenCalledWith("0");
    expect(controller.clear).not.toHaveBeenCalled();
  });

  it("caps a large count at 99+", () => {
    state.current = {
      counts: { clarification: 40, review: 80 },
      reportVerifiedCounts: vi.fn(),
      status: "ready",
      total: 120,
    };
    render(<InboxFaviconBadge />);
    expect(controller.show).toHaveBeenCalledWith("99+");
  });

  it("clears an unverified count and restores the icon and title on unmount", () => {
    const view = render(<InboxFaviconBadge />);
    expect(controller.clear).toHaveBeenCalled();
    expect(controller.show).not.toHaveBeenCalled();

    view.unmount();
    expect(controller.dispose).toHaveBeenCalledOnce();
  });
});

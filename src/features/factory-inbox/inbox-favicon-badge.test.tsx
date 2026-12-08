// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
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
const createController = vi.hoisted(() => vi.fn(() => controller));

vi.mock("./inbox-pending-context", () => ({
  usePendingInbox: () => state.current,
}));
vi.mock("./inbox-favicon-controller", () => ({
  createInboxFaviconController: createController,
}));

import { InboxFaviconBadge } from "./inbox-favicon-badge";

function ready(total: number): PendingInboxState {
  return {
    counts: { clarification: 0, review: total },
    reportVerifiedCounts: vi.fn(),
    status: "ready",
    total,
  };
}

beforeEach(() => {
  controller.clear.mockClear();
  controller.dispose.mockClear();
  controller.show.mockClear();
  createController.mockClear();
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
  it("loads the controller and shows the formatted count once verified", async () => {
    state.current = {
      counts: { clarification: 1, review: 2 },
      reportVerifiedCounts: vi.fn(),
      status: "ready",
      total: 3,
    };
    const view = render(<InboxFaviconBadge />);
    await waitFor(() => expect(controller.show).toHaveBeenCalledWith("3"));
    expect(controller.clear).not.toHaveBeenCalled();

    // Subsequent updates reuse the already-loaded controller synchronously.
    state.current = ready(5);
    view.rerender(<InboxFaviconBadge />);
    expect(controller.show).toHaveBeenLastCalledWith("5");
    expect(createController).toHaveBeenCalledOnce();
  });

  it("passes 0 through to the controller once verified", async () => {
    state.current = ready(0);
    render(<InboxFaviconBadge />);
    await waitFor(() => expect(controller.show).toHaveBeenCalledWith("0"));
    expect(controller.clear).not.toHaveBeenCalled();
  });

  it("caps a large count at 99+", async () => {
    state.current = ready(120);
    render(<InboxFaviconBadge />);
    await waitFor(() => expect(controller.show).toHaveBeenCalledWith("99+"));
  });

  it("defers loading while unverified, clears after becoming unverified, and disposes on unmount", async () => {
    const view = render(<InboxFaviconBadge />);
    expect(createController).not.toHaveBeenCalled();
    expect(controller.show).not.toHaveBeenCalled();

    state.current = ready(2);
    view.rerender(<InboxFaviconBadge />);
    await waitFor(() => expect(controller.show).toHaveBeenCalledWith("2"));

    state.current = {
      counts: null,
      reportVerifiedCounts: vi.fn(),
      status: "loading",
      total: null,
    };
    view.rerender(<InboxFaviconBadge />);
    expect(controller.clear).toHaveBeenCalledOnce();

    view.unmount();
    expect(controller.dispose).toHaveBeenCalledOnce();
  });

  it("ignores an unmounted render whose controller import finishes afterwards", async () => {
    state.current = ready(4);
    const view = render(<InboxFaviconBadge />);
    view.unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(createController).not.toHaveBeenCalled();
    expect(controller.show).not.toHaveBeenCalled();
  });

  it("applies only the latest count if it changes before the controller import resolves", async () => {
    state.current = ready(1);
    const view = render(<InboxFaviconBadge />);
    state.current = ready(7);
    view.rerender(<InboxFaviconBadge />);

    await waitFor(() => expect(controller.show).toHaveBeenCalledOnce());
    expect(controller.show).toHaveBeenCalledWith("7");
  });
});

// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PendingInboxState } from "./inbox-pending-context";

const state = vi.hoisted(() => ({
  current: { counts: null, status: "loading", total: null } as PendingInboxState,
}));
const faviconController = vi.hoisted(() => ({
  clear: vi.fn(),
  dispose: vi.fn(),
  show: vi.fn(async () => {}),
}));
const titleController = vi.hoisted(() => ({
  clear: vi.fn(),
  dispose: vi.fn(),
  show: vi.fn(),
}));

vi.mock("./inbox-pending-context", () => ({
  usePendingInbox: () => state.current,
}));
vi.mock("./inbox-favicon-controller", () => ({
  createInboxFaviconController: () => faviconController,
}));
vi.mock("./inbox-title-controller", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./inbox-title-controller")>();
  return {
    ...actual,
    createInboxTitleController: () => titleController,
  };
});

import { InboxFaviconBadge } from "./inbox-favicon-badge";

beforeEach(() => {
  faviconController.clear.mockClear();
  faviconController.dispose.mockClear();
  faviconController.show.mockClear();
  titleController.clear.mockClear();
  titleController.dispose.mockClear();
  titleController.show.mockClear();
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
  it("shows the formatted count in the favicon and title once verified", () => {
    state.current = {
      counts: { clarification: 1, review: 2 },
      reportVerifiedCounts: vi.fn(),
      status: "ready",
      total: 3,
    };
    render(<InboxFaviconBadge />);
    expect(faviconController.show).toHaveBeenCalledWith("3");
    expect(faviconController.clear).not.toHaveBeenCalled();
    expect(titleController.show).toHaveBeenCalledWith("3");
    expect(titleController.clear).not.toHaveBeenCalled();
  });

  it("shows 0 in the favicon while omitting (0) from the document title", () => {
    state.current = {
      counts: { clarification: 0, review: 0 },
      reportVerifiedCounts: vi.fn(),
      status: "ready",
      total: 0,
    };
    render(<InboxFaviconBadge />);
    expect(faviconController.show).toHaveBeenCalledWith("0");
    expect(titleController.show).not.toHaveBeenCalled();
    expect(titleController.clear).toHaveBeenCalledOnce();
  });

  it("caps a large count at 99+ in both favicon and title", () => {
    state.current = {
      counts: { clarification: 40, review: 80 },
      reportVerifiedCounts: vi.fn(),
      status: "ready",
      total: 120,
    };
    render(<InboxFaviconBadge />);
    expect(faviconController.show).toHaveBeenCalledWith("99+");
    expect(titleController.show).toHaveBeenCalledWith("99+");
  });

  it("clears an unverified count and restores the icon and title on unmount", () => {
    const view = render(<InboxFaviconBadge />);
    expect(faviconController.clear).toHaveBeenCalled();
    expect(faviconController.show).not.toHaveBeenCalled();
    expect(titleController.clear).toHaveBeenCalled();
    expect(titleController.show).not.toHaveBeenCalled();

    view.unmount();
    expect(faviconController.dispose).toHaveBeenCalledOnce();
    expect(titleController.dispose).toHaveBeenCalledOnce();
  });
});

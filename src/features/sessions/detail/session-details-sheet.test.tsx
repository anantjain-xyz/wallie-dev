// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement, createRef, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { SessionDetailsSheet, type SessionDetailsSheetProps } from "./session-details-sheet";

const now = "2026-11-18T21:00:00.000Z";
const session: SessionDetailsSheetProps["session"] = {
  attachments: [],
  createdAt: now,
  id: "11111111-1111-4111-8111-111111111111",
  linearIssueId: "ENG-12",
  linearIssueUrl: "https://linear.app/acme/issue/ENG-12",
  promptMd: "Add SSO for the Business plan.",
  pullRequests: [],
};

function renderSheet(overrides: Partial<SessionDetailsSheetProps> = {}) {
  const onOpenChange = vi.fn();
  render(
    createElement(
      OverlayProvider,
      null,
      createElement(SessionDetailsSheet, {
        creatorDisplayName: "Ada",
        initialNow: now,
        onOpenChange,
        open: true,
        repository: {
          defaultBranch: "main",
          fullName: "acme/webapp",
          htmlUrl: "https://github.com/acme/webapp",
        },
        restoreFocusRef: createRef<HTMLElement>(),
        session,
        ...overrides,
      }),
    ),
  );
  return { onOpenChange };
}

afterEach(cleanup);

describe("SessionDetailsSheet", () => {
  it("opens as a bottom sheet that leads with the original request, then the source", async () => {
    renderSheet();
    const dialog = await screen.findByRole("dialog", { name: "Details" });
    expect(dialog).toHaveClass("ui-dialog-sheet");
    const headings = within(dialog)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
    expect(headings).toEqual(["Original request", "Source"]);
    expect(within(dialog).getByText("Add SSO for the Business plan.")).toBeInTheDocument();
    expect(within(dialog).getByText(/^Ada ·/)).toBeInTheDocument();
    const repository = within(dialog).getByRole("link", { name: "acme/webapp" });
    expect(repository).toHaveAttribute("href", "https://github.com/acme/webapp");
    expect(repository).toHaveClass("min-h-11");
    expect(within(dialog).getByRole("link", { name: "ENG-12" })).toHaveClass("min-h-11");
    expect(within(dialog).getByText("main")).toBeInTheDocument();
    expect(within(dialog).getByText("No pull request linked")).toBeInTheDocument();
  });

  it("lists linked pull requests and skips the repository rows when none is connected", async () => {
    renderSheet({
      repository: null,
      session: {
        ...session,
        pullRequests: [
          { id: "pr-1", pullRequestNumber: 42, pullRequestUrl: "https://github.com/a/b/pull/42" },
        ],
      },
    });
    const dialog = await screen.findByRole("dialog", { name: "Details" });
    expect(within(dialog).queryByText("Repository")).toBeNull();
    expect(within(dialog).getByRole("link", { name: "PR #42" })).toHaveAttribute(
      "href",
      "https://github.com/a/b/pull/42",
    );
  });

  it("does not show the raw UUID of a Linear issue linked before keys were stored", async () => {
    renderSheet({ session: { ...session, linearIssueId: session.id } });
    const dialog = await screen.findByRole("dialog", { name: "Details" });
    expect(within(dialog).getByRole("link", { name: "Open Linear issue" })).toHaveAttribute(
      "href",
      session.linearIssueUrl,
    );
    expect(within(dialog).queryByText(session.id)).toBeNull();
  });

  it("returns focus to the control that opened it", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      const triggerRef = useRef<HTMLButtonElement | null>(null);
      return createElement(
        OverlayProvider,
        null,
        createElement("button", { onClick: () => setOpen(true), ref: triggerRef }, "Details"),
        createElement(SessionDetailsSheet, {
          creatorDisplayName: null,
          initialNow: now,
          onOpenChange: setOpen,
          open,
          repository: null,
          restoreFocusRef: triggerRef,
          session,
        }),
      );
    }
    render(createElement(Harness));
    const trigger = screen.getByRole("button", { name: "Details" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Details" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

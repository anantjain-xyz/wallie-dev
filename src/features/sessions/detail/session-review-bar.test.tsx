// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceShortcutsProvider } from "@/components/app-shell/workspace-shortcuts-context";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import {
  DECISION_BLOCK_SIZE_PROPERTY,
  SessionReviewBar,
} from "@/features/sessions/detail/session-review-bar";
import type { ApprovalReview } from "@/features/sessions/detail/use-approval-review";

const approvalState = vi.hoisted(() => ({
  value: { reviewRevision: 7, blockingCount: 0 } as ApprovalReview | null,
  error: null as string | null,
  refresh: vi.fn(),
}));

vi.mock("@/features/sessions/detail/use-approval-review", () => ({
  useApprovalReview: () => approvalState,
}));

const reviewArtifact = { artifactId: "artifact-1", stageId: "stage-1", version: 1 };

function renderBar(overrides: Partial<Parameters<typeof SessionReviewBar>[0]> = {}) {
  const onApprove = vi.fn();
  const onReject = vi.fn().mockResolvedValue("accepted");

  const view = render(
    createElement(
      OverlayProvider,
      null,
      createElement(SessionReviewBar, {
        approveLabel: "Approve & advance",
        mode: { canApprove: true, kind: "reviewable" },
        onApprove,
        onReject,
        reviewArtifact,
        phaseActionPending: null,
        ...overrides,
      }),
    ),
  );

  return { ...view, onApprove, onReject };
}

describe("SessionReviewBar", () => {
  afterEach(() => {
    approvalState.value = { reviewRevision: 7, blockingCount: 0 };
    approvalState.error = null;
    cleanup();
    vi.unstubAllGlobals();
  });

  it("approves with a single confirmation click", () => {
    const { onApprove } = renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Approve & advance" }));
    expect(onApprove).toHaveBeenCalledExactlyOnceWith(reviewArtifact);
  });

  it("keeps the decision line in place while review comments are checked", () => {
    const approveDescription = "Approval queues Build.";
    approvalState.value = null;
    const view = renderBar({ approveDescription, sessionId: "session-1", stageName: "Plan" });
    const checking = screen.getByText("Checking review comments…");
    expect(checking).toHaveAttribute("role", "status");
    expect(checking).toHaveClass("sr-only");
    const description = screen.getByText(approveDescription);
    expect(description.parentElement).toHaveTextContent("Plan v1 · Approval queues Build.");
    expect(screen.getByRole("button", { name: "Approve & advance" })).toBeDisabled();
    const decision = description.parentElement!.parentElement!.parentElement!;
    const rows = Array.from(decision.children).map((row) => row.tagName);

    approvalState.value = { reviewRevision: 7, blockingCount: 0 };
    view.rerender(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionReviewBar, {
          approveDescription,
          approveLabel: "Approve & advance",
          mode: { canApprove: true, kind: "reviewable" },
          onApprove: vi.fn(),
          onReject: vi.fn(),
          phaseActionPending: null,
          reviewArtifact,
          sessionId: "session-1",
          stageName: "Plan",
        }),
      ),
    );
    expect(screen.queryByText("Checking review comments…")).toBeNull();
    expect(screen.getByText(approveDescription)).toBe(description);
    expect(Array.from(decision.children).map((row) => row.tagName)).toEqual(rows);
    expect(screen.getByRole("button", { name: "Approve & advance" })).toBeEnabled();
  });

  it("announces an unconfirmed artifact without a row of its own", () => {
    renderBar({
      approveDescription: "Approval queues Build.",
      reviewArtifact: null,
      sessionId: "s",
    });
    const checking = screen.getByText("Checking the displayed artifact…");
    expect(checking).toHaveAttribute("role", "status");
    expect(checking).toHaveClass("sr-only");
    expect(screen.getByText("Approval queues Build.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Request changes" })).toBeDisabled();
  });

  it("announces the archive consequence when focusing the approval action", () => {
    const description = "Final-stage approval may also archive the session.";
    renderBar({ approveLabel: "Approve stage", approveDescription: description });
    expect(screen.getByRole("button", { name: "Approve stage" })).toHaveAccessibleDescription(
      description,
    );
  });

  it("labels a final approval that merges the pull request", () => {
    const { onApprove } = renderBar({
      approveLabel: "Approve Build and merge the pull request",
      approveText: "Approve and merge",
    });
    const approve = screen.getByRole("button", {
      name: "Approve Build and merge the pull request",
    });
    expect(approve).toHaveTextContent("Approve and merge");
    fireEvent.click(approve);
    expect(onApprove).toHaveBeenCalledExactlyOnceWith(reviewArtifact);
  });

  it("opens the exact earlier-version blocker with no PR gate and advances to the next blocker", async () => {
    const first = {
      artifactId: "artifact-previous",
      artifactVersion: 1,
      threadId: "first",
      stageSlug: "plan",
    };
    const second = { ...first, artifactVersion: 2, artifactId: "artifact-2", threadId: "next" };
    const thread = {
      id: first.threadId,
      artifact_id: first.artifactId,
      artifact_version: first.artifactVersion,
      stage_slug: first.stageSlug,
      status: "open",
      kind: "blocking",
      author_label: "Reviewer",
      revision: 3,
      anchor: { quote: "Exact earlier passage" },
    };
    let resolved = false;
    const reviewPath = "/api/sessions/session-1/reviews";
    const threadPath = `${reviewPath}/${first.threadId}`;
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(url, "http://localhost");
      if (pathname === threadPath && init?.method === "PATCH") {
        resolved = true;
        return Response.json({ thread: { ...thread, status: "resolved", revision: 4 } });
      }
      if (pathname === `${threadPath}/comments`)
        return Response.json({ comments: [], nextCursor: null });
      if (pathname === threadPath)
        return Response.json({
          thread: resolved ? { ...thread, status: "resolved", revision: 4 } : thread,
          submittedThreadRevision: null,
        });
      if (pathname === reviewPath && searchParams.get("artifactId") === first.artifactId)
        return Response.json({
          threads: [],
          nextCursor: null,
          reviewRevision: resolved ? 8 : 7,
          submittedThreadRevisions: {},
          counts: { total: 1, open: resolved ? 0 : 1, blocking: resolved ? 0 : 1 },
          viewer: { memberId: "reviewer", canReview: true, readOnlyReason: null },
        });
      return Response.json({ error: "Unexpected review request." }, { status: 404 });
    });
    vi.stubGlobal("fetch", fetcher);
    approvalState.value = { reviewRevision: 7, blockingCount: 2, blockingTarget: first };
    const props = {
      sessionId: "session-1",
      stageNames: { plan: "Planning" },
      onRefreshReview: () => {
        approvalState.value = { reviewRevision: 8, blockingCount: 1, blockingTarget: second };
      },
    };
    const view = renderBar(props);
    expect(screen.getByRole("button", { name: /Approve/ })).toBeDisabled();
    fireEvent.click(
      screen.getByRole("button", { name: "Open blocking request (Planning · Version 1)" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Blocking request" });
    expect(dialog).toHaveAccessibleDescription("Planning · Version 1");
    const selectedThread = await within(dialog).findByRole("region", {
      name: "Selected review thread",
    });
    expect(within(selectedThread).getByText("Exact earlier passage")).toBeVisible();
    expect(fetcher).toHaveBeenCalledWith(
      "/api/sessions/session-1/reviews?artifactId=artifact-previous",
      expect.anything(),
    );
    expect(fetcher).toHaveBeenCalledWith(
      "/api/sessions/session-1/reviews/first",
      expect.anything(),
    );
    fireEvent.change(within(dialog).getByLabelText("Reason (required)"), {
      target: { value: "Verified against the current material." },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Resolve thread" }));
    expect(await within(dialog).findByText("Thread resolved.")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith(
      "/api/sessions/session-1/reviews/first",
      expect.objectContaining({ method: "PATCH" }),
    );
    const patch = fetcher.mock.calls.find(
      ([url, init]) => url === threadPath && init?.method === "PATCH",
    );
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({
      expectedRevision: 3,
      status: "resolved",
      reason: "Verified against the current material.",
      requestId: expect.any(String),
    });
    view.rerender(
      <OverlayProvider>
        <SessionReviewBar
          {...props}
          approveLabel="Approve stage"
          mode={{ canApprove: true, kind: "reviewable" }}
          onApprove={vi.fn()}
          onReject={vi.fn()}
          phaseActionPending={null}
          reviewArtifact={reviewArtifact}
        />
      </OverlayProvider>,
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    const next = screen.getByRole("button", {
      name: "Open blocking request (Planning · Version 2)",
    });
    await waitFor(() => expect(next).toHaveFocus());
    expect(screen.getByRole("button", { name: "Approve stage" })).toBeDisabled();
  });

  it("preserves the draft and refuses to retarget it when the reviewed output changes", async () => {
    const onReject = vi.fn().mockResolvedValue("rejected");
    const view = renderBar({ onReject });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const feedback = await screen.findByLabelText("Feedback for Wallie");
    fireEvent.change(feedback, { target: { value: "Feedback for the original artifact." } });
    view.rerender(
      createElement(
        OverlayProvider,
        null,
        createElement(SessionReviewBar, {
          approveLabel: "Approve & advance",
          mode: { canApprove: true, kind: "reviewable" },
          onApprove: vi.fn(),
          onReject,
          reviewArtifact: { artifactId: "replacement-artifact", stageId: "stage-2", version: 1 },
          phaseActionPending: null,
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
    expect(onReject).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Queue rerun" })).toBeDisabled();
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent(
      "The artifact changed",
    );
    expect(feedback).toHaveValue("Feedback for the original artifact.");
  });

  it("rejects whitespace-only feedback and keeps the dialog open", async () => {
    const { onReject } = renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Feedback for Wallie"), {
      target: { value: "   \n\t  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
    expect(onReject).not.toHaveBeenCalled();
    expect(await screen.findByText(/Feedback is required/)).toBeTruthy();
    expect(screen.getByLabelText("Feedback for Wallie")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Feedback for Wallie")).toHaveAccessibleDescription(
      "Feedback is required. Whitespace-only notes are not accepted.",
    );
    fireEvent.change(screen.getByLabelText("Feedback for Wallie"), {
      target: { value: "Fix the copy" },
    });
    expect(screen.getByLabelText("Feedback for Wallie")).toHaveAttribute("aria-invalid", "false");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("preserves feedback when reject submission fails", async () => {
    const onReject = vi.fn().mockResolvedValue("rejected");
    renderBar({ onReject });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    await screen.findByRole("dialog");
    fireEvent.change(screen.getByLabelText("Feedback for Wallie"), {
      target: { value: "Please fix the tone." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
    await waitFor(() =>
      expect(onReject).toHaveBeenCalledWith("Please fix the tone.", reviewArtifact),
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByLabelText("Feedback for Wallie")).toHaveValue("Please fix the tone.");
  });

  it.each([
    ["Command+Enter", { metaKey: true }],
    ["Ctrl+Enter", { ctrlKey: true }],
  ])("queues a rerun with %s from the feedback field", async (_label, modifier) => {
    const { onReject } = renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const feedback = await screen.findByLabelText("Feedback for Wallie");
    fireEvent.change(feedback, { target: { value: "Address the review feedback." } });

    fireEvent.keyDown(feedback, { key: "Enter", ...modifier });

    await waitFor(() =>
      expect(onReject).toHaveBeenCalledWith("Address the review feedback.", reviewArtifact),
    );
  });

  it("leaves bare Enter to the feedback field", async () => {
    const { onReject } = renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const feedback = await screen.findByLabelText("Feedback for Wallie");
    fireEvent.change(feedback, { target: { value: "First line\nSecond line" } });

    expect(fireEvent.keyDown(feedback, { key: "Enter" })).toBe(true);
    expect(onReject).not.toHaveBeenCalled();
    expect(feedback).toHaveValue("First line\nSecond line");
  });

  it("uses the existing validation path for shortcut submission", async () => {
    const { onReject } = renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const feedback = await screen.findByLabelText("Feedback for Wallie");
    fireEvent.change(feedback, { target: { value: "   \n\t  " } });

    fireEvent.keyDown(feedback, { key: "Enter", metaKey: true });

    expect(onReject).not.toHaveBeenCalled();
    expect(await screen.findByText(/Feedback is required/)).toBeTruthy();
    expect(screen.getByLabelText("Feedback for Wallie")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Feedback for Wallie")).toHaveAccessibleDescription(
      "Feedback is required. Whitespace-only notes are not accepted.",
    );
    fireEvent.change(screen.getByLabelText("Feedback for Wallie"), {
      target: { value: "Fix the copy" },
    });
    expect(screen.getByLabelText("Feedback for Wallie")).toHaveAttribute("aria-invalid", "false");
    expect(feedback).toHaveFocus();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("prevents repeated shortcuts from queueing duplicate reruns", async () => {
    let resolveReject: ((value: "accepted") => void) | undefined;
    const onReject = vi.fn(
      () =>
        new Promise<"accepted">((resolve) => {
          resolveReject = resolve;
        }),
    );
    renderBar({ onReject });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const feedback = await screen.findByLabelText("Feedback for Wallie");
    fireEvent.change(feedback, { target: { value: "Address the review feedback." } });

    fireEvent.keyDown(feedback, { key: "Enter", metaKey: true });
    fireEvent.keyDown(feedback, { key: "Enter", metaKey: true, repeat: true });

    expect(onReject).toHaveBeenCalledTimes(1);
    resolveReject?.("accepted");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("exposes the rerun shortcut without changing the button name", async () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const button = await screen.findByRole("button", { name: "Queue rerun" });
    expect(button).toHaveAttribute("aria-keyshortcuts", "Meta+Enter Control+Enter");
  });

  it("prevents duplicate submit while a phase action is pending", () => {
    const { onApprove } = renderBar({ phaseActionPending: "approve" });
    fireEvent.click(screen.getByRole("button", { name: /Approving/ }));
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("shows an explicit read-only reason for unauthorized sessions", () => {
    renderBar({
      mode: {
        kind: "unauthorized",
        reason: "You are not authorized to approve or request changes on this stage.",
      },
    });
    expect(screen.getByText(/not authorized/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve & advance" })).toBeNull();
  });

  it("keeps Request changes when approve is unauthorized", () => {
    renderBar({ mode: { canApprove: false, kind: "reviewable" } });
    expect(screen.getByRole("button", { name: "Request changes" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve & advance" })).toBeNull();
    expect(
      screen.getByText("You can request changes. A stage approver must approve."),
    ).toBeVisible();
  });

  it("shows an explicit read-only reason for archived sessions", () => {
    renderBar({
      mode: {
        kind: "archived",
        reason: "This archived session is read-only.",
      },
    });
    expect(screen.getByText(/archived/i)).toBeTruthy();
  });

  it("shows an explicit read-only reason for failed runs", () => {
    renderBar({
      mode: {
        kind: "failed",
        reason: "The latest run failed. Review is paused until Wallie produces a new artifact.",
      },
    });
    expect(screen.getByText(/latest run failed/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve & advance" })).toBeNull();
  });

  it("shows an explicit read-only reason when viewing a historical artifact", () => {
    renderBar({
      mode: {
        kind: "historical_version",
        reason: "You’re viewing an older version. Return to Latest to approve or request changes.",
      },
    });
    expect(screen.getByText(/older version/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve & advance" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Request changes" })).toBeNull();
  });

  it("does not render a bottom review bar while running", () => {
    const { container } = renderBar({ mode: { kind: "running" } });
    expect(screen.queryByRole("button", { name: "Stop run" })).toBeNull();
    expect(container.innerHTML).not.toContain("sticky bottom-0");
  });

  it("uses safe-area-aware sticky padding", () => {
    const { container } = renderBar();
    expect(container.innerHTML).toContain("pb-[max(0.75rem,env(safe-area-inset-bottom))]");
    expect(container.innerHTML).toContain("env(safe-area-inset-left)");
    expect(container.innerHTML).toContain("env(safe-area-inset-right)");
    expect(screen.getByRole("region", { name: "Stage decision" })).toHaveAttribute(
      "id",
      "session-review-decision",
    );
  });

  it("keeps the actionable bottom section borderless", () => {
    const { container } = renderBar();
    expect(container.firstElementChild).not.toHaveClass("border-t");
  });

  it("leaves completed history unobstructed by a sticky notice", () => {
    const { container } = renderBar({ mode: { kind: "completed", reason: "Session complete" } });
    expect(container.innerHTML).not.toContain("sticky bottom-0");
    expect(screen.queryByText("Session complete")).toBeNull();
  });

  it("presents Request changes as a phone bottom sheet with a 16px note and one footer row", async () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const dialog = await screen.findByRole("dialog", { name: /Request changes/ });
    expect(dialog).toHaveClass("ui-dialog-sheet");
    const note = within(dialog).getByLabelText("Feedback for Wallie");
    expect(note.className).toContain("max-sm:text-base");
    expect(note.className).toContain("max-sm:[field-sizing:content]");
    const footer = within(dialog).getByRole("button", { name: "Queue rerun" }).parentElement;
    expect(footer).toHaveClass("ui-dialog-sheet-footer", "max-sm:flex-row");
    // The sheet's own close button replaces the footer Close on phones.
    expect(within(dialog).getByRole("button", { name: "Close" })).toHaveClass("max-sm:hidden");
    expect(within(dialog).getByRole("button", { name: "Close dialog" })).toBeVisible();
  });

  it("keeps the note when the sheet is dismissed and reopened", async () => {
    renderBar();
    const trigger = screen.getByRole("button", { name: "Request changes" });
    fireEvent.click(trigger);
    fireEvent.change(await screen.findByLabelText("Feedback for Wallie"), {
      target: { value: "Tighten the rollout plan." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(trigger);
    expect(await screen.findByLabelText("Feedback for Wallie")).toHaveValue(
      "Tighten the rollout plan.",
    );
  });

  it("restores focus to Request changes when the dialog closes", async () => {
    renderBar();
    const trigger = screen.getByRole("button", { name: "Request changes" });
    trigger.focus();
    fireEvent.click(trigger);
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });

  function reviewPage(
    options: {
      revision?: number;
      ids?: string[];
      cursor?: { createdAt: string; id: string } | null;
    } = {},
  ) {
    return {
      reviewRevision: options.revision ?? 7,
      submittedThreadRevisions: {},
      viewer: { memberId: "member-1", canReview: true, readOnlyReason: null },
      counts: { total: options.ids?.length ?? 0, open: options.ids?.length ?? 0, blocking: 0 },
      nextCursor: options.cursor ?? null,
      threads: (options.ids ?? []).map((id) => ({
        id,
        artifact_id: reviewArtifact.artifactId,
        revision: 1,
        kind: "discussion",
        status: "open",
        anchor: { quote: `Review ${id}` },
      })),
    };
  }

  it("submits selected inline threads without requiring a whole-stage note", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json(reviewPage({ ids: ["thread-1"] }))),
    );
    const onReject = vi.fn().mockResolvedValue("rejected");
    renderBar({ sessionId: "session-1", onReject });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Include thread: Review thread-1" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
    await waitFor(() =>
      expect(onReject).toHaveBeenCalledExactlyOnceWith("", reviewArtifact, {
        requestId: expect.any(String),
        expectedReviewRevision: 7,
        selectedThreadIds: ["thread-1"],
      }),
    );
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  it("previews selected current comments and invalidates preview when the note changes", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(reviewPage({ ids: ["thread-1"] })))
      .mockResolvedValueOnce(Response.json({ renderedFeedback: "Exact current comments" }));
    vi.stubGlobal("fetch", fetchMock);
    const { onReject } = renderBar({ sessionId: "session-1" });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Include thread: Review thread-1" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Preview feedback" }));
    expect(await screen.findByRole("region", { name: "Feedback preview" })).toHaveTextContent(
      "Exact current comments",
    );
    expect(onReject).not.toHaveBeenCalled();
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({
      artifactId: reviewArtifact.artifactId,
      version: 1,
      expectedReviewRevision: 7,
      selectedThreadIds: ["thread-1"],
      note: "",
    });
    fireEvent.change(screen.getByLabelText("Feedback for Wallie"), {
      target: { value: "Another note" },
    });
    expect(screen.queryByRole("region", { name: "Feedback preview" })).toBeNull();
  });

  it("keeps one semantic request key across unchanged network retries and duplicate clicks", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(reviewPage())),
    );
    const onReject = vi.fn().mockResolvedValue("rejected");
    renderBar({ sessionId: "session-1", onReject });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    await screen.findByText("No inline comments on this artifact yet.");
    const note = screen.getByLabelText("Feedback for Wallie");
    fireEvent.change(note, { target: { value: "Preserve this retry intent." } });
    const submit = screen.getByRole("button", { name: "Queue rerun" });
    await act(async () => {
      fireEvent.click(submit);
      fireEvent.click(submit);
    });
    expect(onReject).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(submit).toBeEnabled());
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(onReject).toHaveBeenCalledTimes(2);
    expect(onReject.mock.calls[1]).toEqual(onReject.mock.calls[0]);
    expect(note).toHaveValue("Preserve this retry intent.");
  });

  it("blocks a changed review during pagination and refreshes explicitly without losing the note", async () => {
    let requests = 0;
    const revised = reviewPage({ revision: 8, ids: ["thread-1", "thread-2", "thread-edited"] });
    revised.threads[2]!.revision = 2;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        requests++;
        return Response.json(
          requests === 1
            ? reviewPage({
                ids: ["thread-1", "thread-edited"],
                cursor: { createdAt: "2026-11-05T00:00:00Z", id: "thread-edited" },
              })
            : revised,
        );
      }),
    );
    const onReject = vi.fn().mockResolvedValue("rejected");
    renderBar({ sessionId: "session-1", onReject });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Include thread: Review thread-1" }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Include thread: Review thread-edited" }));
    fireEvent.change(screen.getByLabelText("Feedback for Wallie"), {
      target: { value: "Keep my note." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Load more threads" }));
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "Review changed",
    );
    expect(screen.getByRole("button", { name: "Queue rerun" })).toBeDisabled();
    expect(onReject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Review updated comments" }));
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Include thread: Review thread-1" }),
      ).toBeEnabled(),
    );
    expect(screen.getByRole("checkbox", { name: "Include thread: Review thread-1" })).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Include thread: Review thread-edited" }),
    ).not.toBeChecked();
    expect(
      screen.getByText("Threads that changed or closed are no longer selected."),
    ).toBeVisible();
    expect(screen.getByLabelText("Feedback for Wallie")).toHaveValue("Keep my note.");
    fireEvent.click(screen.getByRole("checkbox", { name: "Include thread: Review thread-2" }));
    fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
    await waitFor(() =>
      expect(onReject).toHaveBeenCalledWith(
        "Keep my note.",
        reviewArtifact,
        expect.objectContaining({
          expectedReviewRevision: 8,
          selectedThreadIds: ["thread-1", "thread-2"],
        }),
      ),
    );
  });

  it("refreshes on focus and retries an error without clearing the note or selections", async () => {
    let fail = false;
    const fetchComments = vi.fn(async () =>
      fail
        ? Response.json({ error: "Comments are unavailable." }, { status: 503 })
        : Response.json(reviewPage({ ids: ["thread-1"] })),
    );
    vi.stubGlobal("fetch", fetchComments);
    const { onReject } = renderBar({ sessionId: "session-1" });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const choice = await screen.findByRole("checkbox", { name: "Include thread: Review thread-1" });
    fireEvent.click(choice);
    const note = screen.getByRole("textbox", { name: "Feedback for Wallie" });
    fireEvent.change(note, { target: { value: "Keep the recovery test." } });
    expect(screen.queryByRole("button", { name: "Reload comments" })).toBeNull();

    fail = true;
    fireEvent.focus(window);
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "Couldn’t load inline comments.",
    );
    const rerun = screen.getByRole("button", { name: "Queue rerun" });
    expect(rerun).toBeDisabled();
    expect(choice).toBeChecked();
    expect(note).toHaveValue("Keep the recovery test.");

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Reload comments" }));
    await waitFor(() => expect(rerun).toBeEnabled());
    expect(choice).toBeChecked();
    fireEvent.click(rerun);
    await waitFor(() =>
      expect(onReject).toHaveBeenCalledExactlyOnceWith("Keep the recovery test.", reviewArtifact, {
        requestId: expect.any(String),
        expectedReviewRevision: 7,
        selectedThreadIds: ["thread-1"],
      }),
    );
  });

  it("never adopts newer comments for an exact review link", async () => {
    let revision = 7;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(reviewPage({ revision, ids: ["thread-1"] }))),
    );
    const { onReject } = renderBar({ sessionId: "session-1", exactReviewRevision: 7 });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const choice = await screen.findByRole("checkbox", { name: "Include thread: Review thread-1" });
    fireEvent.click(choice);
    const note = screen.getByRole("textbox", { name: "Feedback for Wallie" });
    fireEvent.change(note, { target: { value: "Review version one." } });
    revision = 8;
    fireEvent.focus(window);
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "This review link is out of date.",
    );
    expect(screen.queryByRole("button", { name: "Review updated comments" })).toBeNull();
    expect(screen.getByRole("button", { name: "Queue rerun" })).toBeDisabled();
    expect(choice).toBeChecked();
    expect(note).toHaveValue("Review version one.");
    expect(onReject).not.toHaveBeenCalled();
  });

  it("requires a confirmed review token even for a whole-stage note", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ threads: [], nextCursor: null })),
    );
    const onReject = vi.fn();
    renderBar({ sessionId: "session-1", onReject });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "Could not confirm this review",
    );
    fireEvent.change(screen.getByLabelText("Feedback for Wallie"), {
      target: { value: "Keep this draft." },
    });
    expect(screen.getByRole("button", { name: "Queue rerun" })).toBeDisabled();
    expect(onReject).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Feedback for Wallie")).toHaveValue("Keep this draft.");
  });

  it("keeps submitted markers and selections from earlier comment pages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) =>
        Response.json(
          new URL(input, "https://wallie.test").searchParams.has("cursorId")
            ? { ...reviewPage({ ids: ["second"] }), submittedThreadRevisions: { second: 1 } }
            : {
                ...reviewPage({
                  ids: ["first"],
                  cursor: { createdAt: "2026-11-05T00:00:00Z", id: "first" },
                }),
                submittedThreadRevisions: { first: 1 },
              },
        ),
      ),
    );
    renderBar({ sessionId: "session-1" });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Include thread: Review first" }));
    fireEvent.click(screen.getByRole("button", { name: "Load more threads" }));
    await screen.findByRole("checkbox", { name: "Include thread: Review second" });
    const first = screen.getByRole("checkbox", { name: "Include thread: Review first" });
    expect(first).toBeChecked();
    expect(within(first.closest("label")!).getByText("Submitted")).toBeVisible();
  });

  it("rejects oversized notes without truncating Unicode text", async () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const note = await screen.findByLabelText("Feedback for Wallie");
    const longNote = "😀".repeat(4001);
    fireEvent.change(note, { target: { value: longNote } });
    fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "Use 4,000 characters or fewer.",
    );
    expect(note).toHaveValue(longNote);
  });

  it("keeps the first twenty choices when a reviewer selects too many threads", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json(reviewPage({ ids: Array.from({ length: 21 }, (_, i) => `thread-${i}`) })),
        ),
    );
    const onReject = vi.fn().mockResolvedValue("rejected");
    renderBar({ sessionId: "session-1", onReject });
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const choices = await screen.findAllByRole("checkbox");
    for (const choice of choices) fireEvent.click(choice);
    expect(within(screen.getByRole("dialog")).getByRole("alert")).toHaveTextContent(
      "at most 20 threads",
    );
    expect(choices[20]).not.toBeChecked();
    expect(choices.filter((choice) => (choice as HTMLInputElement).checked)).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
    await waitFor(() => expect(onReject).toHaveBeenCalledTimes(1));
    expect(onReject.mock.calls[0][2].selectedThreadIds).toHaveLength(20);
  });
});

it("explains blocking approval while keeping request changes available", () => {
  approvalState.value = { reviewRevision: 9, blockingCount: 2 };
  const { onApprove } = renderBar({ sessionId: "session" });
  expect(screen.getByRole("button", { name: "Approve & advance" })).toBeDisabled();
  expect(screen.getByText(/Resolve 2 blocking requests before approving/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Request changes" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Approve & advance" }));
  expect(onApprove).not.toHaveBeenCalled();
});
it("approves using the revision displayed by the review summary", () => {
  approvalState.value = { reviewRevision: 7, blockingCount: 0 };
  const { onApprove } = renderBar({ sessionId: "session" });
  fireEvent.click(screen.getByRole("button", { name: "Approve & advance" }));
  expect(onApprove).toHaveBeenCalledWith(reviewArtifact, 7);
});

it("keeps approval disabled when review evidence is unavailable", () => {
  approvalState.value = null;
  approvalState.error = "Could not confirm blocking requests.";
  renderBar({ sessionId: "session" });
  expect(screen.getByRole("button", { name: "Approve & advance" })).toBeDisabled();
  expect(screen.getByText("Could not confirm blocking requests.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Reload comments" }));
  expect(approvalState.refresh).toHaveBeenCalled();
});

describe("SessionReviewBar keyboard shortcut", () => {
  afterEach(() => {
    approvalState.value = { reviewRevision: 7, blockingCount: 0 };
    approvalState.error = null;
    window.localStorage.clear();
    cleanup();
  });

  function renderWithShortcuts(overrides: Partial<Parameters<typeof SessionReviewBar>[0]> = {}) {
    const onApprove = vi.fn();
    const onReject = vi.fn().mockResolvedValue("accepted");
    const view = render(
      createElement(
        WorkspaceShortcutsProvider,
        null,
        createElement(
          OverlayProvider,
          null,
          createElement(SessionReviewBar, {
            approveLabel: "Approve & advance",
            mode: { canApprove: true, kind: "reviewable" },
            onApprove,
            onReject,
            reviewArtifact,
            phaseActionPending: null,
            ...overrides,
          }),
        ),
      ),
    );
    return { ...view, onApprove, onReject };
  }

  it("exposes the R binding and a decorative keycap on Request changes", () => {
    renderWithShortcuts();
    const requestChanges = screen.getByRole("button", { name: "Request changes" });
    expect(requestChanges).toHaveAttribute("aria-keyshortcuts", "r");
    expect(within(requestChanges).getByText("R")).toHaveAttribute("aria-hidden", "true");
  });

  it("exposes the A binding and a decorative keycap on Approve", () => {
    renderWithShortcuts();
    const approve = screen.getByRole("button", { name: "Approve & advance" });
    expect(approve).toHaveAttribute("aria-keyshortcuts", "a");
    expect(within(approve).getByText("A")).toHaveAttribute("aria-hidden", "true");
  });

  it("opens Request changes when R is pressed", async () => {
    renderWithShortcuts();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Request changes" })).toBeEnabled(),
    );
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "r" });
    expect(await screen.findByRole("dialog")).toBeVisible();
  });

  it("approves when A is pressed without a session id", async () => {
    const { onApprove } = renderWithShortcuts();
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "a" });
    expect(onApprove).toHaveBeenCalledExactlyOnceWith(reviewArtifact);
  });

  it("approves with the displayed review revision when a session id is present", async () => {
    const { onApprove } = renderWithShortcuts({ sessionId: "session" });
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "a" });
    expect(onApprove).toHaveBeenCalledExactlyOnceWith(reviewArtifact, 7);
  });

  it("normalizes uppercase A to the approve shortcut", async () => {
    const { onApprove } = renderWithShortcuts();
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "A" });
    expect(onApprove).toHaveBeenCalledTimes(1);
  });

  it("does not approve with a modifier held", async () => {
    const { onApprove } = renderWithShortcuts();
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "a", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "a", metaKey: true });
    fireEvent.keyDown(document.body, { key: "a", altKey: true });
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("omits the A binding and does not approve while approval is blocked", async () => {
    approvalState.value = { reviewRevision: 9, blockingCount: 2 };
    const { onApprove } = renderWithShortcuts({ sessionId: "session" });
    const approve = screen.getByRole("button", { name: "Approve & advance" });
    expect(approve).toBeDisabled();
    expect(approve).not.toHaveAttribute("aria-keyshortcuts");
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "a" });
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("does not approve when the stage is not reviewable", async () => {
    const { onApprove } = renderWithShortcuts({
      mode: { kind: "completed", reason: "Session complete" },
    });
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "a" });
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("does not approve while a phase action is pending", async () => {
    const { onApprove } = renderWithShortcuts({ phaseActionPending: "reject" });
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "a" });
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("does not approve when single-key shortcuts are disabled", async () => {
    window.localStorage.setItem("wallie:shortcuts-enabled:v1", "0");
    const { onApprove } = renderWithShortcuts();
    const approve = screen.getByRole("button", { name: "Approve & advance" });
    expect(approve).not.toHaveAttribute("aria-keyshortcuts");
    expect(within(approve).queryByText("A")).toBeNull();
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "a" });
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("does not approve when focus is inside an editable field", async () => {
    const { onApprove } = renderWithShortcuts();
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    const input = document.createElement("textarea");
    document.body.appendChild(input);
    try {
      fireEvent.keyDown(input, { key: "a" });
    } finally {
      input.remove();
    }
    expect(onApprove).not.toHaveBeenCalled();
  });

  it("does not open Request changes with R when review controls are closed", async () => {
    renderWithShortcuts({ mode: { kind: "completed", reason: "Session complete" } });
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());

    fireEvent.keyDown(document.body, { key: "r" });

    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Request changes docked beside the artifact", () => {
  function dockDrawers() {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        addEventListener: vi.fn(),
        matches: query === "(min-width: 48rem)",
        media: query,
        removeEventListener: vi.fn(),
      })),
    );
  }

  function bar(overrides: Partial<Parameters<typeof SessionReviewBar>[0]> = {}) {
    return createElement(
      WorkspaceShortcutsProvider,
      null,
      createElement(
        OverlayProvider,
        null,
        createElement(SessionReviewBar, {
          approveLabel: "Approve & advance",
          mode: { canApprove: true, kind: "reviewable" },
          onApprove: vi.fn(),
          onReject: vi.fn().mockResolvedValue("accepted"),
          reviewArtifact,
          phaseActionPending: null,
          ...overrides,
        }),
      ),
    );
  }

  function threads(revision: number, ids: string[]) {
    return {
      reviewRevision: revision,
      submittedThreadRevisions: {},
      viewer: { memberId: "member-1", canReview: true, readOnlyReason: null },
      counts: { total: ids.length, open: ids.length, blocking: 0 },
      nextCursor: null,
      threads: ids.map((id) => ({
        id,
        artifact_id: reviewArtifact.artifactId,
        revision: 1,
        kind: "discussion",
        status: "open",
        anchor: { quote: `Review ${id}` },
      })),
    };
  }

  afterEach(() => {
    approvalState.value = { reviewRevision: 7, blockingCount: 0 };
    approvalState.error = null;
    cleanup();
    vi.unstubAllGlobals();
  });

  it("opens as a drawer on the note and gives the artifact the decision column", async () => {
    dockDrawers();
    render(bar());
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const drawer = await screen.findByRole("dialog", { name: /Request changes/ });

    expect(drawer).toHaveAttribute("data-wallie-docked-drawer");
    expect(drawer).not.toHaveClass("ui-dialog-sheet");
    expect(document.querySelector(".ui-overlay-backdrop")).toBeNull();
    await waitFor(() => expect(within(drawer).getByLabelText("Feedback for Wallie")).toHaveFocus());
    expect(document.querySelector("[data-drawer-open]")).toHaveAccessibleName("Stage decision");

    const css = readFileSync(
      join(process.cwd(), "src/features/sessions/detail/session-review-layout.module.css"),
      "utf8",
    );
    expect(css).toMatch(
      /@media \(width >= 48rem\) \{\s*\.decision\[data-drawer-open\] \{\s*display: none;/,
    );
    expect(css).not.toMatch(/\.workbench:has\(> \.decision\)/);
  });

  it("returns to the note when R is pressed again", async () => {
    dockDrawers();
    render(bar());
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "r" });
    const note = await screen.findByLabelText("Feedback for Wallie");
    await waitFor(() => expect(note).toHaveFocus());
    fireEvent.change(note, { target: { value: "Keep the rollout staged." } });

    note.blur();
    expect(note).not.toHaveFocus();
    fireEvent.keyDown(document.body, { key: "r" });
    await waitFor(() => expect(note).toHaveFocus());
    expect(note).toHaveValue("Keep the rollout staged.");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("does not approve from the A shortcut while feedback is being written", async () => {
    dockDrawers();
    const onApprove = vi.fn();
    render(bar({ onApprove }));
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.keyDown(document.body, { key: "r" });
    const note = await screen.findByLabelText("Feedback for Wallie");
    await waitFor(() => expect(note).toHaveFocus());

    // Focus is back on the page, where shortcuts are live beside the drawer.
    note.blur();
    fireEvent.keyDown(document.body, { key: "a" });
    expect(onApprove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.keyDown(document.body, { key: "a" });
    expect(onApprove).toHaveBeenCalledOnce();
  });

  it("folds in comments added while the drawer is open without losing the selection", async () => {
    dockDrawers();
    let revision = 7;
    const fetcher = vi.fn(async () =>
      Response.json(
        revision === 7 ? threads(7, ["thread-1"]) : threads(8, ["thread-1", "thread-2"]),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    const onReject = vi.fn().mockResolvedValue("accepted");
    const view = render(bar({ sessionId: "session-1", onReject }));
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Include thread: Review thread-1" }),
    );

    // The reviewer comments on another passage beside the drawer.
    revision = 8;
    approvalState.value = { reviewRevision: 8, blockingCount: 0 };
    view.rerender(bar({ sessionId: "session-1", onReject }));

    const added = await screen.findByRole("checkbox", { name: "Include thread: Review thread-2" });
    await waitFor(() => expect(added).toBeEnabled());
    expect(screen.getByRole("checkbox", { name: "Include thread: Review thread-1" })).toBeChecked();
    expect(within(screen.getByRole("dialog")).queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Review updated comments" })).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);

    fireEvent.click(added);
    fireEvent.click(screen.getByRole("button", { name: "Queue rerun" }));
    await waitFor(() =>
      expect(onReject).toHaveBeenCalledWith(
        "",
        reviewArtifact,
        expect.objectContaining({
          expectedReviewRevision: 8,
          selectedThreadIds: ["thread-1", "thread-2"],
        }),
      ),
    );
  });

  it("asks before sending when an update cannot be confirmed", async () => {
    dockDrawers();
    const fetcher = vi.fn(async () => Response.json(threads(7, ["thread-1"])));
    vi.stubGlobal("fetch", fetcher);
    const view = render(bar({ sessionId: "session-1" }));
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    await screen.findByRole("checkbox", { name: "Include thread: Review thread-1" });

    // The summary reports a newer review than the thread list will return.
    approvalState.value = { reviewRevision: 8, blockingCount: 0 };
    view.rerender(bar({ sessionId: "session-1" }));

    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "Review changed",
    );
    expect(screen.getByRole("button", { name: "Queue rerun" })).toBeDisabled();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("keeps the explicit check for an exact review link", async () => {
    dockDrawers();
    const fetcher = vi.fn(async () => Response.json(threads(7, ["thread-1"])));
    vi.stubGlobal("fetch", fetcher);
    const view = render(bar({ sessionId: "session-1", exactReviewRevision: 7 }));
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    await screen.findByRole("checkbox", { name: "Include thread: Review thread-1" });

    approvalState.value = { reviewRevision: 8, blockingCount: 0 };
    view.rerender(bar({ sessionId: "session-1", exactReviewRevision: 7 }));

    expect(await within(screen.getByRole("dialog")).findByRole("alert")).toHaveTextContent(
      "This review link is out of date",
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("holds the draft while the reviewer looks at another version, then lets them send it", async () => {
    dockDrawers();
    const view = render(bar());
    fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
    const note = await screen.findByLabelText("Feedback for Wallie");
    fireEvent.change(note, { target: { value: "Restore the rollback step." } });

    view.rerender(
      bar({
        mode: { kind: "historical_version", reason: "Viewing an earlier version." },
        reviewArtifact: null,
        stageName: "Build",
      }),
    );
    const drawer = screen.getByRole("dialog");
    expect(within(drawer).getByRole("status")).toHaveTextContent(
      "You’re viewing an earlier version. Go back to this stage v1 to send this feedback. Your draft is still here.",
    );
    expect(within(drawer).queryByRole("alert")).toBeNull();
    expect(within(drawer).getByRole("button", { name: "Queue rerun" })).toBeDisabled();

    view.rerender(bar());
    expect(within(drawer).queryByRole("status")).toBeNull();
    expect(note).toHaveValue("Restore the rollback step.");
    expect(within(drawer).getByRole("button", { name: "Queue rerun" })).toBeEnabled();
  });

  it("docks the blocking request beside the artifact too", async () => {
    dockDrawers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "Unavailable." }, { status: 404 })),
    );
    const target = {
      artifactId: "artifact-previous",
      artifactVersion: 1,
      threadId: "first",
      stageSlug: "plan",
    };
    approvalState.value = { reviewRevision: 7, blockingCount: 1, blockingTarget: target };
    render(bar({ sessionId: "session-1", stageNames: { plan: "Planning" } }));
    fireEvent.click(
      screen.getByRole("button", { name: "Open blocking request (Planning · Version 1)" }),
    );
    const drawer = await screen.findByRole("dialog", { name: "Blocking request" });
    expect(drawer).toHaveAttribute("data-wallie-docked-drawer");
    expect(drawer).toHaveAccessibleDescription("Planning · Version 1");
  });

  async function openBlockingRequest() {
    dockDrawers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "Unavailable." }, { status: 404 })),
    );
    const target = {
      artifactId: "artifact-previous",
      artifactVersion: 1,
      threadId: "first",
      stageSlug: "plan",
    };
    approvalState.value = { reviewRevision: 7, blockingCount: 1, blockingTarget: target };
    const props = { sessionId: "session-1", stageNames: { plan: "Planning" } };
    const view = render(bar(props));
    await waitFor(() => expect(document.querySelector("[data-shortcuts-runtime]")).not.toBeNull());
    fireEvent.click(
      screen.getByRole("button", { name: "Open blocking request (Planning · Version 1)" }),
    );
    const drawer = await screen.findByRole("dialog", { name: "Blocking request" });
    return { drawer, props, view };
  }

  it("does not dock Request changes over an open blocking request", async () => {
    // Loaded up front so a second drawer, if one opened, would render within the wait below.
    await import("@/features/sessions/detail/session-feedback-sheet");
    const { drawer } = await openBlockingRequest();

    fireEvent.keyDown(document.body, { key: "r" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByLabelText("Feedback for Wallie")).toBeNull();
    expect(screen.getAllByRole("dialog")).toEqual([drawer]);
  });

  it("keeps the blocking request mounted while the reviewer browses another stage", async () => {
    const { drawer, props, view } = await openBlockingRequest();

    view.rerender(bar({ ...props, mode: { kind: "other_stage" }, reviewArtifact: null }));
    expect(screen.getByRole("dialog", { name: "Blocking request" })).toBe(drawer);
    view.rerender(bar(props));
    expect(screen.getByRole("dialog", { name: "Blocking request" })).toBe(drawer);
  });
});

describe("phone-pinned decision layout", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty(DECISION_BLOCK_SIZE_PROPERTY);
  });

  it("publishes the bar height while mounted so the page can reserve it", () => {
    let report: ResizeObserverCallback = () => undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          report = callback;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const { unmount } = renderBar();
    act(() =>
      report(
        [
          {
            borderBoxSize: [{ blockSize: 92.4, inlineSize: 390 }],
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      ),
    );
    const root = document.documentElement.style;
    expect(root.getPropertyValue(DECISION_BLOCK_SIZE_PROPERTY)).toBe("93px");
    unmount();
    expect(disconnect).toHaveBeenCalled();
    expect(root.getPropertyValue(DECISION_BLOCK_SIZE_PROPERTY)).toBe("");
  });

  it("pins below sm, stays under the shell header, and reserves its space", () => {
    const css = readFileSync(
      join(process.cwd(), "src/features/sessions/detail/session-review-layout.module.css"),
      "utf8",
    );
    const phone = css.slice(css.indexOf("@media (width < 40rem) and (height >= 28rem)"));
    expect(phone).toMatch(/> \.rail\s*> \.decision \{\s*position: fixed;/);
    expect(phone).toContain(`padding-block-end: var(${DECISION_BLOCK_SIZE_PROPERTY}, 7.5rem);`);
    expect(css).not.toMatch(/z-index: 20/);
    expect(css).toMatch(
      /inset-block-end: var\(--wallie-visual-viewport-bottom-offset\);\s*\/\*[^*]*\*\/\s*z-index: 10;/,
    );
  });
});

describe("desktop decision rail sizing", () => {
  afterEach(() => {
    approvalState.value = { reviewRevision: 7, blockingCount: 0 };
    approvalState.error = null;
    cleanup();
  });

  it("keeps Approve at its intrinsic padded width instead of collapsing flex-basis", () => {
    renderBar();
    const approve = screen.getByRole("button", { name: "Approve & advance" });
    expect(approve).not.toHaveClass("flex-1");
    expect(approve).toHaveClass("ui-button-primary");
    expect(approve).toHaveClass("min-w-0");
  });

  it("widens the desktop decision column so both buttons share one padded row", () => {
    const css = readFileSync(
      join(process.cwd(), "src/features/sessions/detail/session-review-layout.module.css"),
      "utf8",
    );
    const desktop = css.slice(css.indexOf("@media (width >= 64rem)"));
    expect(desktop).toMatch(/grid-template-columns: minmax\(0, 1fr\) minmax\(20rem, 32%\);/);
    expect(desktop).not.toMatch(/minmax\(15\.25rem, 27%\)/);
  });

  it("keeps delivery below the artifact and beside the spanning desktop rail", () => {
    const css = readFileSync(
      join(process.cwd(), "src/features/sessions/detail/session-review-layout.module.css"),
      "utf8",
    );
    const desktop = css.slice(
      css.indexOf("@media (width >= 64rem)"),
      css.indexOf("@media (width >= 48rem)"),
    );
    expect(desktop).toMatch(/\.workbench[^{}]+\{[^}]*grid-template-rows: auto 1fr;/);
    expect(desktop).toMatch(/> \.rail \{\s*grid-column: 2;\s*grid-row: 1 \/ span 2;/);
    expect(desktop).toMatch(/\.delivery \{\s*grid-column: 1;\s*\}/);
  });
});

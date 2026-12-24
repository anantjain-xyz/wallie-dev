// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { SessionPrMergeRequest } from "./pr-merge-status";
import { SessionCompletionSummary } from "./session-completion-summary";

const session = {
  phaseStatus: "approved" as const,
  pullRequests: [
    { id: "pr-1", pullRequestNumber: 42, pullRequestUrl: "https://github.com/o/r/pull/42" },
  ],
};
const request: SessionPrMergeRequest = {
  status: "pending",
  prNumber: 42,
  lastErrorCode: null,
  mergeCommitSha: null,
  attemptCount: 0,
  nextAttemptAt: "2026-12-01T00:00:00Z",
  deadlineAt: "2026-12-02T00:00:00Z",
  createdAt: "2026-12-01T00:00:00Z",
  settledAt: null,
};

afterEach(cleanup);

describe("SessionCompletionSummary", () => {
  it("says approval does not merge when no merge was queued", () => {
    render(<SessionCompletionSummary mergeRequest={null} session={session} />);
    expect(screen.getByText(/Approval doesn’t merge or deploy/)).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Pull request merge" })).toBeNull();
  });

  it("promises nothing about merging while the merge status is unknown", () => {
    render(<SessionCompletionSummary session={session} />);
    expect(screen.getByText("The final stage is approved.")).toBeInTheDocument();
    expect(screen.queryByText(/doesn’t merge/)).toBeNull();
  });

  it("shows a queued merge", () => {
    render(<SessionCompletionSummary mergeRequest={request} session={session} />);
    expect(screen.getByRole("status", { name: "Pull request merge" })).toHaveTextContent(
      "Merging PR #42…",
    );
    expect(screen.queryByText(/Approval doesn’t merge/)).toBeNull();
  });

  it("shows the merge commit", () => {
    render(
      <SessionCompletionSummary
        mergeRequest={{ ...request, status: "merged", mergeCommitSha: "a".repeat(40) }}
        session={session}
      />,
    );
    expect(screen.getByRole("status", { name: "Pull request merge" })).toHaveTextContent(
      "PR #42 was squash-merged.Merge commit aaaaaaa",
    );
  });

  it.each([
    ["blocked", "required_checks_pending", "Required checks haven’t passed yet."],
    ["failed", "workflow_permission", "changes GitHub workflow files"],
    ["failed", "merge_deadline_exceeded", "Wallie stopped retrying 24 hours after approval."],
    ["failed", "merge_outcome_unknown", "GitHub didn’t confirm the merge before the deadline."],
    ["superseded", "pr_head_changed", "the reviewed commit wasn’t merged"],
  ] as const)("explains a %s merge (%s)", (status, lastErrorCode, text) => {
    render(
      <SessionCompletionSummary
        mergeRequest={{ ...request, status, lastErrorCode }}
        session={session}
      />,
    );
    expect(screen.getByRole("status", { name: "Pull request merge" })).toHaveTextContent(text);
  });

  it("renders nothing before approval", () => {
    const { container } = render(
      <SessionCompletionSummary
        mergeRequest={request}
        session={{ ...session, phaseStatus: "awaiting_review" }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

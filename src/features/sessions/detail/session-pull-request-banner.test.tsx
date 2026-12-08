// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  reviewEvidenceDeliverySchema,
  type ReviewEvidenceDelivery,
} from "./review-evidence-contracts";
import { SessionPullRequestBanner } from "./session-pull-request-banner";

const policyId = "33333333-3333-4333-8333-333333333333";
const observationId = "44444444-4444-4444-8444-444444444444";
const runId = "55555555-5555-4555-8555-555555555555";
const assetId = "66666666-6666-4666-8666-666666666666";
const sha = "a".repeat(40);
const baseSha = "b".repeat(40);

function delivery(overrides: Record<string, unknown> = {}): ReviewEvidenceDelivery {
  return reviewEvidenceDeliverySchema.parse({
    requirements: {
      version: 1,
      deliveryMode: "code",
      requiredChecks: ["CI"],
      minimumApprovals: 1,
      requireCodeOwnerReview: false,
      requireResolvedThreads: true,
      requiredEvidence: ["tests"],
      freshnessSeconds: 3600,
      requireArtifactApprovalForDelivery: true,
    },
    policyRevisionId: policyId,
    finalStage: true,
    approvalGated: true,
    observationStale: false,
    evaluation: {
      state: "ready",
      blockers: [],
      dimensions: {
        githubAccess: "passed",
        identity: "passed",
        checks: "passed",
        reviews: "passed",
        threads: "passed",
        evidence: "passed",
        mergeability: "passed",
      },
      summary: {
        githubAccess: "available",
        checks: "passed",
        reviews: "passed",
        evidence: "passed",
        threads: "passed",
      },
    },
    pr: {
      repositoryFullName: "acme/app",
      repositoryUrl: "https://github.com/acme/app",
      number: 142,
      url: "https://github.com/acme/app/pull/142",
      state: "open",
      draft: false,
      headSha: sha,
      baseSha,
      observedAt: "2026-11-06T00:00:00Z",
    },
    checks: [{ context: "CI", appId: null, sources: ["policy"], status: "passed" }],
    review: {
      decision: "APPROVED",
      currentHeadApprovals: 1,
      minimumApprovals: 1,
      codeOwnersRequired: false,
      requireResolvedThreads: true,
      unresolvedThreads: 0,
      mergeStateStatus: "CLEAN",
      protection: "verified",
    },
    evidence: {
      runId,
      commitSha: sha,
      validationTreeSha: baseSha,
      createdAt: "2026-11-06T00:00:00Z",
      required: [{ key: "tests", status: "passed" }],
      records: [],
      assets: [
        {
          id: assetId,
          key: "tests/report",
          kind: "report",
          required: true,
          sizeBytes: 128,
          downloadUrl: `/api/sessions/${observationId}/validation-evidence/assets/${assetId}`,
        },
      ],
    },
    artifactBlockingCount: 0,
    refresh: {
      status: "current",
      lastErrorCode: null,
      updatedAt: "2026-11-06T00:01:00Z",
      canRefresh: true,
    },
    sourceObservationId: observationId,
    ...overrides,
  });
}

function session(
  overrides: Partial<Parameters<typeof SessionPullRequestBanner>[0]["session"]> = {},
): Parameters<typeof SessionPullRequestBanner>[0]["session"] {
  return {
    id: "session-1",
    currentArtifactId: "77777777-7777-4777-8777-777777777777",
    archivedAt: null,
    phaseStatus: "awaiting_review",
    pullRequests: [
      {
        id: "pr-1",
        pullRequestNumber: 142,
        pullRequestUrl: "https://github.com/acme/app/pull/142",
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SessionPullRequestBanner", () => {
  it("renders nothing without a linked pull request URL", () => {
    const { container } = render(
      <SessionPullRequestBanner
        session={session({
          pullRequests: [{ id: "pr-1", pullRequestNumber: null, pullRequestUrl: null }],
        })}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing once the pipeline is approved", () => {
    const { container } = render(
      <SessionPullRequestBanner session={session({ phaseStatus: "approved" })} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("features a linked pull request as an external, accessible link", () => {
    render(<SessionPullRequestBanner repositoryFullName="acme/app" session={session()} />);
    const link = screen.getByRole("link", { name: /Open PR #142/ });
    expect(link).toHaveAttribute("href", "https://github.com/acme/app/pull/142");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer");
    expect(screen.getByText("acme/app #142")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Pull request ready" })).toBeTruthy();
  });

  it("renders each linked pull request without losing numbering", () => {
    render(
      <SessionPullRequestBanner
        session={session({
          pullRequests: [
            {
              id: "pr-1",
              pullRequestNumber: 12,
              pullRequestUrl: "https://github.com/acme/app/pull/12",
            },
            {
              id: "pr-2",
              pullRequestNumber: null,
              pullRequestUrl: "https://github.com/acme/app/pull/13",
            },
          ],
        })}
      />,
    );
    expect(screen.getByRole("link", { name: /Open PR #12/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open pull request 2/ })).toBeTruthy();
  });

  it("falls back to a generic label when the pull request has no number", () => {
    render(
      <SessionPullRequestBanner
        session={session({
          pullRequests: [
            {
              id: "pr-1",
              pullRequestNumber: null,
              pullRequestUrl: "https://github.com/acme/app/pull/9",
            },
          ],
        })}
      />,
    );
    expect(screen.getByRole("link", { name: /Open pull request/ })).toHaveAttribute(
      "href",
      "https://github.com/acme/app/pull/9",
    );
    expect(screen.getByText("pull request 1")).toBeTruthy();
  });

  it("shows the server-owned readiness pill and ready heading", () => {
    render(<SessionPullRequestBanner delivery={delivery()} session={session()} />);
    expect(screen.getByRole("heading", { name: "Pull request ready" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Ready");
  });

  it("labels a draft pull request without claiming it is ready", () => {
    render(
      <SessionPullRequestBanner
        delivery={delivery({
          evaluation: { ...delivery().evaluation, state: "blocked" },
          pr: { ...delivery().pr!, draft: true },
        })}
        session={session()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Draft pull request" })).toBeTruthy();
    expect(screen.getByText("This pull request is a draft on GitHub.")).toBeTruthy();
  });

  it.each([
    ["blocked", "Blocked", "Pull request"],
    ["checking", "Checking", "Pull request"],
    ["merged", "Merged on GitHub", "Pull request"],
    ["closed", "Closed on GitHub", "Pull request"],
    ["unknown", "Unknown", "Pull request"],
  ] as const)("reflects %s readiness honestly", (state, pill, heading) => {
    render(
      <SessionPullRequestBanner
        delivery={delivery({ evaluation: { ...delivery().evaluation, state } })}
        session={session()}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(pill);
    expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
  });

  it("ignores readiness when delivery mode is analysis", () => {
    render(
      <SessionPullRequestBanner
        delivery={delivery({
          requirements: { ...delivery().requirements, deliveryMode: "analysis" },
          evaluation: { ...delivery().evaluation, state: "blocked" },
        })}
        showEvidenceAnchor
        session={session()}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("heading", { name: "Pull request ready" })).toBeTruthy();
  });

  it("explains that a run will update the linked pull request", () => {
    const { rerender } = render(
      <SessionPullRequestBanner session={session({ phaseStatus: "in_progress" })} />,
    );
    expect(screen.getByRole("heading", { name: "Pull request linked" })).toBeTruthy();
    expect(screen.getByText("Updates push here when this run finishes.")).toBeTruthy();
    rerender(
      <SessionPullRequestBanner
        publishingPullRequest
        session={session({ phaseStatus: "in_progress" })}
      />,
    );
    expect(screen.getByText("Publishing updates…")).toBeTruthy();
  });

  it("treats a rejected rerun as in flight", () => {
    render(<SessionPullRequestBanner session={session({ phaseStatus: "rejected" })} />);
    expect(screen.getByRole("heading", { name: "Pull request linked" })).toBeTruthy();
  });

  it("keeps featuring a linked pull request when archived before approval", () => {
    render(<SessionPullRequestBanner session={session({ archivedAt: "2026-06-07T12:00:00Z" })} />);
    expect(screen.getByRole("heading", { name: "Pull request linked" })).toBeTruthy();
    expect(screen.getByText("This session was archived before completion.")).toBeTruthy();
    expect(screen.queryByText("Session complete")).toBeNull();
  });

  it("links to delivery readiness only when the evidence section is mounted", () => {
    const { rerender } = render(
      <SessionPullRequestBanner delivery={delivery()} session={session()} />,
    );
    expect(screen.queryByRole("link", { name: "Delivery readiness" })).toBeNull();
    rerender(
      <SessionPullRequestBanner delivery={delivery()} session={session()} showEvidenceAnchor />,
    );
    expect(screen.getByRole("link", { name: "Delivery readiness" })).toHaveAttribute(
      "href",
      "#review-evidence",
    );
  });

  describe("review-ready hold", () => {
    const hold = {
      status: "held",
      startedAt: "2026-11-06T00:00:00Z",
      deadlineAt: "2026-11-06T00:30:00Z",
      observedAt: null,
      releasedAt: null,
      outcome: null,
      blockers: [{ code: "github_check_pending", requirement: "e2e", class: "wait" }],
    };

    it("reads as waiting on checks with the deadline while held", () => {
      render(
        <SessionPullRequestBanner
          delivery={delivery({
            reviewHold: hold,
            evaluation: { ...delivery().evaluation, state: "blocked", summary: null },
          })}
          publishingPullRequest
          session={session({ phaseStatus: "in_progress" })}
        />,
      );
      expect(screen.getByRole("heading", { name: "Waiting on CI checks" })).toBeTruthy();
      expect(
        screen.getByText(/Review opens when the pull request’s checks finish, or by/),
      ).toBeTruthy();
      expect(screen.queryByText("Publishing updates…")).toBeNull();
      // Ready semantics (human approvals) would read Blocked; the hold hides it.
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.getByRole("link", { name: /Open PR #142/ })).toBeTruthy();
    });

    it("shows the canonical PR link before the session's PR list has it", () => {
      render(
        <SessionPullRequestBanner
          delivery={delivery({ reviewHold: hold })}
          session={session({ phaseStatus: "in_progress", pullRequests: [] })}
        />,
      );
      expect(screen.getByRole("link", { name: /Open PR #142/ })).toHaveAttribute(
        "href",
        "https://github.com/acme/app/pull/142",
      );
    });

    it("stops reading as held once released or archived", () => {
      const released = {
        ...hold,
        status: "released",
        releasedAt: "2026-11-06T00:30:00Z",
        outcome: "timed_out",
      };
      const { rerender } = render(
        <SessionPullRequestBanner
          delivery={delivery({ reviewHold: released })}
          session={session()}
        />,
      );
      expect(screen.queryByRole("heading", { name: "Waiting on CI checks" })).toBeNull();
      rerender(
        <SessionPullRequestBanner
          delivery={delivery({ reviewHold: hold })}
          session={session({ phaseStatus: "in_progress", archivedAt: "2026-11-06T00:05:00Z" })}
        />,
      );
      expect(screen.queryByRole("heading", { name: "Waiting on CI checks" })).toBeNull();
    });

    it("offers to open the held review now only to someone who can approve", async () => {
      const fetch = vi.fn().mockResolvedValue(Response.json({ outcome: "released" }));
      vi.stubGlobal("fetch", fetch);
      const onReviewOpened = vi.fn();
      const { rerender } = render(
        <SessionPullRequestBanner
          delivery={delivery({ reviewHold: hold })}
          session={session({ phaseStatus: "in_progress" })}
        />,
      );
      expect(screen.queryByRole("button", { name: "Open for review now" })).toBeNull();
      rerender(
        <SessionPullRequestBanner
          canOpenReview
          delivery={delivery({ reviewHold: hold })}
          onReviewOpened={onReviewOpened}
          session={session({ phaseStatus: "in_progress" })}
        />,
      );
      const openReview = screen.getByRole("button", { name: "Open for review now" });
      expect(openReview).toHaveClass("ui-button min-h-11 sm:min-h-9", { exact: true });
      await userEvent.setup().click(openReview);
      await waitFor(() => expect(onReviewOpened).toHaveBeenCalledOnce());
      expect(fetch).toHaveBeenCalledExactlyOnceWith(
        "/api/sessions/session-1/review-hold",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ artifactId: "77777777-7777-4777-8777-777777777777" }),
        }),
      );
    });

    it("explains a refused early review", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(Response.json({ error: "no" }, { status: 403 })),
      );
      render(
        <SessionPullRequestBanner
          canOpenReview
          delivery={delivery({ reviewHold: hold })}
          session={session({ phaseStatus: "in_progress" })}
        />,
      );
      await userEvent.setup().click(screen.getByRole("button", { name: "Open for review now" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Only someone who can approve this stage can open it for review.",
      );
    });

    it("reads as fixing failing CI while an automatic repair runs", () => {
      render(
        <SessionPullRequestBanner
          canOpenReview
          delivery={delivery({
            reviewHold: {
              ...hold,
              status: "released",
              releasedAt: "2026-11-06T00:10:00Z",
              outcome: "repair_started",
            },
          })}
          session={session({ phaseStatus: "in_progress" })}
        />,
      );
      expect(screen.getByRole("heading", { name: "Fixing failing CI" })).toBeTruthy();
      expect(screen.getByText(/Wallie is rerunning this stage to fix it/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Open for review now" })).toBeNull();
    });

    it.each([
      [
        [{ code: "github_automated_review_thread_unaddressed", class: "repairable" as const }],
        "Addressing reviewer comments",
      ],
      [
        [
          { code: "github_check_failed", class: "repairable" as const },
          { code: "github_automated_review_thread_unaddressed", class: "repairable" as const },
        ],
        "Fixing failing CI and reviewer comments",
      ],
    ])("names reviewer comments when the repair addresses them", (blockers, heading) => {
      render(
        <SessionPullRequestBanner
          canOpenReview
          delivery={delivery({
            reviewHold: {
              ...hold,
              status: "released",
              releasedAt: "2026-11-06T00:10:00Z",
              outcome: "repair_started",
              blockers,
            },
          })}
          session={session({ phaseStatus: "in_progress" })}
        />,
      );
      expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
      expect(screen.getByText(/automated reviewers left comments/i)).toBeTruthy();
    });

    it("accepts older responses without a hold", () => {
      expect(delivery().reviewHold).toBeNull();
    });
  });
});

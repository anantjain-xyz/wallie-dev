// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { reviewEvidenceDeliverySchema } from "./review-evidence-contracts";
import { SessionReviewEvidence } from "./session-review-evidence";

vi.mock("@/features/sessions/review/review-panel", () => ({
  ArtifactReviewPanel: ({
    artifactId,
    artifactVersion,
    initialThreadId,
    onClose,
  }: {
    artifactId: string;
    artifactVersion: number;
    initialThreadId: string;
    onClose: () => void;
  }) => (
    <div
      data-testid="blocking-comments-panel"
      data-artifact-id={artifactId}
      data-artifact-version={artifactVersion}
      data-thread-id={initialThreadId}
    >
      <button type="button" onClick={onClose}>
        Close comments
      </button>
    </div>
  ),
}));

const sessionId = "11111111-1111-4111-8111-111111111111";
const policyId = "33333333-3333-4333-8333-333333333333";
const observationId = "44444444-4444-4444-8444-444444444444";
const runId = "55555555-5555-4555-8555-555555555555";
const assetId = "66666666-6666-4666-8666-666666666666";
const sha = "a".repeat(40);
const baseSha = "b".repeat(40);

function delivery(overrides: Record<string, unknown> = {}) {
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
      number: 42,
      url: "https://github.com/acme/app/pull/42",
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
      records: [
        {
          key: "tests",
          command: "pnpm test",
          provenance: "harness",
          status: "passed",
          exitCode: 0,
          startedAt: "2026-11-06T00:00:00Z",
          completedAt: "2026-11-06T00:01:00Z",
          commitSha: sha,
          treeSha: baseSha,
          finalCommitSha: sha,
          finalTreeSha: baseSha,
          reportKeys: ["tests/report"],
          missingRequiredReports: [],
        },
      ],
      assets: [
        {
          id: assetId,
          key: "tests/report",
          kind: "report",
          required: true,
          sizeBytes: 128,
          downloadUrl: `/api/sessions/${sessionId}/validation-evidence/assets/${assetId}`,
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

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderPanel(overrides: { historical?: boolean } = {}) {
  return render(
    <SessionReviewEvidence
      historical={overrides.historical ?? false}
      initialNow="2026-11-06T00:02:00Z"
      sessionId={sessionId}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("SessionReviewEvidence", () => {
  it("shows server-owned readiness, identity, checks, reviews, and recorded evidence", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ delivery: delivery() })));
    renderPanel();
    expect(await screen.findByRole("heading", { name: "Delivery readiness" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /acme\/app#42/ })).toHaveAttribute(
      "href",
      "https://github.com/acme/app/pull/42",
    );
    expect(screen.getByText(/Current-head approvals:/)).toHaveTextContent("1 of 1 required");
    expect(screen.getAllByText("tests", { selector: "code" }).length).toBeGreaterThan(0);
    expect(screen.getByText("Harness receipts")).toBeTruthy();
    expect(screen.getByRole("link", { name: /tests\/report/ })).toHaveAttribute(
      "href",
      `/api/sessions/${sessionId}/validation-evidence/assets/${assetId}`,
    );
    expect(screen.getByRole("link", { name: /Open GitHub checks/ })).toHaveAttribute(
      "href",
      "https://github.com/acme/app/pull/42/checks",
    );
    expect(screen.getByRole("button", { name: "Refresh verification" })).toBeEnabled();
  });

  it("copies the full head and base SHAs from their abbreviated values", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ delivery: delivery() })));
    renderPanel();
    await user.click(await screen.findByRole("button", { name: "Copy head SHA: aaaaaaa" }));
    await user.click(screen.getByRole("button", { name: "Copy base SHA: bbbbbbb" }));
    expect(writeText.mock.calls).toEqual([[sha], [baseSha]]);
    writeText.mockRestore();
  });

  it("lists each blocker with a source and labels a historical review", async () => {
    const blocked = delivery({
      evaluation: {
        state: "blocked",
        blockers: [
          { code: "github_required_check_failed", requirement: "CI" },
          { code: "artifact_blocking_feedback_open" },
          { code: "evidence_missing", requirement: "tests" },
        ],
        dimensions: {
          githubAccess: "passed",
          identity: "passed",
          checks: "blocked",
          reviews: "blocked",
          threads: "blocked",
          evidence: "blocked",
          mergeability: "passed",
        },
        summary: null,
      },
      artifactBlockingCount: 1,
      artifactBlockingTarget: {
        threadId: "77777777-7777-4777-8777-777777777777",
        artifactId: "88888888-8888-4888-8888-888888888888",
        artifactVersion: 2,
        stageSlug: "plan",
      },
      evidence: {
        ...(delivery().evidence ?? {}),
        required: [{ key: "tests", status: "missing" }],
        records: [],
        assets: [],
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ delivery: blocked })));
    renderPanel({ historical: true });

    expect(await screen.findByText(/Required check “CI” failed/)).toBeTruthy();
    expect(
      screen
        .getAllByRole("link", { name: /Open GitHub checks/ })
        .every(
          (link) => link.getAttribute("href") === "https://github.com/acme/app/pull/42/checks",
        ),
    ).toBe(true);
    expect(screen.getByRole("link", { name: "Review evidence" })).toHaveAttribute(
      "href",
      "#review-evidence-evidence",
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Open blocking request" })[0]!);
    const comments = await screen.findByTestId("blocking-comments-panel");
    expect(comments).toHaveAttribute("data-artifact-id", "88888888-8888-4888-8888-888888888888");
    expect(comments).toHaveAttribute("data-artifact-version", "2");
    expect(comments).toHaveAttribute("data-thread-id", "77777777-7777-4777-8777-777777777777");
    expect(screen.getByText(/Blocking request · plan/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close comments" }));
    expect(comments).not.toBeVisible();
    fireEvent.click(screen.getAllByRole("button", { name: "Open blocking request" })[0]!);
    expect(comments).toBeVisible();
    expect(screen.getByRole("note")).toHaveTextContent("historical artifact");
  });

  it("explains when a blocking source is unavailable instead of opening unrelated comments", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          delivery: delivery({ artifactBlockingCount: 1, artifactBlockingTarget: null }),
        }),
      ),
    );
    renderPanel();
    expect(
      await screen.findByText(/Refresh verification to find the blocking request/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open blocking request" })).toBeDisabled();
    expect(screen.queryByTestId("blocking-comments-panel")).toBeNull();
  });

  it("flags a predecessor epoch without presenting its observation as current", async () => {
    const current = delivery();
    const stale = delivery({
      observationStale: true,
      pr: {
        ...current.pr!,
        headSha: null,
        baseSha: null,
        observedAt: null,
      },
      review: null,
      checks: [],
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ delivery: stale })));
    renderPanel();
    expect(await screen.findByText(/couldn’t be matched to the current pull request/)).toBeTruthy();
    expect(screen.getByText("Not yet observed")).toBeTruthy();
    expect(screen.getByText(/No review details recorded/)).toBeTruthy();
  });

  it("says why review opened before every check passed", async () => {
    const released = delivery({
      reviewHold: {
        status: "released",
        startedAt: "2026-11-06T00:00:00Z",
        deadlineAt: "2026-11-06T00:30:00Z",
        observedAt: "2026-11-06T00:29:00Z",
        releasedAt: "2026-11-06T00:30:00Z",
        outcome: "timed_out",
        blockers: [
          { code: "github_workflow_pending", requirement: "E2E", class: "wait" },
          { code: "github_check_failed", requirement: "lint", class: "repairable" },
        ],
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ delivery: released })));
    renderPanel();
    expect(await screen.findByText(/checks were still running when the wait ran out/)).toBeTruthy();
    const items = screen.getByRole("list", { name: "Open items when review opened" });
    expect(items).toHaveTextContent("Workflow “E2E” is still running.");
    expect(items).toHaveTextContent("Check “lint” did not pass on the current head.");
  });

  it("summarizes items that cleared after review opened and drops the note once all have", async () => {
    const hold = {
      status: "released",
      startedAt: "2026-11-06T00:00:00Z",
      deadlineAt: "2026-11-06T00:30:00Z",
      observedAt: "2026-11-06T00:01:00Z",
      releasedAt: "2026-11-06T00:01:00Z",
      outcome: "fail_open",
      blockers: [
        { code: "github_refresh_failed", class: "human_only" },
        { code: "github_check_pending", requirement: "test", class: "wait", resolved: true },
        { code: "github_workflow_pending", requirement: "E2E", class: "wait", resolved: true },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ delivery: delivery({ reviewHold: hold }) })),
    );
    renderPanel();
    const items = await screen.findByRole("list", { name: "Open items when review opened" });
    expect(items).toHaveTextContent("The last GitHub verification refresh failed.");
    expect(items).not.toHaveTextContent("still running");
    expect(screen.getByText("2 other items open at that time have since cleared.")).toBeTruthy();
    cleanup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          delivery: delivery({ reviewHold: { ...hold, blockers: hold.blockers.slice(1) } }),
        }),
      ),
    );
    renderPanel();
    // Nothing recorded is still open: the warning is gone.
    expect(await screen.findByRole("heading", { name: "Delivery readiness" })).toBeTruthy();
    expect(screen.queryByText(/Review opened before every check passed/)).toBeNull();
    expect(screen.queryByText(/have since cleared/)).toBeNull();
    expect(screen.queryByText(/still running/)).toBeNull();
    cleanup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          delivery: delivery({
            reviewHold: { ...hold, outcome: "repair_started", blockers: hold.blockers.slice(1) },
          }),
        }),
      ),
    );
    renderPanel();
    // A repair under way is still reported.
    expect(await screen.findByText(/Wallie started an automatic repair run/)).toBeTruthy();
    expect(screen.getByText("All 2 items open at that time have since cleared.")).toBeTruthy();
  });

  it("adds no hold notice after a review-ready release or for historical artifacts", async () => {
    const hold = {
      status: "released",
      startedAt: "2026-11-06T00:00:00Z",
      deadlineAt: "2026-11-06T00:30:00Z",
      observedAt: null,
      releasedAt: "2026-11-06T00:10:00Z",
      outcome: "review_ready",
      blockers: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ delivery: delivery({ reviewHold: hold }) })),
    );
    renderPanel();
    expect(await screen.findByRole("heading", { name: "Delivery readiness" })).toBeTruthy();
    expect(screen.queryByText(/Review opened before every check passed/)).toBeNull();
    cleanup();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ delivery: delivery({ reviewHold: { ...hold, outcome: "fail_open" } }) }),
        ),
    );
    renderPanel({ historical: true });
    expect(await screen.findByRole("heading", { name: "Delivery readiness" })).toBeTruthy();
    expect(screen.queryByText(/Review opened before every check passed/)).toBeNull();
  });

  it("keeps a failed API read recoverable", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: "unavailable" }, 503))
      .mockResolvedValueOnce(jsonResponse({ delivery: delivery() }));
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load delivery evidence.");
    fireEvent.click(screen.getByRole("button", { name: "Reload evidence" }));
    expect(await screen.findByRole("heading", { name: "Delivery readiness" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shows refresh failure recovery and pending state after requesting a refresh", async () => {
    let current = delivery({
      refresh: {
        status: "error",
        lastErrorCode: "github_refresh_failed",
        updatedAt: "2026-11-06T00:01:00Z",
        canRefresh: true,
      },
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/pr-verification/refresh"))
        return jsonResponse({ queued: true }, 202);
      return jsonResponse({ delivery: current });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPanel();
    expect(await screen.findByText(/GitHub verification couldn’t refresh/)).toBeTruthy();
    current = delivery({
      refresh: {
        status: "pending",
        lastErrorCode: null,
        updatedAt: "2026-11-06T00:02:00Z",
        canRefresh: true,
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Refresh verification" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(`/api/sessions/${sessionId}/pr-verification/refresh`, {
        method: "POST",
      }),
    );
    expect(await screen.findByText(/Verification queued/)).toBeTruthy();
  });

  it.each(["pending", "claimed"] as const)(
    "polls a %s verification after losing the enqueue acknowledgement",
    async (status) => {
      const previous = delivery();
      const queued = delivery({ refresh: { ...previous.refresh, status } });
      const current = delivery({ sourceObservationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
      let submitted = false;
      let observed = false;
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/pr-verification/refresh")) {
          submitted = true;
          return jsonResponse({}, 503);
        }
        return jsonResponse({ delivery: submitted ? (observed ? current : queued) : previous });
      });
      vi.stubGlobal("fetch", fetchMock);
      renderPanel();
      fireEvent.click(await screen.findByRole("button", { name: "Refresh verification" }));
      const waitingCopy = status === "pending" ? "Verification queued." : "Verifying…";
      expect(await screen.findByText(waitingCopy, { exact: true })).toBeVisible();
      expect(screen.queryByText(/Verification request not confirmed/)).not.toBeInTheDocument();
      observed = true;
      await waitFor(() => expect(screen.queryByText(waitingCopy, { exact: true })).toBeNull(), {
        timeout: 3_000,
      });
      expect(screen.getByRole("button", { name: "Refresh verification" })).toBeEnabled();
      expect(
        fetchMock.mock.calls.filter(([input]) =>
          String(input).endsWith("/pr-verification/refresh"),
        ),
      ).toHaveLength(1);
    },
  );
});

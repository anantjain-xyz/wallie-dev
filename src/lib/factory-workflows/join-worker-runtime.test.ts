import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  startClaim: vi.fn(),
  defer: vi.fn(),
  isPause: vi.fn(),
}));
vi.mock("./join-worker-claim", () => ({ startFactoryWorkflowJoinClaim: mocked.startClaim }));
vi.mock("@/lib/pipeline/canonical-pr-publisher", () => ({ drainCanonicalPullRequests: vi.fn() }));
vi.mock(import("@/lib/pipeline/git-continuity-release"), async (importOriginal) => ({
  ...(await importOriginal()),
  deferSessionJobForGitContinuityRelease: mocked.defer,
  isGitContinuityReleasePause: mocked.isPause,
}));

import { drainCanonicalPullRequests } from "@/lib/pipeline/canonical-pr-publisher";
import {
  processFactoryWorkflowJoinJob,
  syncJoinedCanonicalPullRequest,
  type ManagedResources,
} from "./join-worker-runtime";

const resources = {
  integrate: vi.fn(),
  validate: vi.fn(),
  conflicts: vi.fn(),
} satisfies ManagedResources;
const admin = {} as Parameters<typeof processFactoryWorkflowJoinJob>[0]["admin"];
const job = { id: "job-1", workspace_id: "ws-1", session_id: "session-1", attempt_count: 2 };

function process() {
  return processFactoryWorkflowJoinJob({
    admin,
    job,
    signal: new AbortController().signal,
    deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    resources,
  });
}

afterEach(() => {
  vi.resetAllMocks();
});

describe("processFactoryWorkflowJoinJob claim failures", () => {
  it("keeps the claim failure as the cause of the generic dispatch error", async () => {
    const claimFailure = new Error("claim RPC unavailable");
    mocked.startClaim.mockRejectedValueOnce(claimFailure);
    mocked.isPause.mockReturnValueOnce(false);

    const failure = await process().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("Workflow join dispatch failed.");
    expect((failure as Error).cause).toBe(claimFailure);
    expect(mocked.defer).not.toHaveBeenCalled();
  });

  it("keeps the release pause as the cause when its deferral cannot be verified", async () => {
    const pause = new Error("release paused");
    mocked.startClaim.mockRejectedValueOnce(pause);
    mocked.isPause.mockReturnValueOnce(true);
    mocked.defer.mockResolvedValueOnce(false);

    const failure = await process().catch((error: unknown) => error);

    expect((failure as Error).message).toBe(
      "Workflow join release deferral could not be verified.",
    );
    expect((failure as Error).cause).toBe(pause);
    expect(mocked.defer).toHaveBeenCalledWith({ admin, jobId: "job-1", attemptCount: 2 });
  });

  it("hands a verified release deferral back as handled", async () => {
    mocked.startClaim.mockRejectedValueOnce(new Error("release paused"));
    mocked.isPause.mockReturnValueOnce(true);
    mocked.defer.mockResolvedValueOnce(true);

    await expect(process()).resolves.toBe("handled");
  });
});

describe("syncJoinedCanonicalPullRequest", () => {
  const claim = { parentSessionId: "session-1", runId: "run-1" };

  it("drains only the parent session's canonical PR", async () => {
    vi.mocked(drainCanonicalPullRequests).mockResolvedValue({ processed: 1, failed: 0 });
    await syncJoinedCanonicalPullRequest(admin, claim, new AbortController().signal);
    expect(drainCanonicalPullRequests).toHaveBeenCalledExactlyOnceWith(admin, {
      sessionId: "session-1",
      limit: 1,
      timeoutMs: 60_000,
      signal: expect.any(AbortSignal),
    });
  });

  it("reports a failed drain with a redacted error instead of failing the join", async () => {
    const secret = "ghs_0123456789abcdefghijklmnopqrstuvwxyzAB";
    vi.mocked(drainCanonicalPullRequests).mockRejectedValue(
      new Error(`GitHub request failed: Authorization: Bearer ${secret}`),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(
        syncJoinedCanonicalPullRequest(admin, claim, new AbortController().signal),
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        "[factory-workflow-join] canonical PR drain deferred",
        {
          sessionId: "session-1",
          runId: "run-1",
          error: expect.stringContaining("Error: GitHub request failed"),
        },
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
    } finally {
      warn.mockRestore();
    }
  });
});

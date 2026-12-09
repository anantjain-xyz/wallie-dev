import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  startClaim: vi.fn(),
  defer: vi.fn(),
  isPause: vi.fn(),
}));
vi.mock("./join-worker-claim", () => ({ startFactoryWorkflowJoinClaim: mocked.startClaim }));
vi.mock(import("@/lib/pipeline/git-continuity-release"), async (importOriginal) => ({
  ...(await importOriginal()),
  deferSessionJobForGitContinuityRelease: mocked.defer,
  isGitContinuityReleasePause: mocked.isPause,
}));

import { processFactoryWorkflowJoinJob, type ManagedResources } from "./join-worker-runtime";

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

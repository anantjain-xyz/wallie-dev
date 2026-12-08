import { describe, expect, it, vi } from "vitest";

import {
  readReviewThreadState,
  renderReviewThreadReply,
  ReviewWriteError,
} from "@/features/github/review-thread-write-back";

import { drainReviewThreadWriteBacks } from "./review-thread-write-back";

const sha = "c".repeat(40);
const id = "11111111-1111-4111-8111-111111111111";
const claim = (overrides: Record<string, unknown> = {}) => ({
  id,
  claimToken: "22222222-2222-4222-8222-222222222222",
  sessionId: "33333333-3333-4333-8333-333333333333",
  workspaceId: "44444444-4444-4444-8444-444444444444",
  threadId: "PRRT_1",
  rootCommentId: 10,
  disposition: "fixed",
  reason: null,
  commitSha: sha,
  prNumber: 7,
  repositoryFullName: "acme/app",
  githubRepositoryId: 42,
  installationId: 9,
  installationSuspended: false,
  repositoryArchived: false,
  replyCommentId: null,
  lastCommentId: 10,
  attempt: 1,
  ...overrides,
});

function harness(claims: unknown[]) {
  const rpc = vi.fn(async (name: string) =>
    name === "claim_session_review_thread_write_backs"
      ? { data: claims, error: null }
      : { data: true, error: null },
  );
  const deps = {
    mintToken: vi.fn(async () => ({ token: "ghs_write", installationPermissions: {} })),
    readThread: vi.fn(async () => ({
      isResolved: false,
      prNumber: 7,
      headSha: sha,
      repositoryId: 42,
      existingReplyId: null as number | null,
      reviewerCommentIds: [10] as number[],
    })),
    reply: vi.fn(async () => 555),
    resolve: vi.fn(async () => undefined),
  };
  const finishes = () =>
    rpc.mock.calls
      .filter(([name]) => name === "finish_session_review_thread_write_back")
      .map((call) => (call as unknown[])[1]);
  return { admin: { rpc } as never, rpc, deps, finishes };
}

describe("review thread write-back", () => {
  it("replies naming the commit and resolves a fixed thread", async () => {
    const { admin, deps, finishes } = harness([claim()]);
    const result = await drainReviewThreadWriteBacks(admin, deps as never);
    expect(result).toMatchObject({ claimed: 1, done: 1 });
    expect(deps.mintToken).toHaveBeenCalledWith(
      expect.objectContaining({ installationId: 9, repositoryNumericId: 42 }),
    );
    expect(deps.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        repositoryFullName: "acme/app",
        prNumber: 7,
        rootCommentId: 10,
        body: expect.stringContaining(`addressed this comment in commit ${sha}`),
      }),
    );
    expect(deps.resolve).toHaveBeenCalledWith(expect.objectContaining({ threadId: "PRRT_1" }));
    expect(finishes()).toEqual([
      {
        p_id: id,
        p_claim_token: claim().claimToken,
        p_outcome: "done",
        p_reply_comment_id: 555,
        p_resolved: true,
      },
    ]);
  });

  it("replies with the reason on a declined thread and leaves it unresolved", async () => {
    const { admin, deps, finishes } = harness([
      claim({ disposition: "declined", reason: "The bot is wrong here." }),
    ]);
    await drainReviewThreadWriteBacks(admin, deps as never);
    expect(deps.reply).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining("The bot is wrong here.") }),
    );
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(finishes()[0]).toMatchObject({ p_outcome: "done", p_resolved: false });
  });

  it("never replies twice: reuses a recorded or marked earlier reply", async () => {
    const recorded = harness([claim({ replyCommentId: 444 })]);
    await drainReviewThreadWriteBacks(recorded.admin, recorded.deps as never);
    expect(recorded.deps.reply).not.toHaveBeenCalled();
    expect(recorded.finishes()[0]).toMatchObject({ p_reply_comment_id: 444, p_resolved: true });

    const marked = harness([claim()]);
    marked.deps.readThread.mockResolvedValue({
      isResolved: true,
      prNumber: 7,
      headSha: sha,
      repositoryId: 42,
      existingReplyId: 333,
      reviewerCommentIds: [10],
    });
    await drainReviewThreadWriteBacks(marked.admin, marked.deps as never);
    expect(marked.deps.reply).not.toHaveBeenCalled();
    expect(marked.deps.resolve).not.toHaveBeenCalled();
    expect(marked.finishes()[0]).toMatchObject({ p_reply_comment_id: 333, p_resolved: true });
  });

  it("never writes when the pull request head moved on", async () => {
    const { admin, deps, finishes } = harness([claim()]);
    deps.readThread.mockResolvedValue({
      isResolved: false,
      prNumber: 7,
      headSha: "d".repeat(40),
      repositoryId: 42,
      existingReplyId: null,
      reviewerCommentIds: [10],
    });
    await drainReviewThreadWriteBacks(admin, deps as never);
    expect(deps.reply).not.toHaveBeenCalled();
    expect(finishes()[0]).toMatchObject({ p_outcome: "skipped", p_error_code: "head_superseded" });
  });

  it("replies but never resolves over a comment the repair did not see", async () => {
    for (const newer of [
      [10, 11], // the bot commented again after the repair read the thread
      [10, 12], // a person replied on the bot's thread
    ]) {
      const { admin, deps, finishes } = harness([claim()]);
      deps.readThread.mockResolvedValue({
        isResolved: false,
        prNumber: 7,
        headSha: sha,
        repositoryId: 42,
        existingReplyId: null,
        reviewerCommentIds: newer,
      });
      await drainReviewThreadWriteBacks(admin, deps as never);
      expect(deps.reply).toHaveBeenCalledOnce();
      expect(deps.resolve).not.toHaveBeenCalled();
      expect(finishes()[0]).toMatchObject({
        p_outcome: "done",
        p_reply_comment_id: 555,
        p_resolved: false,
        p_error_code: "thread_has_newer_comments",
      });
    }
    // Wallie's own earlier reply on this disposition never counts as newer.
    const retried = harness([claim({ replyCommentId: 444 })]);
    retried.deps.readThread.mockResolvedValue({
      isResolved: false,
      prNumber: 7,
      headSha: sha,
      repositoryId: 42,
      existingReplyId: 444,
      reviewerCommentIds: [10, 444],
    });
    await drainReviewThreadWriteBacks(retried.admin, retried.deps as never);
    expect(retried.deps.resolve).toHaveBeenCalledOnce();
  });

  it("keeps a posted reply when resolving fails, and retries", async () => {
    const { admin, deps, finishes } = harness([claim()]);
    deps.resolve.mockRejectedValue(new ReviewWriteError("github_unavailable"));
    await drainReviewThreadWriteBacks(admin, deps as never);
    expect(finishes()[0]).toMatchObject({
      p_outcome: "retry",
      p_reply_comment_id: 555,
      p_resolved: false,
      p_error_code: "github_unavailable",
    });
  });

  it("records a missing permission as final, and a vanished thread as skipped", async () => {
    const denied = harness([claim()]);
    denied.deps.mintToken.mockRejectedValue(
      Object.assign(new ReviewWriteError("github_permission_missing")),
    );
    await drainReviewThreadWriteBacks(denied.admin, denied.deps as never);
    expect(denied.finishes()[0]).toMatchObject({
      p_outcome: "failed",
      p_error_code: "github_permission_missing",
    });

    const gone = harness([claim()]);
    gone.deps.readThread.mockResolvedValue(null as never);
    await drainReviewThreadWriteBacks(gone.admin, gone.deps as never);
    expect(gone.finishes()[0]).toMatchObject({
      p_outcome: "skipped",
      p_error_code: "github_not_found",
    });
  });

  it("does not touch GitHub for a suspended installation or an archived repository", async () => {
    const { admin, deps, finishes } = harness([
      claim({ installationSuspended: true }),
      claim({ id: "55555555-5555-4555-8555-555555555555", repositoryArchived: true }),
    ]);
    await drainReviewThreadWriteBacks(admin, deps as never);
    expect(deps.mintToken).not.toHaveBeenCalled();
    expect(finishes()).toMatchObject([
      { p_outcome: "failed", p_error_code: "github_installation_unavailable" },
      { p_outcome: "skipped", p_error_code: "repository_archived" },
    ]);
  });

  it("never starts a write-back that could outlive its lease, and releases it unspent", async () => {
    const second = "55555555-5555-4555-8555-555555555555";
    const { admin, deps, finishes } = harness([claim(), claim({ id: second })]);
    let clock = 0;
    deps.reply.mockImplementation(async () => {
      // A slow GitHub: the first write-back takes most of the lease.
      clock += 110_000;
      return 555;
    });
    const result = await drainReviewThreadWriteBacks(admin, { ...deps, now: () => clock } as never);
    expect(deps.reply).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ claimed: 2, done: 1 });
    expect(finishes()).toMatchObject([
      { p_id: id, p_outcome: "done" },
      { p_id: second, p_outcome: "released" },
    ]);
  });

  it("throws when claims are unavailable", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { code: "XX000" } }));
    await expect(drainReviewThreadWriteBacks({ rpc } as never)).rejects.toThrow();
  });
});

describe("review thread reply text", () => {
  it("frames a declined reason as inert plain text with a marker", () => {
    const body = renderReviewThreadReply({
      dispositionId: id,
      disposition: "declined",
      reason: "@octocat <img src=x> ``` [link](https://x) token=ghs_secretvalue123",
      commitSha: sha,
      secrets: ["ghs_secretvalue123"],
    });
    expect(body).toMatch(/^Wallie reviewed this comment on commit c{40} and did not change/);
    expect(body).toContain("```text\n＠octocat ＜img src=x＞ ''' [link](https://x)");
    expect(body.replace(/<!-- wallie-review-thread:[0-9a-f-]+ -->$/, "")).not.toMatch(/[<>]/);
    expect(body).not.toContain("@octocat");
    expect(body).not.toContain("ghs_secretvalue123");
    expect(body.split("```").length).toBe(3);
    expect(body.endsWith(`<!-- wallie-review-thread:${id} -->`)).toBe(true);
  });

  it("never starts a reply line with a bot command", () => {
    for (const reason of ["/approve", "  !merge now", "/gemini review\n/lgtm"]) {
      const body = renderReviewThreadReply({
        dispositionId: id,
        disposition: "declined",
        reason,
        commitSha: sha,
      });
      expect(body.split("\n").filter((line) => /^\s*[/!]/.test(line))).toEqual([]);
    }
  });

  it("bounds the reason and rejects invalid commits", () => {
    const body = renderReviewThreadReply({
      dispositionId: id,
      disposition: "declined",
      reason: "y".repeat(2000),
      commitSha: sha,
    });
    expect(body).toContain("y".repeat(500));
    expect(body).not.toContain("y".repeat(501));
    expect(() =>
      renderReviewThreadReply({
        dispositionId: id,
        disposition: "fixed",
        reason: null,
        commitSha: "x",
      }),
    ).toThrow();
  });

  it("refuses a redirected GitHub response without following it", async () => {
    const fetch = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: "https://x" } }),
    );
    await expect(
      readReviewThreadState({
        token: "t",
        signal: new AbortController().signal,
        fetch: fetch as never,
        threadId: "PRRT_1",
        dispositionId: id,
        appSlug: null,
      }),
    ).rejects.toMatchObject({ code: "github_unavailable" });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.redirect).toBe("manual");
  });

  it("finds Wallie's earlier reply by its marker", async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        data: {
          node: {
            id: "PRRT_1",
            isResolved: false,
            pullRequest: { number: 7, headRefOid: sha, repository: { databaseId: 42 } },
            comments: {
              nodes: [
                {
                  fullDatabaseId: "10",
                  body: "bot comment",
                  author: { __typename: "Bot", login: "reviewbot" },
                },
                {
                  fullDatabaseId: "11",
                  body: `Wallie...\n<!-- wallie-review-thread:${id} -->`,
                  author: { __typename: "Bot", login: "wallie" },
                },
              ],
            },
          },
        },
      }),
    );
    await expect(
      readReviewThreadState({
        token: "t",
        signal: new AbortController().signal,
        fetch: fetch as never,
        threadId: "PRRT_1",
        dispositionId: id,
        appSlug: "wallie",
      }),
    ).resolves.toEqual({
      isResolved: false,
      prNumber: 7,
      headSha: sha,
      repositoryId: 42,
      existingReplyId: 11,
      reviewerCommentIds: [10],
    });
  });
});

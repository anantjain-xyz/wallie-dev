import { describe, expect, it, vi } from "vitest";

import {
  CanonicalPrApiError,
  type CanonicalMergeResult,
  type CanonicalPullRequest,
} from "./canonical-pr-api";
import { classifyMergeRefusal, drainSessionPrMerges, settleFromPullRequest } from "./pr-merge";

const head = "c".repeat(40);
const mergeCommit = "e".repeat(40);
const id = "11111111-1111-4111-8111-111111111111";
const token = "22222222-2222-4222-8222-222222222222";
const prUrl = "https://github.com/acme/app/pull/7";

const claim = (overrides: Record<string, unknown> = {}) => ({
  id,
  claimToken: token,
  sessionId: "33333333-3333-4333-8333-333333333333",
  workspaceId: "44444444-4444-4444-8444-444444444444",
  epochId: "55555555-5555-4555-8555-555555555555",
  repositoryId: "66666666-6666-4666-8666-666666666666",
  repositoryFullName: "acme/app",
  githubRepositoryId: 42,
  branchName: "wallie/sessions/s/e",
  baseBranch: "main",
  prNumber: 7,
  prUrl,
  expectedHeadSha: head,
  mergeMethod: "squash",
  attempt: 1,
  deadlineAt: "2026-12-13T00:00:00Z",
  ...overrides,
});

const openPr = (overrides: Partial<CanonicalPullRequest> = {}): CanonicalPullRequest => ({
  number: 7,
  url: prUrl,
  state: "open",
  draft: false,
  headSha: head,
  body: "",
  updatedAt: "2026-12-12T00:00:00Z",
  ...overrides,
});

const mergedPr = (): CanonicalPullRequest =>
  openPr({
    state: "merged",
    updatedAt: "2026-12-12T00:01:00Z",
    merge: { mergedAt: "2026-12-12T00:01:00Z", mergeCommitSha: mergeCommit, sourceHeadSha: head },
  });

function query<T>(value: T) {
  const result = Promise.resolve(value);
  return Object.assign(result, { abortSignal: () => result });
}

function harness(options: {
  claims?: unknown[];
  reads?: Array<CanonicalPullRequest | Error>;
  merge?: CanonicalMergeResult | Error;
  observationError?: { message: string };
  begin?: boolean;
  finishAccepted?: boolean;
}) {
  const rpc = vi.fn<(name: string, args?: Record<string, unknown>) => unknown>((name) => {
    switch (name) {
      case "claim_session_pr_merge_requests":
        return query({ data: options.claims ?? [claim()], error: null });
      case "begin_session_pr_merge":
        return query({ data: options.begin ?? true, error: null });
      case "finish_session_pr_merge":
        return query({ data: options.finishAccepted ?? true, error: null });
      case "begin_session_pr_observation":
        return query(
          options.observationError
            ? { data: null, error: options.observationError }
            : { data: "77777777-7777-4777-8777-777777777777", error: null },
        );
      default:
        return query({ data: true, error: null });
    }
  });
  const reads = [...(options.reads ?? [openPr()])];
  const lastRead = reads.at(-1)!;
  const get = vi.fn(async () => {
    const next = reads.length > 1 ? reads.shift()! : lastRead;
    if (next instanceof Error) throw next;
    return next;
  });
  const merge = vi.fn(async (): Promise<CanonicalMergeResult> => {
    const result = options.merge ?? { kind: "merged", sha: mergeCommit };
    if (result instanceof Error) throw result;
    return result;
  });
  const deps = {
    resolveRepository: vi.fn(async () => ({
      token: "ghs_merge",
      repositoryNumericId: 42,
      repositoryFullName: "acme/app",
    })),
    createApi: vi.fn(() => ({ get, merge })),
    now: () => 0,
  };
  const calls = (name: string) =>
    rpc.mock.calls.filter(([called]) => called === name).map(([, args]) => args);
  return { admin: { rpc } as never, rpc, deps, get, merge, calls };
}

describe("drainSessionPrMerges", () => {
  it("squash-merges exactly the reviewed head and records the merge", async () => {
    const h = harness({ reads: [openPr(), mergedPr()] });
    const result = await drainSessionPrMerges(h.admin, h.deps);
    expect(result).toMatchObject({ claimed: 1, merged: 1 });
    expect(h.merge).toHaveBeenCalledExactlyOnceWith(7, head);
    expect(h.calls("begin_session_pr_merge")).toEqual([{ p_id: id, p_claim_token: token }]);
    expect(h.calls("finish_session_pr_merge")).toEqual([
      { p_id: id, p_claim_token: token, p_outcome: "merged", p_merge_commit_sha: mergeCommit },
    ]);
    // The merge is recorded on the epoch through the webhook's fenced observation.
    expect(h.calls("begin_session_pr_observation")).toEqual([
      {
        p_workspace_id: claim().workspaceId,
        p_repository_id: claim().repositoryId,
        p_branch_name: claim().branchName,
        p_pr_number: 7,
      },
    ]);
    expect(h.calls("finish_session_pr_observation_with_merge")).toEqual([
      expect.objectContaining({
        p_pr_state: "merged",
        p_merge_commit_sha: mergeCommit,
        p_merge_source_head_sha: head,
      }),
    ]);
  });

  it("merges and records a pull request by the current name of a renamed repository", async () => {
    const url = "https://github.com/acme/renamed/pull/7";
    const h = harness({ reads: [openPr({ url }), { ...mergedPr(), url }] });
    h.deps.resolveRepository.mockResolvedValue({
      token: "ghs_merge",
      repositoryNumericId: 42,
      repositoryFullName: "acme/renamed",
    });
    expect(await drainSessionPrMerges(h.admin, h.deps)).toMatchObject({ merged: 1, failed: 0 });
    expect(h.deps.createApi).toHaveBeenCalledWith(
      expect.objectContaining({ repositoryFullName: "acme/renamed" }),
      "ghs_merge",
      expect.any(AbortSignal),
    );
    expect(h.calls("finish_session_pr_observation_with_merge")).toEqual([
      expect.objectContaining({ p_pr_url: url, p_pr_state: "merged" }),
    ]);
  });

  it("keeps a merge and logs it when the merge observation cannot begin", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness({ observationError: { message: "unavailable" } });
    expect(await drainSessionPrMerges(h.admin, h.deps)).toMatchObject({ merged: 1 });
    expect(warn).toHaveBeenCalledWith("[pr-merge] merge observation deferred", {
      requestId: id,
      error: expect.anything(),
    });
    warn.mockRestore();
  });

  it("settles an already merged PR without merging again", async () => {
    const h = harness({ reads: [mergedPr()] });
    const result = await drainSessionPrMerges(h.admin, h.deps);
    expect(result).toMatchObject({ merged: 1 });
    expect(h.merge).not.toHaveBeenCalled();
    expect(h.calls("begin_session_pr_merge")).toEqual([]);
    expect(h.calls("finish_session_pr_merge")[0]).toMatchObject({
      p_outcome: "merged",
      p_merge_commit_sha: mergeCommit,
    });
  });

  it("supersedes a request whose PR head moved, without merging", async () => {
    const h = harness({ reads: [openPr({ headSha: "d".repeat(40) })] });
    const result = await drainSessionPrMerges(h.admin, h.deps);
    expect(result).toMatchObject({ superseded: 1 });
    expect(h.merge).not.toHaveBeenCalled();
    expect(h.calls("finish_session_pr_merge")[0]).toMatchObject({
      p_outcome: "superseded",
      p_error_code: "pr_head_changed",
    });
  });

  it("supersedes a closed PR and waits on a draft", async () => {
    const closed = harness({ reads: [openPr({ state: "closed" })] });
    await drainSessionPrMerges(closed.admin, closed.deps);
    expect(closed.calls("finish_session_pr_merge")[0]).toMatchObject({
      p_outcome: "superseded",
      p_error_code: "pr_closed",
    });
    const draft = harness({ reads: [openPr({ draft: true })] });
    await drainSessionPrMerges(draft.admin, draft.deps);
    expect(draft.merge).not.toHaveBeenCalled();
    expect(draft.calls("finish_session_pr_merge")[0]).toMatchObject({
      p_outcome: "blocked",
      p_error_code: "pr_draft",
    });
  });

  it("does not merge when the session was reopened before the merge call", async () => {
    const h = harness({ begin: false });
    const result = await drainSessionPrMerges(h.admin, h.deps);
    expect(h.merge).not.toHaveBeenCalled();
    expect(h.calls("finish_session_pr_merge")[0]).toMatchObject({ p_outcome: "released" });
    expect(result).toMatchObject({ merged: 0, blocked: 0 });
  });

  it("blocks and retries when GitHub refuses with 405", async () => {
    const h = harness({
      merge: {
        kind: "refused",
        status: 405,
        message: 'Required status check "ci" is expected.',
        rateLimited: false,
      },
    });
    const result = await drainSessionPrMerges(h.admin, h.deps);
    expect(result).toMatchObject({ blocked: 1 });
    expect(h.get).toHaveBeenCalledTimes(2);
    expect(h.calls("finish_session_pr_merge")[0]).toMatchObject({
      p_outcome: "blocked",
      p_error_code: "required_checks_pending",
    });
  });

  it("settles a refused merge that GitHub reports as merged", async () => {
    const h = harness({
      reads: [openPr(), mergedPr()],
      merge: {
        kind: "refused",
        status: 405,
        message: "Pull Request is not mergeable",
        rateLimited: false,
      },
    });
    const result = await drainSessionPrMerges(h.admin, h.deps);
    expect(result).toMatchObject({ merged: 1 });
    expect(h.calls("finish_session_pr_merge")[0]).toMatchObject({ p_outcome: "merged" });
  });

  it("re-reads a lost response before deciding", async () => {
    const merged = harness({ reads: [openPr(), mergedPr()], merge: { kind: "unknown" } });
    await drainSessionPrMerges(merged.admin, merged.deps);
    expect(merged.calls("finish_session_pr_merge")[0]).toMatchObject({ p_outcome: "merged" });

    const open = harness({ reads: [openPr()], merge: { kind: "unknown" } });
    const result = await drainSessionPrMerges(open.admin, open.deps);
    expect(result).toMatchObject({ retried: 1 });
    expect(open.calls("finish_session_pr_merge")[0]).toMatchObject({
      p_outcome: "retry",
      p_error_code: "github_unavailable",
    });

    const unreadable = harness({
      reads: [openPr(), new CanonicalPrApiError("pr_api_failed")],
      merge: { kind: "unknown" },
    });
    await drainSessionPrMerges(unreadable.admin, unreadable.deps);
    expect(unreadable.calls("finish_session_pr_merge")[0]).toMatchObject({ p_outcome: "retry" });
  });

  it("supersedes when GitHub refuses because the head moved", async () => {
    const h = harness({
      reads: [openPr(), openPr({ headSha: "d".repeat(40) })],
      merge: {
        kind: "refused",
        status: 409,
        message: "Head branch was modified. Review and try the merge again.",
        rateLimited: false,
      },
    });
    await drainSessionPrMerges(h.admin, h.deps);
    expect(h.calls("finish_session_pr_merge")[0]).toMatchObject({
      p_outcome: "superseded",
      p_error_code: "pr_head_changed",
    });
  });

  it("fails at once on a permission error", async () => {
    const h = harness({
      merge: {
        kind: "refused",
        status: 403,
        message: "Resource not accessible by integration",
        rateLimited: false,
      },
    });
    const result = await drainSessionPrMerges(h.admin, h.deps);
    expect(result).toMatchObject({ failed: 1 });
    expect(h.calls("finish_session_pr_merge")[0]).toMatchObject({
      p_outcome: "failed",
      p_error_code: "github_permission_denied",
    });
  });

  it("retries when the repository token cannot be minted", async () => {
    const h = harness({});
    h.deps.resolveRepository.mockRejectedValueOnce(
      new Error("Source installation is unavailable."),
    );
    await drainSessionPrMerges(h.admin, h.deps);
    expect(h.get).not.toHaveBeenCalled();
    expect(h.calls("finish_session_pr_merge")[0]).toMatchObject({
      p_outcome: "retry",
      p_error_code: "github_repository_unavailable",
    });
  });

  it("fails a PR whose identity no longer matches its epoch", async () => {
    const h = harness({ reads: [new CanonicalPrApiError("pr_identity_conflict")] });
    await drainSessionPrMerges(h.admin, h.deps);
    expect(h.merge).not.toHaveBeenCalled();
    expect(h.calls("finish_session_pr_merge")[0]).toMatchObject({
      p_outcome: "failed",
      p_error_code: "pr_identity_conflict",
    });
  });

  it("fails a malformed claim and releases one it cannot finish inside the lease", async () => {
    const malformed = harness({ claims: [{ id, claimToken: token, prNumber: "seven" }] });
    const result = await drainSessionPrMerges(malformed.admin, malformed.deps);
    expect(result).toMatchObject({ failed: 1, claimed: 0 });
    expect(malformed.calls("finish_session_pr_merge")[0]).toMatchObject({
      p_outcome: "failed",
      p_error_code: "merge_invalid_claim",
    });

    let now = 0;
    const late = harness({});
    late.deps.now = () => (now += 200_000);
    await drainSessionPrMerges(late.admin, late.deps);
    expect(late.merge).not.toHaveBeenCalled();
    expect(late.calls("finish_session_pr_merge")[0]).toMatchObject({ p_outcome: "released" });
  });

  it("throws when the queue is unavailable", async () => {
    const h = harness({ claims: [] });
    const failing = {
      rpc: vi.fn(() => query({ data: null, error: { message: "down" } })),
    } as never;
    await expect(drainSessionPrMerges(failing, h.deps)).rejects.toThrow(
      "Pull request merges are unavailable.",
    );
  });
});

describe("classifyMergeRefusal", () => {
  const refusal = (status: number, message: string, rateLimited = false) =>
    classifyMergeRefusal({ status, message, rateLimited });

  it("maps GitHub refusals to outcomes", () => {
    expect(refusal(405, "At least 1 approving review is required")).toEqual({
      outcome: "blocked",
      errorCode: "review_required",
    });
    expect(refusal(405, "Repository rule violations found")).toEqual({
      outcome: "blocked",
      errorCode: "branch_protection",
    });
    expect(refusal(405, "Pull Request is not mergeable")).toEqual({
      outcome: "blocked",
      errorCode: "merge_conflict",
    });
    expect(refusal(405, "")).toEqual({ outcome: "blocked", errorCode: "merge_blocked" });
    expect(refusal(405, "Squash merges are not allowed on this repository.")).toEqual({
      outcome: "failed",
      errorCode: "squash_merge_disabled",
    });
    expect(refusal(403, "refusing to allow a GitHub App to create or update workflow")).toEqual({
      outcome: "failed",
      errorCode: "workflow_permission",
    });
    expect(
      refusal(
        403,
        "refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission",
      ),
    ).toEqual({ outcome: "failed", errorCode: "workflow_permission" });
    expect(refusal(405, 'Required status check "workflow CI" is expected.')).toEqual({
      outcome: "blocked",
      errorCode: "required_checks_pending",
    });
    expect(refusal(403, "API rate limit exceeded", false)).toEqual({
      outcome: "retry",
      errorCode: "github_rate_limited",
    });
    expect(refusal(403, "", true)).toEqual({ outcome: "retry", errorCode: "github_rate_limited" });
    expect(refusal(409, "Base branch was modified. Review and try the merge again.")).toEqual({
      outcome: "retry",
      errorCode: "base_branch_moved",
    });
    expect(refusal(404, "Not Found")).toEqual({ outcome: "failed", errorCode: "pr_not_found" });
    expect(refusal(422, "Validation Failed")).toEqual({
      outcome: "failed",
      errorCode: "merge_rejected",
    });
  });
});

describe("settleFromPullRequest", () => {
  it("only lets an open, ready PR at the reviewed head through", () => {
    expect(settleFromPullRequest(openPr(), head)).toBeNull();
    expect(settleFromPullRequest(openPr({ headSha: null }), head)).toEqual({
      outcome: "superseded",
      errorCode: "pr_head_changed",
    });
  });
});

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Database } from "@/lib/supabase/database.types";
import { redactedLogError } from "@/lib/worker/log-error";
import {
  CanonicalPrApiError,
  createCanonicalPrApi,
  type CanonicalMergeResult,
  type CanonicalPullRequest,
} from "./canonical-pr-api";
import { resolveSourceDeliveryRepository } from "./source-delivery";

type AdminClient = SupabaseClient<Database>;

/**
 * Merge on approval. Approving a code session's final stage queues a
 * `session_pr_merge_requests` row in the approval transaction (see
 * docs/architecture/delivery-policy.md). This drain leases due requests and
 * squash-merges each canonical PR with `sha` set to the reviewed head, so
 * GitHub refuses any other commit.
 *
 * For each claim it re-reads the PR first: an already merged PR is settled
 * (a lost response or a second drain never merges twice), a closed PR or a
 * moved head supersedes the request, and a draft waits. Right before the
 * merge call `begin_session_pr_merge` re-checks that the session is still
 * approved on the same head. GitHub's answer then decides the outcome:
 *
 * | Response                       | Outcome                                     |
 * | ------------------------------ | ------------------------------------------- |
 * | 200                            | merged                                      |
 * | 405 (checks, reviews, rules)   | blocked; retried with backoff until 24 h    |
 * | 409 head moved                 | superseded                                  |
 * | 403/404/422, squash disabled   | failed with a specific code                 |
 * | lost response, 5xx, rate limit | re-read; merged if it merged, else retried  |
 *
 * A merge is recorded on the canonical PR epoch through the same fenced
 * observation the GitHub webhook uses. The session phase never changes.
 */

const claimSchema = z.object({
  id: z.string().uuid(),
  claimToken: z.string().uuid(),
  sessionId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  epochId: z.string().uuid(),
  repositoryId: z.string().uuid(),
  repositoryFullName: z.string().min(3).max(200),
  githubRepositoryId: z.coerce.number().int().positive().safe(),
  branchName: z.string().min(1).max(1024),
  baseBranch: z.string().min(1).max(1024),
  prNumber: z.number().int().positive().safe(),
  prUrl: z.string().url(),
  expectedHeadSha: z.string().regex(/^[a-f0-9]{40}$/),
  mergeMethod: z.literal("squash"),
  attempt: z.number().int().positive(),
});
export type SessionPrMergeClaim = z.infer<typeof claimSchema>;

export type SessionPrMergeOutcome =
  | { outcome: "merged"; mergeCommitSha?: string }
  | { outcome: "blocked" | "retry" | "failed" | "superseded"; errorCode: string }
  | { outcome: "released" };

export type SessionPrMergeDrainResult = {
  claimed: number;
  merged: number;
  blocked: number;
  failed: number;
  superseded: number;
  retried: number;
};

type CanonicalApi = Pick<ReturnType<typeof createCanonicalPrApi>, "get" | "merge">;

type Dependencies = {
  resolveRepository: (
    admin: AdminClient,
    claim: SessionPrMergeClaim,
    signal: AbortSignal,
  ) => Promise<{ token: string; repositoryNumericId: number; repositoryFullName: string }>;
  createApi: (claim: SessionPrMergeClaim, token: string, signal: AbortSignal) => CanonicalApi;
  now: () => number;
};

/** Mirrors the lease `claim_session_pr_merge_requests` takes. */
const CLAIM_LEASE_MS = 180_000;
/** The most one merge may take, GitHub calls included. */
const MERGE_TIMEOUT_MS = 60_000;
/** Slack for the settle call and clock differences. */
const LEASE_MARGIN_MS = 15_000;

/**
 * Classify a GitHub refusal of `PUT /pulls/{n}/merge`. 405 means GitHub will
 * not merge yet (checks, reviews, branch rules, conflicts), so it is retried
 * until the deadline. A missing permission or a repository setting cannot
 * change on its own and fails at once.
 */
export function classifyMergeRefusal(refusal: {
  status: number;
  message: string;
  rateLimited: boolean;
}): Exclude<SessionPrMergeOutcome, { outcome: "merged" } | { outcome: "released" }> {
  const message = refusal.message;
  if (refusal.rateLimited || /rate limit/i.test(message))
    return { outcome: "retry", errorCode: "github_rate_limited" };
  // GitHub's refusal to touch `.github/workflows` without the workflows
  // permission. Match that wording only: a required check can be named
  // "workflow" and must stay on the blocked/retry path.
  if (
    /(create or update|update or create) workflow|without [`'"]?workflows?[`'"]? permission/i.test(
      message,
    )
  )
    return { outcome: "failed", errorCode: "workflow_permission" };
  if (/squash merges? (are|is) not allowed|merge method .* not allowed/i.test(message))
    return { outcome: "failed", errorCode: "squash_merge_disabled" };
  if (refusal.status === 405) {
    if (/draft/i.test(message)) return { outcome: "blocked", errorCode: "pr_draft" };
    if (/status check/i.test(message))
      return { outcome: "blocked", errorCode: "required_checks_pending" };
    if (/review/i.test(message)) return { outcome: "blocked", errorCode: "review_required" };
    if (/protected branch|rule|protection/i.test(message))
      return { outcome: "blocked", errorCode: "branch_protection" };
    if (/conflict|not mergeable/i.test(message))
      return { outcome: "blocked", errorCode: "merge_conflict" };
    return { outcome: "blocked", errorCode: "merge_blocked" };
  }
  if (refusal.status === 409) {
    if (/base branch/i.test(message)) return { outcome: "retry", errorCode: "base_branch_moved" };
    return { outcome: "superseded", errorCode: "pr_head_changed" };
  }
  if (refusal.status === 401 || refusal.status === 403)
    return { outcome: "failed", errorCode: "github_permission_denied" };
  if (refusal.status === 404) return { outcome: "failed", errorCode: "pr_not_found" };
  if (refusal.status === 422) return { outcome: "failed", errorCode: "merge_rejected" };
  return { outcome: "retry", errorCode: "github_unavailable" };
}

/** What a fresh read of the PR says before (or instead of) merging. */
export function settleFromPullRequest(
  pr: CanonicalPullRequest,
  expectedHeadSha: string,
): SessionPrMergeOutcome | null {
  if (pr.state === "merged") return { outcome: "merged", mergeCommitSha: pr.merge?.mergeCommitSha };
  if (pr.state === "closed") return { outcome: "superseded", errorCode: "pr_closed" };
  if (pr.headSha !== expectedHeadSha)
    return { outcome: "superseded", errorCode: "pr_head_changed" };
  if (pr.draft) return { outcome: "blocked", errorCode: "pr_draft" };
  return null;
}

async function defaultResolveRepository(
  admin: AdminClient,
  claim: SessionPrMergeClaim,
  signal: AbortSignal,
) {
  const resolved = await resolveSourceDeliveryRepository(
    admin,
    {
      repository_id: claim.repositoryId,
      workspace_id: claim.workspaceId,
      repository_full_name: claim.repositoryFullName,
    },
    signal,
    "execution",
  );
  return {
    token: resolved.token,
    repositoryNumericId: resolved.repositoryNumericId,
    repositoryFullName: resolved.delivery.repository_full_name,
  };
}

function defaultCreateApi(claim: SessionPrMergeClaim, token: string, signal: AbortSignal) {
  return createCanonicalPrApi({
    repositoryFullName: claim.repositoryFullName,
    repositoryNumericId: claim.githubRepositoryId,
    branchName: claim.branchName,
    baseBranch: claim.baseBranch,
    token,
    signal,
  });
}

export async function drainSessionPrMerges(
  admin: AdminClient,
  options: {
    limit?: number;
    sessionId?: string;
    signal?: AbortSignal;
  } & Partial<Dependencies> = {},
): Promise<SessionPrMergeDrainResult> {
  const deps: Dependencies = {
    resolveRepository: options.resolveRepository ?? defaultResolveRepository,
    createApi: options.createApi ?? defaultCreateApi,
    now: options.now ?? (() => Date.now()),
  };
  const result: SessionPrMergeDrainResult = {
    claimed: 0,
    merged: 0,
    blocked: 0,
    failed: 0,
    superseded: 0,
    retried: 0,
  };
  // Leases start when the claim runs; measured from before the call, a merge
  // started by this time ends (at its timeout) inside its lease, so no other
  // drain can claim it while this one may still be merging.
  const startBy = deps.now() + CLAIM_LEASE_MS - MERGE_TIMEOUT_MS - LEASE_MARGIN_MS;
  const { data, error } = await admin.rpc("claim_session_pr_merge_requests", {
    p_limit: Math.min(Math.max(options.limit ?? 5, 1), 20),
    ...(options.sessionId ? { p_session_id: options.sessionId } : {}),
  });
  if (error) throw new Error("Pull request merges are unavailable.");
  const claims = Array.isArray(data) ? data : [];

  for (const raw of claims) {
    const parsed = claimSchema.safeParse(raw);
    if (!parsed.success) {
      const id = z.object({ id: z.string().uuid(), claimToken: z.string().uuid() }).safeParse(raw);
      if (id.success)
        await finish(admin, id.data.id, id.data.claimToken, {
          outcome: "failed",
          errorCode: "merge_invalid_claim",
        });
      result.failed++;
      continue;
    }
    result.claimed++;
    const claim = parsed.data;
    if (deps.now() > startBy || options.signal?.aborted) {
      // Too late to finish inside the lease: hand it back without spending
      // an attempt, for a later drain.
      await finish(admin, claim.id, claim.claimToken, { outcome: "released" });
      continue;
    }
    const signal = AbortSignal.any([
      ...(options.signal ? [options.signal] : []),
      AbortSignal.timeout(MERGE_TIMEOUT_MS),
    ]);
    let settled: SessionPrMergeOutcome;
    try {
      settled = await mergeOne(admin, claim, signal, deps);
    } catch (cause) {
      // The canonical PR no longer matches its epoch: never merge it. Every
      // other read failure is transient and retried until the deadline.
      settled =
        cause instanceof CanonicalPrApiError && cause.code === "pr_identity_conflict"
          ? { outcome: "failed", errorCode: "pr_identity_conflict" }
          : { outcome: "retry", errorCode: "github_unavailable" };
      console.warn("[pr-merge] merge deferred", {
        requestId: claim.id,
        error: redactedLogError(cause),
      });
    }
    const accepted = await finish(admin, claim.id, claim.claimToken, settled);
    if (!accepted || settled.outcome === "released") continue;
    if (settled.outcome === "merged") {
      result.merged++;
      await recordMerge(admin, claim, deps).catch((cause: unknown) =>
        // The GitHub webhook records the merge too; this is only faster.
        console.warn("[pr-merge] merge observation deferred", {
          requestId: claim.id,
          error: redactedLogError(cause),
        }),
      );
    } else if (settled.outcome === "blocked") result.blocked++;
    else if (settled.outcome === "failed") result.failed++;
    else if (settled.outcome === "superseded") result.superseded++;
    else result.retried++;
  }
  return result;
}

async function mergeOne(
  admin: AdminClient,
  claim: SessionPrMergeClaim,
  signal: AbortSignal,
  deps: Dependencies,
): Promise<SessionPrMergeOutcome> {
  let repository: Awaited<ReturnType<Dependencies["resolveRepository"]>>;
  try {
    repository = await deps.resolveRepository(admin, claim, signal);
  } catch {
    // intentional: the claim records a retryable code; the token is minted again next attempt.
    return { outcome: "retry", errorCode: "github_repository_unavailable" };
  }
  if (
    repository.repositoryNumericId !== claim.githubRepositoryId ||
    repository.repositoryFullName.toLowerCase() !== claim.repositoryFullName.toLowerCase()
  )
    return { outcome: "failed", errorCode: "repository_identity_changed" };
  const api = deps.createApi(claim, repository.token, signal);

  const before = settleFromPullRequest(await api.get(claim.prNumber), claim.expectedHeadSha);
  if (before) return before;

  const { data: begun, error } = await admin
    .rpc("begin_session_pr_merge", { p_id: claim.id, p_claim_token: claim.claimToken })
    .abortSignal(signal);
  if (error) return { outcome: "retry", errorCode: "merge_begin_unavailable" };
  // Reopened, moved, or no longer ours: finishing only drops the stale token.
  if (begun !== true) return { outcome: "released" };

  const response: CanonicalMergeResult = await api.merge(claim.prNumber, claim.expectedHeadSha);
  if (response.kind === "merged") return { outcome: "merged", mergeCommitSha: response.sha };

  // A refusal or a lost response is never proof that nothing merged.
  let after: SessionPrMergeOutcome | null = null;
  try {
    const pr = await api.get(claim.prNumber);
    if (pr.state === "merged") return settleFromPullRequest(pr, claim.expectedHeadSha)!;
    after = settleFromPullRequest(pr, claim.expectedHeadSha);
  } catch {
    // intentional: an unreadable PR leaves the refusal (or a retry) as the best evidence.
    if (response.kind === "unknown") return { outcome: "retry", errorCode: "github_unavailable" };
  }
  if (response.kind === "unknown")
    return after ?? { outcome: "retry", errorCode: "github_unavailable" };
  const refusal = classifyMergeRefusal(response);
  // A closed PR or a moved head explains a refusal better than its message.
  if (after && after.outcome === "superseded") return after;
  return refusal;
}

/**
 * Record the merge on the canonical PR epoch through the fenced observation
 * the GitHub webhook uses: reserve, then read GitHub, then finish.
 */
async function recordMerge(admin: AdminClient, claim: SessionPrMergeClaim, deps: Dependencies) {
  const signal = AbortSignal.timeout(30_000);
  const { data: observationId, error } = await admin
    .rpc("begin_session_pr_observation", {
      p_workspace_id: claim.workspaceId,
      p_repository_id: claim.repositoryId,
      p_branch_name: claim.branchName,
      p_pr_number: claim.prNumber,
    })
    .abortSignal(signal);
  if (error || !observationId) return;
  const repository = await deps.resolveRepository(admin, claim, signal);
  const pr = await deps.createApi(claim, repository.token, signal).get(claim.prNumber);
  if (pr.url !== claim.prUrl) return;
  const receipt = {
    p_observation_id: observationId,
    p_pr_url: pr.url,
    p_pr_state: pr.state,
    p_is_draft: pr.draft,
    // A deleted head repository proves terminal state, never a synced head.
    // Generated RPC types omit this SQL argument's accepted nullability.
    p_pr_head_sha: pr.headSha!,
    p_pr_updated_at: pr.updatedAt,
  };
  const { error: finishError } = await (pr.merge
    ? admin.rpc("finish_session_pr_observation_with_merge", {
        ...receipt,
        p_merged_at: pr.merge.mergedAt,
        p_merge_commit_sha: pr.merge.mergeCommitSha,
        p_merge_source_head_sha: pr.merge.sourceHeadSha,
      })
    : admin.rpc("finish_session_pr_observation", receipt));
  if (finishError) throw new Error("Pull request merge observation failed.");
}

async function finish(
  admin: AdminClient,
  id: string,
  claimToken: string,
  settled: SessionPrMergeOutcome,
): Promise<boolean> {
  const { data, error } = await admin.rpc("finish_session_pr_merge", {
    p_id: id,
    p_claim_token: claimToken,
    p_outcome: settled.outcome,
    ...("errorCode" in settled ? { p_error_code: settled.errorCode } : {}),
    ...(settled.outcome === "merged" && settled.mergeCommitSha
      ? { p_merge_commit_sha: settled.mergeCommitSha }
      : {}),
  });
  return !error && data === true;
}

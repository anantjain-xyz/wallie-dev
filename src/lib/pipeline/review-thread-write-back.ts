import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  mintReviewThreadWriteToken,
  PrVerificationAuthError,
} from "@/features/github/pr-verification-auth";
import {
  readReviewThreadState,
  renderReviewThreadReply,
  replyToReviewThread,
  resolveReviewThread,
  ReviewWriteError,
} from "@/features/github/review-thread-write-back";
import type { Database } from "@/lib/supabase/database.types";

type AdminClient = SupabaseClient<Database>;

/**
 * Trusted write-back for automated-review repair. After a repair's version
 * is published and the pull request head is exactly the repaired commit,
 * `claim_session_review_thread_write_backs` leases each recorded thread
 * disposition; this replies on the thread (and resolves it when `fixed`)
 * and settles the lease. A `declined` thread is replied to and left
 * unresolved. Threads with no disposition get no reply.
 *
 * Idempotent and retry-safe: the reply carries a marker naming the
 * disposition, and an earlier reply found on the thread (or recorded on the
 * row) is reused instead of posting again. GitHub errors retry with backoff
 * up to a fixed attempt limit; a missing permission or a vanished thread is
 * final. The head is re-checked on GitHub before writing, so Wallie never
 * replies for a commit that is no longer the pull request head. Write-back
 * never changes whether a thread counts as addressed.
 */

const claimSchema = z.object({
  id: z.string().uuid(),
  claimToken: z.string().uuid(),
  threadId: z.string().regex(/^[A-Za-z0-9_=-]{1,200}$/),
  rootCommentId: z.coerce.number().int().positive().safe(),
  disposition: z.enum(["fixed", "declined"]),
  reason: z.string().nullable(),
  commitSha: z.string().regex(/^[a-f0-9]{40}$/),
  prNumber: z.number().int().positive().safe(),
  repositoryFullName: z.string().min(3).max(200),
  githubRepositoryId: z.coerce.number().int().positive().safe(),
  installationId: z.coerce.number().int().positive().safe(),
  installationSuspended: z.boolean(),
  repositoryArchived: z.boolean(),
  replyCommentId: z.coerce.number().int().positive().safe().nullable(),
  /** The newest reviewer comment the repair saw: its addressed watermark. */
  lastCommentId: z.coerce.number().int().positive().safe(),
});
type Claim = z.infer<typeof claimSchema>;

export type ReviewThreadWriteBackResult = {
  claimed: number;
  done: number;
  retried: number;
  failed: number;
  skipped: number;
};

type Dependencies = {
  mintToken: typeof mintReviewThreadWriteToken;
  readThread: typeof readReviewThreadState;
  reply: typeof replyToReviewThread;
  resolve: typeof resolveReviewThread;
  environment?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  now?: () => number;
};

type Finish = {
  outcome: "done" | "retry" | "failed" | "skipped" | "released";
  replyCommentId?: number | null;
  resolved?: boolean;
  errorCode?: string;
};

/** Mirrors the lease `claim_session_review_thread_write_backs` takes. */
const CLAIM_LEASE_MS = 180_000;
/** The most one write-back may take, GitHub calls included. */
const WRITE_BACK_TIMEOUT_MS = 60_000;
/** Slack for the settle call and clock differences. */
const LEASE_MARGIN_MS = 15_000;

const FINAL_FAILURES = new Set(["github_permission_missing", "github_access_denied"]);

function errorCode(error: unknown): string {
  if (error instanceof ReviewWriteError || error instanceof PrVerificationAuthError)
    return error.code;
  return "github_unavailable";
}

export async function drainReviewThreadWriteBacks(
  admin: AdminClient,
  options: { limit?: number; signal?: AbortSignal } & Partial<Dependencies> = {},
): Promise<ReviewThreadWriteBackResult> {
  const deps: Dependencies = {
    mintToken: options.mintToken ?? mintReviewThreadWriteToken,
    readThread: options.readThread ?? readReviewThreadState,
    reply: options.reply ?? replyToReviewThread,
    resolve: options.resolve ?? resolveReviewThread,
    environment: options.environment,
    fetch: options.fetch,
  };
  const result: ReviewThreadWriteBackResult = {
    claimed: 0,
    done: 0,
    retried: 0,
    failed: 0,
    skipped: 0,
  };
  const now = options.now ?? (() => Date.now());
  // Leases are taken when the claim runs; measured from before the call, a
  // write-back started by this time ends (at its timeout) inside its lease,
  // so no other drain can claim it while this one may still post.
  const startBy = now() + CLAIM_LEASE_MS - WRITE_BACK_TIMEOUT_MS - LEASE_MARGIN_MS;
  const { data, error } = await admin.rpc("claim_session_review_thread_write_backs", {
    p_limit: Math.min(Math.max(options.limit ?? 10, 1), 50),
  });
  if (error) throw new Error("Review thread write-backs are unavailable.");
  const claims = Array.isArray(data) ? data : [];
  // One credential per installation and repository for the whole batch.
  const credentials = new Map<string, Promise<{ token: string; appSlug: string | null }>>();

  for (const raw of claims) {
    const parsed = claimSchema.safeParse(raw);
    if (!parsed.success) {
      const id = z.object({ id: z.string().uuid(), claimToken: z.string().uuid() }).safeParse(raw);
      if (id.success)
        await finish(admin, id.data.id, id.data.claimToken, {
          outcome: "failed",
          errorCode: "write_back_invalid_claim",
        });
      result.failed++;
      continue;
    }
    result.claimed++;
    const claim = parsed.data;
    if (now() > startBy) {
      // Too late to finish inside the lease: hand it back without spending
      // an attempt, for a later drain.
      await finish(admin, claim.id, claim.claimToken, { outcome: "released" });
      continue;
    }
    const signal = AbortSignal.any([
      ...(options.signal ? [options.signal] : []),
      AbortSignal.timeout(WRITE_BACK_TIMEOUT_MS),
    ]);
    const settled = await writeBack(claim, signal).catch((cause): Finish => {
      const code = errorCode(cause);
      return FINAL_FAILURES.has(code)
        ? { outcome: "failed", errorCode: "github_permission_missing" }
        : { outcome: "retry", errorCode: code };
    });
    const accepted = await finish(admin, claim.id, claim.claimToken, settled);
    if (!accepted) continue;
    if (settled.outcome === "done") result.done++;
    else if (settled.outcome === "retry") result.retried++;
    else if (settled.outcome === "failed") result.failed++;
    else result.skipped++;
  }
  return result;

  async function credential(
    claim: Claim,
    signal: AbortSignal,
  ): Promise<{ token: string; appSlug: string | null }> {
    const key = `${claim.installationId}:${claim.githubRepositoryId}`;
    let pending = credentials.get(key);
    if (!pending) {
      pending = deps
        .mintToken({
          installationId: claim.installationId,
          repositoryNumericId: claim.githubRepositoryId,
          signal,
          environment: deps.environment,
        })
        .then((minted) => ({ token: minted.token, appSlug: minted.appSlug ?? null }));
      credentials.set(key, pending);
      pending.catch(() => credentials.delete(key));
    }
    return pending;
  }

  async function writeBack(claim: Claim, signal: AbortSignal): Promise<Finish> {
    if (claim.installationSuspended)
      return { outcome: "failed", errorCode: "github_installation_unavailable" };
    if (claim.repositoryArchived) return { outcome: "skipped", errorCode: "repository_archived" };
    const { token, appSlug } = await credential(claim, signal);
    const client = { token, signal, fetch: deps.fetch };
    const state = await deps.readThread({
      ...client,
      threadId: claim.threadId,
      dispositionId: claim.id,
      appSlug,
    });
    if (!state) return { outcome: "skipped", errorCode: "github_not_found" };
    if (
      state.prNumber !== claim.prNumber ||
      state.repositoryId !== claim.githubRepositoryId ||
      state.headSha !== claim.commitSha
    )
      // The pull request moved on: never reply for a commit that is not its head.
      return { outcome: "skipped", errorCode: "head_superseded" };

    let replyCommentId = claim.replyCommentId ?? state.existingReplyId;
    // A reviewer's or a person's comment newer than the repair's watermark
    // was never seen by the agent: reply for what was fixed, but leave the
    // thread open so the hold sees it as unaddressed again.
    const unseen = state.reviewerCommentIds.some(
      (commentId) =>
        commentId > claim.lastCommentId &&
        commentId !== claim.replyCommentId &&
        commentId !== state.existingReplyId,
    );
    try {
      if (replyCommentId === null)
        replyCommentId = await deps.reply({
          ...client,
          repositoryFullName: claim.repositoryFullName,
          prNumber: claim.prNumber,
          rootCommentId: claim.rootCommentId,
          body: renderReviewThreadReply({
            dispositionId: claim.id,
            disposition: claim.disposition,
            reason: claim.reason,
            commitSha: claim.commitSha,
            secrets: [client.token],
          }),
        });
      if (claim.disposition === "fixed" && unseen && !state.isResolved)
        return {
          outcome: "done",
          replyCommentId,
          resolved: false,
          errorCode: "thread_has_newer_comments",
        };
      let resolved = false;
      if (claim.disposition === "fixed") {
        if (!state.isResolved) await deps.resolve({ ...client, threadId: claim.threadId });
        resolved = true;
      }
      return { outcome: "done", replyCommentId, resolved };
    } catch (cause) {
      // Keep a reply that was posted before a later step failed, so the
      // retry resolves without replying twice.
      const code = errorCode(cause);
      return {
        outcome: FINAL_FAILURES.has(code) ? "failed" : "retry",
        replyCommentId,
        errorCode: FINAL_FAILURES.has(code) ? "github_permission_missing" : code,
      };
    }
  }
}

async function finish(
  admin: AdminClient,
  id: string,
  claimToken: string,
  settled: Finish,
): Promise<boolean> {
  const { data, error } = await admin.rpc("finish_session_review_thread_write_back", {
    p_id: id,
    p_claim_token: claimToken,
    p_outcome: settled.outcome,
    ...(settled.replyCommentId ? { p_reply_comment_id: settled.replyCommentId } : {}),
    p_resolved: settled.resolved === true,
    ...(settled.errorCode ? { p_error_code: settled.errorCode } : {}),
  });
  return !error && data === true;
}

import { z } from "zod";

const timestamp = z.string().datetime({ offset: true });

/** `public.session_pr_merge_status`: what the session view shows about merge on approval. */
export const sessionPrMergeStatusSchema = z
  .object({
    mergesOnFinalApproval: z.boolean(),
    request: z
      .object({
        status: z.enum(["pending", "claimed", "merged", "blocked", "failed", "superseded"]),
        prNumber: z.number().int().positive().safe(),
        lastErrorCode: z.string().max(100).nullable(),
        mergeCommitSha: z
          .string()
          .regex(/^[a-f0-9]{40}$/)
          .nullable(),
        attemptCount: z.number().int().nonnegative(),
        nextAttemptAt: timestamp,
        deadlineAt: timestamp,
        createdAt: timestamp,
        settledAt: timestamp.nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();

export type SessionPrMergeStatus = z.infer<typeof sessionPrMergeStatusSchema>;
export type SessionPrMergeRequest = NonNullable<SessionPrMergeStatus["request"]>;

const ERROR_TEXT: Record<string, string> = {
  required_checks_pending: "Required checks haven’t passed yet.",
  review_required: "GitHub still requires a pull request review.",
  branch_protection: "Branch protection or a repository rule blocks the merge.",
  merge_conflict: "The pull request has merge conflicts.",
  merge_blocked: "GitHub won’t merge the pull request yet.",
  pr_draft: "The pull request is a draft.",
  pr_sync_pending: "Wallie is still updating the pull request.",
  github_rate_limited: "GitHub rate-limited the merge.",
  github_unavailable: "GitHub didn’t answer.",
  github_repository_unavailable: "Wallie couldn’t reach the repository.",
  base_branch_moved: "The base branch moved while merging.",
  workflow_permission:
    "The pull request changes GitHub workflow files, which Wallie isn’t allowed to merge. Merge it on GitHub.",
  squash_merge_disabled: "Squash merging is turned off for this repository. Merge it on GitHub.",
  github_permission_denied: "Wallie doesn’t have permission to merge this pull request.",
  pr_not_found: "GitHub couldn’t find the pull request.",
  merge_rejected: "GitHub rejected the merge.",
  merge_begin_unavailable: "Wallie couldn’t confirm the approval before merging.",
  pr_identity_conflict: "The pull request no longer matches this session.",
  repository_identity_changed: "The repository changed since the pull request was opened.",
  merge_deadline_exceeded: "Wallie stopped retrying 24 hours after approval.",
  merge_outcome_unknown:
    "GitHub didn’t confirm the merge before the deadline. Check the pull request on GitHub.",
  pr_head_changed: "The pull request changed after approval, so the reviewed commit wasn’t merged.",
  head_changed: "The session changed after approval, so the reviewed commit wasn’t merged.",
  pr_closed: "The pull request was closed.",
  pr_epoch_changed: "The session moved to a new pull request.",
  session_reopened: "The session was reopened after approval.",
  approval_replaced: "A newer approval replaced this merge.",
};

/** Plain-language reason for a merge request's last error code. */
export function prMergeErrorText(code: string | null): string | null {
  if (!code) return null;
  return ERROR_TEXT[code] ?? "GitHub refused the merge.";
}

/** One-line summary of where a merge request stands. */
export function prMergeStatusText(request: SessionPrMergeRequest): string {
  const pr = `PR #${request.prNumber}`;
  switch (request.status) {
    case "pending":
    case "claimed":
      return `Merging ${pr}…`;
    case "blocked":
      return `${pr} isn’t mergeable yet. Wallie will keep trying until 24 hours after approval.`;
    case "merged":
      return `${pr} was squash-merged.`;
    case "failed":
      return `Wallie couldn’t merge ${pr}.`;
    case "superseded":
      return `${pr} wasn’t merged by Wallie.`;
  }
}

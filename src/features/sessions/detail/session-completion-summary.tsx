"use client";

import { ArrowUpRightIcon } from "@/components/shared/icons/arrow-up-right-icon";
import { ButtonAnchor } from "@/components/ui/button";
import type { SessionReviewSession } from "@/features/sessions/detail/data";
import {
  prMergeErrorText,
  prMergeStatusText,
  type SessionPrMergeRequest,
} from "@/features/sessions/detail/pr-merge-status";
import { cn } from "@/lib/utils";

/**
 * Approval completes the pipeline. When the pipeline merges on approval, the
 * merge runs after approval and its outcome is shown here; approval alone
 * never proves that a PR merged or deployed.
 */
export function SessionCompletionSummary({
  mergeRequest,
  session,
}: {
  /**
   * The latest merge request for this session: null when the server confirmed
   * none was queued, undefined while that is unknown (loading or unreadable).
   */
  mergeRequest?: SessionPrMergeRequest | null;
  session: Pick<SessionReviewSession, "phaseStatus" | "pullRequests">;
}) {
  if (session.phaseStatus !== "approved") return null;

  const linkedPullRequests = session.pullRequests.filter((pr) => pr.pullRequestUrl);
  const merge = mergeRequest;
  const mergeReason =
    merge && merge.status !== "merged" && merge.status !== "pending" && merge.status !== "claimed"
      ? prMergeErrorText(merge.lastErrorCode)
      : null;

  return (
    <section aria-label="Session result" className="ui-sheet mb-5 p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-success-soft text-success"
        >
          <svg
            viewBox="0 0 24 24"
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="m5 12 4 4L19 6" />
          </svg>
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-foreground" aria-live="polite">
            Session complete
          </h2>
          <p className="mt-1 text-sm leading-6 text-muted">
            {merge
              ? "The final stage is approved."
              : mergeRequest === null && linkedPullRequests.length > 0
                ? "The final stage is approved. Approval doesn’t merge or deploy. Check GitHub for the pull request’s status."
                : "The final stage is approved."}
          </p>
          {merge ? (
            <div aria-label="Pull request merge" className="mt-2 text-sm leading-6" role="status">
              <p
                className={cn(
                  "font-medium",
                  merge.status === "failed" ? "text-danger" : "text-foreground",
                )}
              >
                {prMergeStatusText(merge)}
              </p>
              {mergeReason ? <p className="text-muted">{mergeReason}</p> : null}
              {merge.status === "merged" && merge.mergeCommitSha ? (
                <p className="text-muted">
                  Merge commit <code className="font-mono">{merge.mergeCommitSha.slice(0, 7)}</code>
                </p>
              ) : null}
            </div>
          ) : null}
          {linkedPullRequests.length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-2" aria-label="Related pull requests">
              {linkedPullRequests.map((pr, index) => (
                <ButtonAnchor
                  key={pr.id}
                  className="ui-button gap-2"
                  href={pr.pullRequestUrl!}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open{" "}
                  {pr.pullRequestNumber
                    ? `PR #${pr.pullRequestNumber}`
                    : linkedPullRequests.length === 1
                      ? "pull request"
                      : `pull request ${index + 1}`}
                  <ArrowUpRightIcon className="-mx-0.5 size-3.5" />
                  <span className="sr-only"> (opens in a new tab)</span>
                </ButtonAnchor>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-xs text-muted">No pull request is linked to this session.</p>
          )}
        </div>
      </div>
    </section>
  );
}

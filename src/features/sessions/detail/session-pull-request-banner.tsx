"use client";

import { useState } from "react";

import { GitHubIcon } from "@/components/shared/icons/github-icon";
import type { SessionConnectionPullRequest } from "@/features/sessions/components/session-connections";
import type { SessionReviewSession } from "@/features/sessions/detail/data";
import { cn } from "@/lib/utils";

import type { ReviewEvidenceDelivery } from "./review-evidence-contracts";
import { readinessStateLabel } from "./review-evidence-presentation";

type LinkedPullRequest = SessionConnectionPullRequest & { pullRequestUrl: string };

type BannerState = {
  archived: boolean;
  draft: boolean;
  inFlight: boolean;
  /** Deadline of an active review-ready hold: the run finished, checks are settling. */
  heldUntil: string | null;
  /** The hold ended because Wallie started an automatic repair run. */
  repairing: boolean;
  /** The repair addresses automated-reviewer comments, with or without failed CI. */
  repairingComments: "only" | "with_ci" | null;
  readiness: ReviewEvidenceDelivery["evaluation"]["state"] | null;
};

/**
 * A linked pull request is worth surfacing as soon as it exists, but approval
 * does not merge or deploy. Once the pipeline is approved, SessionCompletionSummary
 * owns the top slot, so this banner yields to it and never doubles up.
 */
export function SessionPullRequestBanner({
  canOpenReview = false,
  delivery = null,
  onReviewOpened,
  publishingPullRequest = false,
  repositoryFullName = null,
  session,
  showEvidenceAnchor = false,
}: {
  /** The viewer may approve the held stage, so may open its review early. */
  canOpenReview?: boolean;
  delivery?: ReviewEvidenceDelivery | null;
  onReviewOpened?: () => void;
  publishingPullRequest?: boolean;
  repositoryFullName?: string | null;
  session: Pick<
    SessionReviewSession,
    "archivedAt" | "phaseStatus" | "pullRequests" | "currentArtifactId" | "id"
  >;
  showEvidenceAnchor?: boolean;
}) {
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  if (session.phaseStatus === "approved") return null;

  const codeDelivery = delivery?.requirements.deliveryMode === "code" ? delivery : null;
  const inFlight = session.phaseStatus === "in_progress" || session.phaseStatus === "rejected";
  const hold = codeDelivery?.reviewHold ?? null;
  const linked = session.pullRequests.filter((pr): pr is LinkedPullRequest =>
    Boolean(pr.pullRequestUrl),
  );
  // A held session always has a canonical PR; show it even before the
  // session's pull request list catches up.
  const pullRequests: LinkedPullRequest[] =
    linked.length === 0 && hold?.status === "held" && codeDelivery?.pr?.url
      ? [
          {
            id: "canonical",
            pullRequestNumber: codeDelivery.pr.number,
            pullRequestUrl: codeDelivery.pr.url,
          },
        ]
      : linked;
  if (pullRequests.length === 0) return null;

  const state: BannerState = {
    archived: Boolean(session.archivedAt),
    draft: codeDelivery?.pr?.draft === true,
    inFlight,
    heldUntil:
      session.phaseStatus === "in_progress" && !session.archivedAt && hold?.status === "held"
        ? hold.deadlineAt
        : null,
    repairing:
      session.phaseStatus === "in_progress" &&
      !session.archivedAt &&
      hold?.status === "released" &&
      hold.outcome === "repair_started",
    repairingComments: repairCommentScope(hold?.blockers ?? []),
    readiness: codeDelivery?.evaluation.state ?? null,
  };
  const heldArtifactId = state.heldUntil ? (session.currentArtifactId ?? null) : null;

  async function openReviewNow() {
    if (!heldArtifactId || opening) return;
    setOpening(true);
    setOpenError(null);
    try {
      const response = await fetch(`/api/sessions/${session.id}/review-hold`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ artifactId: heldArtifactId }),
      });
      if (response.ok) onReviewOpened?.();
      else
        setOpenError(
          response.status === 403
            ? "Only someone who can approve this stage can open it for review."
            : response.status === 409
              ? "This review is no longer waiting."
              : "Couldn’t open the review. Try again.",
        );
      if (response.status === 409) onReviewOpened?.();
    } catch {
      setOpenError("Couldn’t open the review. Try again.");
    } finally {
      setOpening(false);
    }
  }
  const note = bannerNote(state, publishingPullRequest);
  const location = bannerLocation(pullRequests, repositoryFullName);

  return (
    <section
      aria-label="Pull request"
      className="ui-sheet mb-4 px-3 py-2.5 sm:mb-5 sm:px-4 sm:py-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span
          aria-hidden="true"
          className={cn(
            "flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
            bannerTone(state),
          )}
        >
          <GitHubIcon className="h-4 w-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 text-sm font-semibold text-foreground" aria-live="polite">
              {bannerHeading(state)}
            </h2>
            {state.readiness && codeDelivery && !state.heldUntil && !state.repairing ? (
              <span
                className={cn(
                  "rounded-[4px] border px-2 py-0.5 text-xs font-medium",
                  readinessTone(state.readiness),
                )}
                role="status"
              >
                {readinessStateLabel(state.readiness)}
              </span>
            ) : null}
          </div>
          <p className="min-w-0 truncate text-xs text-muted">{location}</p>
          {note ? <p className="min-w-0 text-xs text-muted">{note}</p> : null}
          {openError ? (
            <p className="min-w-0 text-xs text-danger" role="alert">
              {openError}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pullRequests.map((pr, index) => (
            <a
              key={pr.id}
              className="ui-button min-h-11 gap-2 sm:min-h-9"
              href={pr.pullRequestUrl}
              target="_blank"
              rel="noreferrer"
            >
              Open {pullRequestName(pr, index, pullRequests.length)}
              <span aria-hidden="true">↗</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ))}
          {heldArtifactId && canOpenReview ? (
            <button
              aria-busy={opening}
              className="ui-button-secondary min-h-11 sm:min-h-9"
              disabled={opening}
              onClick={() => void openReviewNow()}
              type="button"
            >
              {opening ? "Opening review…" : "Open for review now"}
            </button>
          ) : null}
          {showEvidenceAnchor ? (
            <a
              className="inline-flex min-h-11 items-center text-accent hover:underline focus-visible:outline-accent sm:min-h-9"
              href="#review-evidence"
            >
              Delivery readiness
            </a>
          ) : null}
        </div>
      </div>
    </section>
  );
}

/** Whether a started repair's recorded blockers include automated-reviewer threads. */
function repairCommentScope(blockers: { code: string }[]): BannerState["repairingComments"] {
  if (!blockers.some((blocker) => blocker.code === "github_automated_review_thread_unaddressed"))
    return null;
  return blockers.some((blocker) => /_failed$/.test(blocker.code)) ? "with_ci" : "only";
}

function bannerHeading(state: BannerState): string {
  if (state.heldUntil) return "Waiting on CI checks";
  if (state.repairing && state.repairingComments === "only") return "Addressing reviewer comments";
  if (state.repairing && state.repairingComments === "with_ci")
    return "Fixing failing CI and reviewer comments";
  if (state.repairing) return "Fixing failing CI";
  if (state.inFlight || state.archived) return "Pull request linked";
  if (state.draft) return "Draft pull request";
  if (state.readiness) return state.readiness === "ready" ? "Pull request ready" : "Pull request";
  return "Pull request ready";
}

function bannerNote(state: BannerState, publishingPullRequest: boolean): string | null {
  if (state.heldUntil) {
    const deadline = formatClockTime(state.heldUntil);
    return deadline
      ? `Review opens when the pull request’s checks finish, or by ${deadline}.`
      : "Review opens when the pull request’s checks finish.";
  }
  if (state.repairing && state.repairingComments === "only")
    return "Automated reviewers left comments, so Wallie is rerunning this stage to address them. Review opens when the new version’s checks finish.";
  if (state.repairing && state.repairingComments === "with_ci")
    return "CI failed and automated reviewers left comments, so Wallie is rerunning this stage to fix them. Review opens when the new version’s checks finish.";
  if (state.repairing)
    return "CI failed, so Wallie is rerunning this stage to fix it. Review opens when the new version’s checks finish.";
  if (state.inFlight)
    return publishingPullRequest
      ? "Publishing updates…"
      : "Updates push here when this run finishes.";
  if (state.archived) return "This session was archived before completion.";
  if (state.draft) return "This pull request is a draft on GitHub.";
  return null;
}

function formatClockTime(value: string): string | null {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(time);
}

function bannerLocation(
  pullRequests: LinkedPullRequest[],
  repositoryFullName: string | null,
): string {
  return pullRequests
    .map((pr, index) => {
      const label = pr.pullRequestNumber ? `#${pr.pullRequestNumber}` : `pull request ${index + 1}`;
      return repositoryFullName ? `${repositoryFullName} ${label}` : label;
    })
    .join(" · ");
}

function pullRequestName(pr: LinkedPullRequest, index: number, total: number): string {
  if (pr.pullRequestNumber) return `PR #${pr.pullRequestNumber}`;
  return total === 1 ? "pull request" : `pull request ${index + 1}`;
}

function bannerTone(state: BannerState): string {
  if (state.heldUntil || state.repairing) return "bg-warning-soft text-warning";
  if (state.inFlight || state.archived) return "bg-accent-soft text-accent";
  if (state.draft) return "bg-warning-soft text-warning";
  if (state.readiness === "ready") return "bg-success-soft text-success";
  if (state.readiness === "blocked" || state.readiness === "checking")
    return "bg-warning-soft text-warning";
  return "bg-accent-soft text-accent";
}

function readinessTone(state: ReviewEvidenceDelivery["evaluation"]["state"]): string {
  if (state === "ready") return "border-success/30 bg-success-soft text-success";
  if (state === "blocked") return "border-danger/30 bg-danger-soft text-danger";
  if (state === "checking") return "border-warning/30 bg-warning-soft text-warning";
  if (state === "merged" || state === "closed")
    return "border-accent/20 bg-accent-soft text-accent";
  return "border-border bg-control-muted text-muted";
}

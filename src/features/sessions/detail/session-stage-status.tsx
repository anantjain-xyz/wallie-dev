"use client";

import { Wallie, type WallieMood } from "@/components/shared/wallie";
import type { SessionPhaseStatus } from "@/features/sessions/types";
import { executionStateLabel, usePublishedExecution } from "./execution-summary";
import { SessionStageFeedback } from "./session-stage-feedback";

/** Wallie's mood for a stage status label. Stages are data, so the mood follows run state only. */
export function stageStatusMood(label: string): WallieMood {
  switch (label) {
    case "Ready for your review":
      return "review";
    case "Run in progress":
    case "Publishing pull request…":
      return "working";
    case "Changes requested":
      return "thinking";
    case "Run failed":
    case "Run canceled":
    case "No recent activity":
    case "Run status unavailable":
      return "concerned";
    default:
      return "idle";
  }
}

/**
 * Lead a run-focused stage with what is happening and whether anyone needs to act.
 * Run timing, transport state and recovery controls stay on the run card below.
 */
export function SessionStageStatus({
  feedback,
  phaseStatus,
  sessionId,
  stageId,
  stageName,
  waitingForChecks = false,
}: {
  /** Quote the reviewer's latest feedback when changes were requested. */
  feedback?: { initialNow: string; refreshKey: string; stageSlug: string };
  phaseStatus: SessionPhaseStatus;
  sessionId: string;
  stageId: string;
  stageName: string;
  /** Review is held: the pull request is already open and its checks are still running. */
  waitingForChecks?: boolean;
}) {
  const { snapshot, unavailable } = usePublishedExecution(sessionId);
  const run = snapshot?.run?.stageId === stageId ? snapshot.run : null;
  const label = waitingForChecks
    ? "Waiting on CI checks"
    : unavailable && phaseStatus === "in_progress"
      ? "Run status unavailable"
      : executionStateLabel(phaseStatus, snapshot, stageId);
  const working = Boolean(run?.isActive && !snapshot?.stalled);
  const description = waitingForChecks
    ? "No action needed. The pull request is open, and review opens when its checks finish."
    : label === "Publishing pull request…"
      ? "Code checkpoint saved. Wallie is pushing the branch and creating the pull request."
      : working
        ? run?.status === "queued"
          ? "No action needed. The worker hasn’t started this run yet."
          : `No action needed. The ${stageName} artifact will appear here when the run finishes.`
        : label === "Changes requested"
          ? "Check the latest run and feedback for the next step."
          : "Follow the latest run for execution details and recovery actions.";
  return (
    <section
      aria-label="Stage status"
      className="ui-sheet flex min-w-0 items-start gap-3 px-4 py-3"
    >
      <Wallie mood={stageStatusMood(label)} className="-my-1 h-12 w-[52px] shrink-0 text-accent" />
      <div className="min-w-0 flex-1">
        <p className="text-base font-semibold text-foreground" role="status">
          {stageName} · {label}
        </p>
        <p className="mt-1 type-body text-muted">{description}</p>
        {feedback && phaseStatus === "rejected" ? (
          <SessionStageFeedback {...feedback} sessionId={sessionId} stageName={stageName} />
        ) : null}
      </div>
    </section>
  );
}

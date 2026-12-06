"use client";

import type { SessionPhaseStatus } from "@/features/sessions/types";
import { executionStateLabel, usePublishedExecution } from "./execution-summary";
import { SessionStageFeedback } from "./session-stage-feedback";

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
}: {
  /** Quote the reviewer's latest feedback when changes were requested. */
  feedback?: { initialNow: string; refreshKey: string; stageSlug: string };
  phaseStatus: SessionPhaseStatus;
  sessionId: string;
  stageId: string;
  stageName: string;
}) {
  const { snapshot, unavailable } = usePublishedExecution(sessionId);
  const run = snapshot?.run?.stageId === stageId ? snapshot.run : null;
  const label =
    unavailable && phaseStatus === "in_progress"
      ? "Run status unavailable"
      : executionStateLabel(phaseStatus, snapshot, stageId);
  const working = Boolean(run?.isActive && !snapshot?.stalled);
  const description =
    label === "Publishing pull request…"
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
      className="min-w-0 rounded-[6px] border border-border bg-sheet px-4 py-3"
    >
      <p className="text-base font-semibold text-foreground" role="status">
        {stageName} · {label}
      </p>
      <p className="mt-1 type-body text-muted">{description}</p>
      {feedback && phaseStatus === "rejected" ? (
        <SessionStageFeedback {...feedback} sessionId={sessionId} stageName={stageName} />
      ) : null}
    </section>
  );
}

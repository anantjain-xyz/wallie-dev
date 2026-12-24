"use client";

import { ButtonAnchor } from "@/components/ui/button";
import { useChangeMotion } from "@/components/ui/use-change-motion";
import { LiveConnectionNotice } from "@/features/wallie/live-connection-notice";
import { TimeDisplay } from "@/components/shared/time-display";
import type { SessionPhaseStatus } from "@/features/sessions/types";
import { executionStateLabel, usePublishedExecution } from "./execution-summary";

export function SessionExecutionSummary({
  sessionId,
  stageId,
  stageName,
  phaseStatus,
  archivedAt,
  initialNow,
}: {
  sessionId: string;
  stageId: string;
  stageName: string;
  phaseStatus: SessionPhaseStatus;
  archivedAt: string | null;
  initialNow: string;
}) {
  const { snapshot, unavailable } = usePublishedExecution(sessionId);
  const title =
    unavailable && phaseStatus === "in_progress"
      ? "Run status unavailable"
      : executionStateLabel(phaseStatus, snapshot, stageId);
  const motionRef = useChangeMotion<HTMLElement>(
    !snapshot && !unavailable && phaseStatus === "in_progress"
      ? null
      : `${sessionId}:${stageId}:${phaseStatus}:${title}:${Boolean(archivedAt)}`,
  );
  if (archivedAt || phaseStatus === "approved") return null;
  const run = snapshot?.run?.stageId === stageId ? snapshot.run : null;
  const description =
    phaseStatus === "awaiting_review"
      ? "Review the artifact below to approve it or request changes."
      : phaseStatus === "rejected" && !run?.isActive
        ? "Check the latest run and feedback for the next step."
        : run?.status === "queued"
          ? "The worker has not started this run yet."
          : run?.status === "success"
            ? "Code checkpoint saved. Wallie is pushing the branch and creating the pull request."
            : run?.isActive && snapshot?.activity
              ? snapshot.activity
              : "Follow the latest run for execution details and recovery actions.";
  return (
    <section
      ref={motionRef}
      aria-label="Current execution"
      className="mb-4 rounded-content border border-border bg-sheet px-4 py-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground" role="status">
            {stageName} · {title}
          </p>
          <p className="mt-1 text-sm text-muted">{description}</p>
        </div>
        <ButtonAnchor className="ui-button shrink-0" href="#session-runs-heading">
          View run history
        </ButtonAnchor>
      </div>
      {run?.isActive ? (
        <p className="mt-2 text-xs text-muted">
          {run.status === "queued" ? "Queued for " : "Elapsed "}
          <TimeDisplay
            active
            variant="elapsed"
            initialNow={initialNow}
            value={run.startedAt ?? run.createdAt}
          />
        </p>
      ) : null}
      {run?.isActive && run.lastActivityAt ? (
        <p className="mt-2 text-xs text-muted">
          Last activity{" "}
          <TimeDisplay
            active
            variant="relative"
            initialNow={initialNow}
            value={run.lastActivityAt}
          />
        </p>
      ) : null}
      {snapshot ? (
        <LiveConnectionNotice state={snapshot.connection} onRetry={snapshot.retryConnection} />
      ) : null}
    </section>
  );
}

"use client";

import { useEffect, useRef } from "react";

import { CheckIcon } from "@/components/shared/icons/check-icon";
import type { SessionReviewPipeline, SessionReviewSession } from "@/features/sessions/detail/data";
import type { SessionPhaseStatus } from "@/features/sessions/types";
import { isWallieRunActiveStatus } from "@/features/wallie/utils";
import { cn } from "@/lib/utils";
import type { StageExecution } from "./stage-execution";

export type StageTimelineStatus =
  | "completed"
  | "current"
  | "queued"
  | "starting"
  | "waiting"
  | "upcoming"
  | "failed"
  | "not_running"
  | "unapproved";

export type StageTimelineEntry = {
  phaseStatus: SessionPhaseStatus | null;
  runStopped?: boolean;
  stage: SessionReviewPipeline["stages"][number];
  status: StageTimelineStatus;
};

function stageIndex(pipeline: SessionReviewPipeline, stageId: string): number {
  return pipeline.stages.findIndex((stage) => stage.id === stageId);
}

export function buildStageTimeline(
  session: SessionReviewSession,
  options?: {
    failedStageSlug?: string | null;
    currentRun?: StageExecution | null;
    queuedStageId?: string;
  },
): StageTimelineEntry[] {
  const completedStageIds = new Set(
    session.phaseCompletions
      .filter((completion) => completion.stageId && completion.completedAt)
      .map((completion) => completion.stageId),
  );
  const completedLegacySlugs = new Set(
    session.phaseCompletions
      .filter((completion) => !completion.stageId && completion.completedAt)
      .map((completion) => completion.stageSlug),
  );
  const currentIdx = stageIndex(session.pipeline, session.currentStageId);
  const failedStageSlug = options?.failedStageSlug ?? null;

  return session.pipeline.stages.map((stage, idx) => {
    // Live ordering can revisit an approved stage. Its active state takes
    // precedence over a completion recorded on a previous visit.
    if (idx === currentIdx) {
      if (session.phaseStatus === "approved") {
        return { phaseStatus: null, stage, status: "completed" as const };
      }
      if (session.phaseStatus === "awaiting_review") {
        return { phaseStatus: session.phaseStatus, stage, status: "current" as const };
      }
      const run = options?.currentRun?.stageId === stage.id ? options.currentRun : null;
      if (!run && options?.queuedStageId === stage.id) {
        return { phaseStatus: session.phaseStatus, stage, status: "queued" as const };
      }
      // Review readiness is authoritative. Otherwise an active rerun supersedes
      // rejection and any failure left over from the previous attempt.
      if (!session.archivedAt && run) {
        if (isWallieRunActiveStatus(run.status)) {
          return {
            phaseStatus: session.phaseStatus,
            stage,
            status:
              run.status === "queued"
                ? ("queued" as const)
                : run.status === "started"
                  ? ("starting" as const)
                  : ("current" as const),
          };
        }
        const terminalIsCurrent =
          session.phaseStatus !== "in_progress" ||
          Date.parse(run.updatedAt) >= Date.parse(session.updatedAt);
        if (run.status === "error" && terminalIsCurrent) {
          return { phaseStatus: session.phaseStatus, stage, status: "failed" as const };
        }
        if (run.status === "canceled" && terminalIsCurrent) {
          return {
            phaseStatus: session.phaseStatus,
            runStopped: true,
            stage,
            status: "not_running" as const,
          };
        }
      }
      if (!run && failedStageSlug === stage.slug) {
        return { phaseStatus: session.phaseStatus, stage, status: "failed" as const };
      }
      return {
        phaseStatus: session.phaseStatus,
        stage,
        status:
          session.phaseStatus === "rejected"
            ? session.archivedAt
              ? ("not_running" as const)
              : ("waiting" as const)
            : ("current" as const),
      };
    }

    if (completedStageIds.has(stage.id) || completedLegacySlugs.has(stage.slug)) {
      return { phaseStatus: null, stage, status: "completed" as const };
    }
    if (failedStageSlug === stage.slug) {
      return { phaseStatus: null, stage, status: "failed" as const };
    }
    return {
      phaseStatus: null,
      stage,
      status:
        session.phaseStatus === "approved" || idx < currentIdx
          ? ("unapproved" as const)
          : ("upcoming" as const),
    };
  });
}

export function centerStageTimelineSelection(
  rail: HTMLOListElement,
  selectedButton: HTMLButtonElement,
) {
  if (rail.scrollWidth <= rail.clientWidth) return;

  rail.scrollTo?.({
    behavior: "auto",
    left: Math.max(
      0,
      selectedButton.offsetLeft - (rail.clientWidth - selectedButton.offsetWidth) / 2,
    ),
  });
}

export function stageTimelineLabel(entry: StageTimelineEntry): string {
  switch (entry.status) {
    case "completed":
      return "Completed";
    case "queued":
      return "Queued";
    case "starting":
      return "Starting";
    case "waiting":
      // Only a rejected current stage without a known rerun is "waiting".
      return "Changes requested";
    case "failed":
      return "Failed";
    case "not_running":
      return entry.runStopped ? "Run stopped" : "Not running";
    case "unapproved":
      return "Not approved";
    case "upcoming":
      return "Upcoming";
    case "current":
      return entry.phaseStatus === "awaiting_review" ? "Awaiting review" : "In progress";
  }
}

type StageTimelineProps = {
  archived?: boolean;
  onSelect: (stageSlug: string) => void;
  selectionDisabled?: boolean;
  selectedStageSlug: string;
  timeline: StageTimelineEntry[];
};

export function StageTimeline({
  archived = false,
  onSelect,
  selectionDisabled = false,
  selectedStageSlug,
  timeline,
}: StageTimelineProps) {
  const railRef = useRef<HTMLOListElement>(null);
  const buttonRefs = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => {
    const rail = railRef.current;
    const selectedButton = buttonRefs.current.get(selectedStageSlug);
    if (rail && selectedButton) centerStageTimelineSelection(rail, selectedButton);
  }, [selectedStageSlug]);

  return (
    <nav aria-label="Pipeline stages" className="min-w-0 flex-1 py-0.5">
      <ol
        className="relative flex items-center gap-1 overflow-x-auto py-0.5 focus-visible:outline-accent"
        ref={railRef}
        tabIndex={selectionDisabled ? 0 : undefined}
      >
        {timeline.map((entry, index) => {
          const isSelected = entry.stage.slug === selectedStageSlug;
          const label =
            archived && entry.phaseStatus !== null && entry.status === "current"
              ? "Archived"
              : stageTimelineLabel(entry);
          const isCurrent = !archived && entry.phaseStatus !== null && entry.status !== "completed";
          return (
            <li key={entry.stage.id} className="flex shrink-0 items-center gap-1.5">
              <button
                ref={(node) => {
                  if (node) {
                    buttonRefs.current.set(entry.stage.slug, node);
                  } else {
                    buttonRefs.current.delete(entry.stage.slug);
                  }
                }}
                type="button"
                disabled={selectionDisabled}
                onClick={() => onSelect(entry.stage.slug)}
                className={cn(
                  "flex min-h-11 min-w-11 max-w-52 items-center gap-1.5 rounded-[6px] px-2 py-1 text-left text-xs font-medium leading-tight transition-colors focus-visible:outline-accent focus-visible:outline-offset-[-2px] motion-reduce:transition-none sm:gap-2 sm:px-3",
                  isSelected && !archived
                    ? "bg-accent-soft text-accent forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]"
                    : isSelected
                      ? "bg-control-muted text-muted forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]"
                      : "text-muted enabled:hover:bg-control-muted enabled:hover:text-foreground",
                )}
                aria-label={`${entry.stage.name}: ${label}`}
                aria-current={isCurrent ? "step" : undefined}
                aria-pressed={isSelected}
              >
                <StageMarker current={isCurrent} entry={entry} index={index} />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="block text-foreground">{entry.stage.name}</span>
                  <span className="block text-xs font-normal">{label}</span>
                </span>
              </button>
              {index < timeline.length - 1 ? (
                <span aria-hidden="true" className="hidden h-px w-3 bg-border sm:block" />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function StageMarker({
  current,
  entry,
  index,
}: {
  current: boolean;
  entry: StageTimelineEntry;
  index: number;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "hidden h-5 w-5 shrink-0 items-center justify-center rounded-full border text-xs sm:flex",
        entry.status === "completed"
          ? "border-success/30 bg-success-soft text-success"
          : entry.status === "failed"
            ? "border-danger/30 bg-danger-soft text-danger"
            : entry.status === "not_running"
              ? "border-warning/30 bg-warning-soft text-warning"
              : current
                ? "border-accent bg-accent-soft text-accent"
                : "border-border text-muted",
      )}
    >
      {entry.status === "completed" ? (
        <CheckIcon className="h-3.5 w-3.5" />
      ) : entry.status === "failed" || entry.status === "not_running" ? (
        "!"
      ) : (
        index + 1
      )}
    </span>
  );
}

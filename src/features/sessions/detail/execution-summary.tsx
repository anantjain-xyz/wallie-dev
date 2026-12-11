"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { RealtimeRecoveryProvider } from "@/features/wallie/realtime-recovery-context";
import type { SessionPhaseStatus } from "@/features/sessions/types";
import type { WallieRun } from "@/features/wallie/types";
import { newerStageExecution, type StageExecution } from "./stage-execution";
import {
  currentOperationLabel,
  isRunActivityStalled,
  lastActivityTimestamp,
  type WallieRealtimeConnectionState,
} from "@/features/wallie/activity-summary";

export type ExecutionSnapshot = {
  sessionId: string;
  run: Pick<
    WallieRun,
    | "id"
    | "stageId"
    | "status"
    | "createdAt"
    | "startedAt"
    | "lastActivityAt"
    | "updatedAt"
    | "isActive"
  > | null;
  connection: WallieRealtimeConnectionState;
  stalled: boolean;
  retryConnection?: () => void;
  activity?: string;
};
type PublishedExecution = ExecutionSnapshot | { unavailable: true } | null;
const SnapshotContext = createContext<PublishedExecution>(null);
const PublishContext = createContext<((snapshot: PublishedExecution) => void) | null>(null);
type RetainedExecution = { sessionId: string; run: StageExecution } | null;
const RunContext = createContext<RetainedExecution>(null);

/** Read the existing history feed, retaining initial execution while activity loads. */
export function useStageExecution(sessionId: string, initialRun: StageExecution | null) {
  const published = useContext(RunContext);
  const liveRun = published?.sessionId === sessionId ? published.run : null;
  return newerStageExecution(initialRun, liveRun);
}

export function SessionExecutionProvider({ children }: { children: ReactNode }) {
  const [{ snapshot, latest }, setExecution] = useState<{
    snapshot: PublishedExecution;
    latest: RetainedExecution;
  }>({ snapshot: null, latest: null });
  const publish = useCallback((snapshot: PublishedExecution) => {
    setExecution((current) => ({
      snapshot,
      latest:
        snapshot && "sessionId" in snapshot && snapshot.run
          ? {
              sessionId: snapshot.sessionId,
              run: newerStageExecution(
                current.latest?.sessionId === snapshot.sessionId ? current.latest.run : null,
                snapshot.run,
              )!,
            }
          : current.latest,
    }));
  }, []);
  return (
    <RealtimeRecoveryProvider>
      <PublishContext value={publish}>
        <RunContext value={latest}>
          <SnapshotContext value={snapshot}>{children}</SnapshotContext>
        </RunContext>
      </PublishContext>
    </RealtimeRecoveryProvider>
  );
}

export function usePublishExecutionUnavailable() {
  const publish = useContext(PublishContext);
  useEffect(() => {
    publish?.({ unavailable: true });
    return () => publish?.(null);
  }, [publish]);
}

/** Publish the existing live history state; no extra queries or subscriptions. */
export function usePublishExecution({
  sessionId,
  run,
  connection,
  nowMs,
  stallTimeoutMs,
  retryConnection,
}: {
  sessionId: string;
  run: WallieRun | undefined;
  connection: WallieRealtimeConnectionState;
  nowMs: number;
  stallTimeoutMs: number;
  retryConnection?: () => void;
}) {
  const publish = useContext(PublishContext);
  const stalled = run ? isRunActivityStalled({ ...run, nowMs, stallTimeoutMs }) : false;
  useEffect(() => {
    publish?.({
      sessionId,
      run: run
        ? {
            id: run.id,
            stageId: run.stageId,
            status: run.status,
            createdAt: run.createdAt,
            startedAt: run.startedAt,
            lastActivityAt: lastActivityTimestamp(run),
            updatedAt: run.updatedAt,
            isActive: run.isActive,
          }
        : null,
      connection,
      retryConnection,
      stalled,
      activity: run ? currentOperationLabel({ run, stalled }) : undefined,
    });
  }, [publish, sessionId, run, connection, stalled, retryConnection]);
  useEffect(() => () => publish?.(null), [publish, sessionId]);
}

export function executionStateLabel(
  phaseStatus: SessionPhaseStatus,
  snapshot: ExecutionSnapshot | null,
  stageId: string,
) {
  if (phaseStatus === "awaiting_review") return "Ready for your review";
  if (phaseStatus === "approved") return "Stage approved";
  const run = snapshot?.run?.stageId === stageId ? snapshot.run : null;
  if (run?.status === "canceled") return "Run canceled";
  if (phaseStatus === "rejected" && !run?.isActive)
    return run?.status === "error" ? "Run failed" : "Changes requested";
  if (!snapshot) return "Loading run status…";
  if (!run) return "Waiting for a run";
  if (run.status === "queued") return "Queued";
  // The agent run is durably complete; the worker is publishing the canonical
  // branch and pull request before the session becomes reviewable.
  if (run.status === "success") return "Publishing pull request…";
  if (!run.isActive) return "Waiting for the stage to update";
  if (snapshot.stalled) return "No recent activity";
  if (run.status === "started") return "Starting the run";
  return "Run in progress";
}

/** The published execution for this session, if the activity panel has reported one. */
export function usePublishedExecution(sessionId: string) {
  const published = useContext(SnapshotContext);
  return {
    snapshot:
      published && "sessionId" in published && published.sessionId === sessionId ? published : null,
    unavailable: published !== null && "unavailable" in published,
  };
}

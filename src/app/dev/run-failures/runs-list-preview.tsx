import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import { RunsList } from "@/features/wallie/runs-list";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const now = "2026-11-08T14:30:00.000Z";
const run = (
  n: number,
  sessionTitle: string,
  state: "stale" | "recent",
  lastActivityAt: string,
  thresholdMs: number,
): WorkspaceRunCatalogItem => ({
  id: `00000000-0000-4000-8000-00000000001${n}`,
  factoryId: workspaceId,
  sessionId: `00000000-0000-4000-8000-00000000002${n}`,
  sessionNumber: 40 + n,
  sessionTitle,
  sessionRunHref: "/dev/run-failures",
  attemptCount: 1,
  stageOrdinal: 1,
  newerRunId: null,
  stageId: "00000000-0000-4000-8000-000000000005",
  stageName: "Build",
  modelProvider: "codex",
  modelName: "gpt-5.5",
  status: "running",
  interrupted: false,
  failure: null,
  createdAt: "2026-11-08T13:50:00.000Z",
  startedAt: "2026-11-08T13:51:00.000Z",
  finishedAt: null,
  lastActivityAt,
  usage: {
    inputTokens: null,
    outputTokens: null,
    totalCostUsd: null,
    tokenProvenance: "unavailable",
    costProvenance: "unavailable",
    finalized: false,
  },
  transcript: { expiredAt: null, hasEvents: true, captureEnded: false, captureInterrupted: false },
  recovery: {
    metadataAvailable: true,
    queue: { state: "current", status: "running", attemptCount: 1, scheduledAt: null },
    publication: null,
    sourceRecoveryRequired: false,
    retryCheckpointAvailable: false,
    activity: { state, observedAt: lastActivityAt, thresholdMs },
    worker: {
      state: "execution_started",
      deadlineAt: null,
      dispatchedAt: null,
      executionStartedAt: null,
    },
  },
});

/** Two factories with different stall limits, both quiet for a while. */
export function RunsListPreview() {
  const runs = [
    run(1, "Long build with a 30 minute limit", "recent", "2026-11-08T14:12:00.000Z", 1_800_000),
    run(2, "Quick fix with a 15 minute limit", "stale", "2026-11-08T14:10:00.000Z", 900_000),
  ];
  return (
    <RunsList
      initialNow={now}
      data={{
        workspaceId,
        workspaceSlug: "proof",
        query: {},
        inFlight: {
          kind: "ready",
          runs,
          truncated: { queued: false, started: false, running: false },
        },
        state: { kind: "ready", page: { runs, nextCursor: null } },
      }}
    />
  );
}

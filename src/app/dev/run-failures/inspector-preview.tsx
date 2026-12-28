import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import { RunInspector } from "@/features/wallie/run-inspector";
import type { RunInspectorRoutingDecision } from "@/features/wallie/run-inspector-data";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const runId = "aabc2336-e8ee-47d9-a502-579ce2a7b529";
const revisionId = "00000000-0000-4000-8000-000000000004";
const digest = "b8080abe9a484937ef51f62aa5a4c22a33523c885ca447cedb7dc3cf21d7da1e";
const now = "2026-11-08T14:30:38.000Z";
const run: WorkspaceRunCatalogItem = {
  id: runId,
  factoryId: workspaceId,
  sessionId: "00000000-0000-4000-8000-000000000003",
  sessionNumber: 42,
  sessionTitle: "Build and review workspace",
  sessionRunHref: "/dev/run-failures",
  attemptCount: 1,
  stageOrdinal: 1,
  newerRunId: null,
  stageId: "00000000-0000-4000-8000-000000000005",
  stageName: "Build",
  modelProvider: "codex",
  modelName: "gpt-5.5",
  status: "success",
  interrupted: false,
  failure: null,
  createdAt: "2026-11-08T14:00:00.000Z",
  startedAt: "2026-11-08T14:00:00.000Z",
  finishedAt: now,
  lastActivityAt: now,
  usage: {
    inputTokens: null,
    outputTokens: null,
    totalCostUsd: null,
    tokenProvenance: "unavailable",
    costProvenance: "unavailable",
    finalized: true,
  },
  transcript: { expiredAt: null, hasEvents: false, captureEnded: true, captureInterrupted: false },
  recovery: {
    metadataAvailable: true,
    queue: { state: "current", status: "success", attemptCount: 1, scheduledAt: null },
    publication: null,
    sourceRecoveryRequired: false,
    retryCheckpointAvailable: false,
    activity: { state: "unknown", observedAt: now, thresholdMs: 900_000 },
    worker: { state: "unobserved", deadlineAt: null, dispatchedAt: null, executionStartedAt: null },
  },
};

const requiredInputKeys = [
  "session/title",
  "session/prompt",
  `feedback/ci-repair/${runId}`,
  `predecessor/${run.stageId}/plan/${revisionId}/${run.sessionId}/2`,
  `repository/${workspaceId}/${"c".repeat(40)}`,
];

const escalatedRouting: RunInspectorRoutingDecision = {
  kind: "recorded",
  receipt: {
    factoryId: workspaceId,
    canManageFactory: false,
    taskClassName: "Repository maintenance",
    benchmarkEvidence: null,
    decision: {
      version: 1,
      mode: "shadow",
      policyRevisionId: revisionId,
      policyDigest: digest,
      taskClassSlug: "maintenance",
      taskClassId: null,
      ruleId: null,
      initialReason: null,
      disposition: "escalated",
      reason: "no_rule",
      source: null,
      configuration: null,
      benchmarkCandidateKey: null,
    },
  },
};

const baselineConfiguration = {
  modelKey: "openai/gpt-5.5",
  harness: "codex" as const,
  workerRuntime: "node" as const,
  agentId: runId,
  definitionRevisionId: revisionId,
  qualificationId: workspaceId,
  experimentId: run.sessionId,
};
/** A canary's baseline group: the decision stays in shadow mode, and the run used earlier routing. */
const canaryBaselineRouting: RunInspectorRoutingDecision = {
  kind: "recorded",
  receipt: {
    factoryId: workspaceId,
    canManageFactory: false,
    taskClassName: "Repository maintenance",
    benchmarkEvidence: null,
    decision: {
      version: 1,
      mode: "shadow",
      policyRevisionId: revisionId,
      policyDigest: digest,
      taskClassSlug: "maintenance",
      taskClassId: workspaceId,
      ruleId: runId,
      initialReason: null,
      disposition: "selected",
      reason: "qualified",
      source: "primary",
      configuration: { ...baselineConfiguration, modelKey: "openai/gpt-5.5-mini" },
      benchmarkCandidateKey: digest,
    },
  },
  canaryBaselineConfiguration: baselineConfiguration,
};

/** Recorded configuration without workspace credentials or an agent run. */
export function InspectorPreview({ canaryBaseline = false }: { canaryBaseline?: boolean }) {
  return (
    <RunInspector
      artifact={{ kind: "none" }}
      executionProfile={{
        kind: "recorded",
        profile: {
          provider: "codex",
          model: run.modelName,
          effort: "high",
          maxTurns: null,
          sandboxProvider: "e2b",
          sandboxConnectionRevision: revisionId,
          workerRuntime: "node",
          definitionRevisionId: revisionId,
          factoryId: workspaceId,
          agentId: runId,
          promptRevisionId: revisionId,
          invokingMemberId: workspaceId,
          triggeredByMemberId: workspaceId,
          authority: { kind: "human", memberId: workspaceId },
        },
      }}
      routingDecision={canaryBaseline ? canaryBaselineRouting : escalatedRouting}
      frozenContext={{
        kind: "recorded",
        repairReason: "review_comments",
        context: {
          factoryId: workspaceId,
          canManage: false,
          originRunId: null,
          manifestSha256: digest,
          createdAt: run.createdAt,
          manifest: {
            version: 2,
            required: requiredInputKeys.map((key) => ({ key, sha256: digest, utf8Bytes: 128 })),
            documents: [],
            memories: [],
            conversation: { messages: [], olderOmitted: 0, throughSequence: 0 },
            budget: {
              usedUtf8Bytes: requiredInputKeys.length * 128,
              estimatedTokens: requiredInputKeys.length * 128,
              maxUtf8Bytes: 8192,
              maxEstimatedTokens: 8192,
            },
          },
        },
      }}
      skills={{
        kind: "recorded",
        revisions: [
          {
            skillId: run.stageId!,
            revisionId,
            contentSha256: digest,
            name: "Review validation evidence",
            version: 3,
            sourceKind: "repository",
          },
        ],
      }}
      names={{
        agents: { [runId]: "Build agent" },
        members: { [workspaceId]: "Build operator" },
        principals: {},
        promptRevisionNumber: 3,
      }}
      initialNow={now}
      run={run}
      transcript={<p className="type-secondary text-muted">No transcript was recorded.</p>}
      workspaceId={workspaceId}
      workspaceSlug="proof"
    />
  );
}

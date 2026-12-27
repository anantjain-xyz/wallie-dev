import { createHash } from "node:crypto";

import { untrustedPromptValue, verifyPromptBoundary } from "@/lib/pipeline/prompt-safety";

import type { WorkflowOccurrencePin } from "./deterministic-command";

export const foremanId = (suffix: number) =>
  `c1000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;

export const foremanPin: WorkflowOccurrencePin = {
  p_root_session_id: foremanId(1),
  p_workspace_id: foremanId(2),
  p_factory_id: foremanId(3),
  p_ownership_token: foremanId(4),
  p_expected_generation: 7,
  occurrenceId: foremanId(5),
  nodeId: "route",
  workflowDigest: "a".repeat(64),
};

const promptMd = "Inspect and route the scoped Factory work.";

/** The ticket the database issues for one foreman attempt at `foremanPin`. */
export function foremanTicket(agent: {
  agentProvider: string;
  model: string;
  encryptedCredential: string;
}) {
  return {
    ...agent,
    status: "issued",
    foremanRunId: foremanId(6),
    issueId: foremanId(7),
    rootSessionId: foremanPin.p_root_session_id,
    workspaceId: foremanPin.p_workspace_id,
    factoryId: foremanPin.p_factory_id,
    routeOccurrenceId: foremanPin.occurrenceId,
    routeNodeId: foremanPin.nodeId,
    workflowDigest: foremanPin.workflowDigest,
    executionGeneration: foremanPin.p_expected_generation,
    promptRevisionId: foremanId(8),
    promptSha256: createHash("sha256").update(promptMd).digest("hex"),
    promptMd,
    reservedTokens: 6000,
    reservedCostUsd: 0.2,
    maxInputBytes: 49_152,
    maxOutputTokens: 4096,
    deadlineAt: "2099-01-01T00:00:00+00:00",
    parentSessionId: foremanId(1),
    sourceCheckpointRunId: null,
    title: "Frozen task",
    taskPromptMd: "Summarize the exact child progress.",
    allowedDestinationIds: ["child-task"],
    offeredChildren: [] as {
      childRef: string;
      childSessionId: string;
      targetOccurrenceId: string;
      phaseStatus: string;
    }[],
  };
}

/** The two messages the runtime sends for that ticket. */
export function foremanMessages(issue: ReturnType<typeof foremanTicket>) {
  const context = JSON.stringify({
    destinations: issue.allowedDestinationIds,
    children: issue.offeredChildren.map(({ childRef, phaseStatus }) => ({
      ref: childRef,
      progress: phaseStatus,
    })),
  });
  const user = [
    untrustedPromptValue("session.title", issue.title),
    untrustedPromptValue("session.prompt", issue.taskPromptMd),
    untrustedPromptValue("foreman.context", context),
  ];
  return [
    { role: "system" as const, content: `Return a JSON foreman plan.\n\n${issue.promptMd}` },
    { role: "user" as const, content: user.map(verifyPromptBoundary).join("\n\n") },
  ];
}

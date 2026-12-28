import type { WorkflowOccurrencePin } from "./deterministic-command";

export const pin: WorkflowOccurrencePin = {
  p_workspace_id: "workspace-1",
  p_factory_id: "factory-1",
  p_root_session_id: "root-1",
  p_expected_generation: 2,
  p_ownership_token: "owner-token",
  occurrenceId: "route-occurrence-1",
  nodeId: "route",
  workflowDigest: "a".repeat(64),
};
export const identity = {
  foremanRunId: "foreman-1",
  workspaceId: pin.p_workspace_id,
  factoryId: pin.p_factory_id,
  rootSessionId: pin.p_root_session_id,
  routeOccurrenceId: pin.occurrenceId,
  nodeId: pin.nodeId,
  workflowDigest: pin.workflowDigest,
  generation: pin.p_expected_generation,
};

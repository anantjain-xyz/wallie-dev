/**
 * Links to sections of per-factory pages. Kept apart from `routes.ts`, which
 * the app shell loads on every page, so only the pages and callers that need
 * these anchors carry them.
 */
import { workspaceConnectorsPath, workspacePoliciesPath } from "@/lib/routes";

/** Section anchors on Factory → Policies. The page renders these ids; links use the helpers below. */
export const FACTORY_POLICIES_ANCHORS = {
  "execution-policy": "execution-policy",
  "delivery-policy": "delivery-policy",
  "review-ready-hold": "review-ready-hold",
  "merge-on-approval": "merge-on-approval",
  "run-retention": "run-retention",
} as const;

export type FactoryPoliciesSection = keyof typeof FACTORY_POLICIES_ANCHORS;

/** One section of one factory's Policies page. */
export function factoryPoliciesSectionPath(
  workspaceSlug: string,
  factoryId: string,
  section: FactoryPoliciesSection,
) {
  return `${workspacePoliciesPath(workspaceSlug, { factory: factoryId })}#${FACTORY_POLICIES_ANCHORS[section]}`;
}

/** One factory's run retention limits, on its Policies page. */
export function factoryRunRetentionPath(workspaceSlug: string, factoryId: string) {
  return factoryPoliciesSectionPath(workspaceSlug, factoryId, "run-retention");
}

/** One factory's delivery policy, on its Policies page. */
export function factoryDeliveryPolicyPath(workspaceSlug: string, factoryId: string) {
  return factoryPoliciesSectionPath(workspaceSlug, factoryId, "delivery-policy");
}

/** Anchor of the Linear stage routing section on Factory → Connectors. */
export const FACTORY_LINEAR_STAGE_ROUTING_ANCHOR = "linear-stage-routing";

/** One factory's Linear stage routing (rework and landing stages), on its Connectors page. */
export function factoryLinearStageRoutingPath(workspaceSlug: string, factoryId: string) {
  return `${workspaceConnectorsPath(workspaceSlug, { factory: factoryId })}#${FACTORY_LINEAR_STAGE_ROUTING_ANCHOR}`;
}

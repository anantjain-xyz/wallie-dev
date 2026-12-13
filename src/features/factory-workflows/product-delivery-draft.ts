import type { EditorDiagnostic } from "@/features/factory-definition/editor-requests";
import type { WorkflowEditorCatalog } from "@/lib/factory-workflows/authoring-contracts";
import {
  draftProductDeliveryTemplate,
  workflowCodeTemplateDefaultAttempts,
} from "@/lib/factory-workflows/workflow-templates";

import { defaultDelegationPolicy, type WorkflowGraphDraft } from "./editor-graph";

export function productDeliveryDraft(choices: WorkflowEditorCatalog) {
  const source = choices.templateSource;
  return draftProductDeliveryTemplate({
    grant: choices.grant ?? undefined,
    budget: {
      ...defaultDelegationPolicy,
      maxAttempts: workflowCodeTemplateDefaultAttempts["product-delivery"],
    },
    finalApprovers: {
      anyoneCanApprove: source?.anyoneCanApprove ?? true,
      memberIds: source?.approverMemberIds ?? [],
    },
  });
}

export function productDeliveryGraphBlockers(
  graph: WorkflowGraphDraft,
  { prompts, profiles, templateSource }: WorkflowEditorCatalog,
) {
  const issues: EditorDiagnostic[] = [];
  const add = (path: EditorDiagnostic["path"], message: string) => issues.push({ path, message });
  const grants = new Set(graph.grants.map(({ id }) => id));
  const promptIds = new Set(prompts.map(({ id }) => id));

  const scope = graph.nodes.find(({ id }) => id === graph.entryNodeId);
  const nextSteps = new Set(
    graph.edges
      .filter(({ from, kind }) => from === graph.entryNodeId && kind === "next")
      .map(({ to }) => to),
  );
  const routes = graph.nodes.filter(({ id, kind }) => kind === "route" && nextSteps.has(id));
  if (scope?.kind !== "human-gate" || !routes.length) {
    add(["entryNodeId"], "Start with a human scope approval followed by a Foreman route.");
  } else if (templateSource?.canDraftProductScope) {
    const expected = new Set(templateSource.approverMemberIds);
    const actual = new Set(scope.approverMemberIds);
    if (
      scope.anyoneCanApprove !== templateSource.anyoneCanApprove ||
      expected.size !== actual.size ||
      [...expected].some((id) => !actual.has(id))
    ) {
      add(
        ["nodes", graph.nodes.indexOf(scope), "anyoneCanApprove"],
        "Match the scope approval to the specification stage’s approvers.",
      );
    }
  }

  graph.nodes.forEach((node, index) => {
    if (node.kind === "agent" || node.kind === "route") {
      if (node.grantId && !grants.has(node.grantId)) {
        add(["nodes", index, "grantId"], `Choose a declared execution grant for ${node.id}.`);
      }
      if (!node.agentPromptRevisionId) {
        add(["nodes", index, "agentPromptRevisionId"], `Choose an agent prompt for ${node.id}.`);
      } else if (!promptIds.has(node.agentPromptRevisionId)) {
        add(
          ["nodes", index, "agentPromptRevisionId"],
          `Replace the unavailable agent prompt for ${node.id}.`,
        );
      }
      const route = node.kind === "route";
      const reference = route
        ? graph.routePolicy?.nodes[node.id]?.foremanProfile
        : graph.delegationPolicy?.targets[node.id];
      const path = route
        ? ["routePolicy", "nodes", node.id, "foremanProfile"]
        : ["delegationPolicy", "targets", node.id];
      const profile = profiles.find(
        ({ id, digest }) =>
          id === reference?.definitionRevisionId && digest === reference.definitionDigest,
      );
      // Catalog pages already include exact pinned ids. A missing id is unavailable
      // even when another page exists, and a loaded profile still has to be eligible.
      const role = profile?.templateRole;
      const eligible = !!role && (!route || role.canRunForeman);
      if (!reference || (profile && !eligible)) {
        add(
          path,
          `Choose ${route ? "a Foreman-capable" : "a delegated"} execution profile for ${node.id}.`,
        );
      } else if (!profile) {
        add(path, `Replace the unavailable execution profile for ${node.id}.`);
      } else if (
        role &&
        node.agentPromptRevisionId &&
        role.promptRevisionId !== node.agentPromptRevisionId
      ) {
        add(
          ["nodes", index, "agentPromptRevisionId"],
          `Match the agent prompt for ${node.id} to its execution profile.`,
        );
      }
    }
    if (node.kind === "review") {
      if (!node.reviewerPromptRevisionId) {
        add(
          ["nodes", index, "reviewerPromptRevisionId"],
          `Choose a reviewer prompt for ${node.id}.`,
        );
      } else if (!promptIds.has(node.reviewerPromptRevisionId)) {
        add(
          ["nodes", index, "reviewerPromptRevisionId"],
          `Replace the unavailable reviewer prompt for ${node.id}.`,
        );
      }
    }
  });
  return issues;
}

import type { FactoryDefinitionSource } from "./compiler";
import { normalizeFactoryId, type FactoryReferenceEntry } from "./references";
import { parseFactoryDefinitionJson, serializeFactoryDefinition } from "./serialization";
import { validateWorkflowTopology } from "./workflow-topology";
import {
  workflowGraphSchema,
  type WorkflowDiagnostic,
  type WorkflowGraphDefinition,
  type WorkflowRoutePolicy,
} from "./workflow-schema";

type WorkflowReference = Pick<FactoryReferenceEntry, "id" | "workspaceId">;
type WorkflowGrant = WorkflowGraphDefinition["grants"][number] & WorkflowReference;

type WorkflowGraphCatalog = {
  workspaceId: string;
  agentPromptRevisions: readonly (WorkflowReference & { promptMd: string })[];
  approvers: readonly WorkflowReference[];
  approvedGrants?: readonly WorkflowGrant[];
};

export type WorkflowGraphCompileResult =
  | { ok: false; diagnostics: WorkflowDiagnostic[] }
  | {
      ok: true;
      bundle: WorkflowGraphDefinition;
      definitionJson: string;
      canonicalDigest: string;
    };

/** Compile graph data against the components authorized for the owning factory. */
export function compileWorkflowGraph(
  source: FactoryDefinitionSource,
  catalog: WorkflowGraphCatalog,
): WorkflowGraphCompileResult {
  const input =
    source.kind === "json"
      ? parseFactoryDefinitionJson(source.text)
      : { ok: true as const, value: source.value };
  if (!input.ok) {
    return { ok: false, diagnostics: [{ path: [], code: "invalid_json", message: input.message }] };
  }

  const parsed = workflowGraphSchema.safeParse(input.value);
  if (!parsed.success) {
    return {
      ok: false,
      diagnostics: parsed.error.issues.map(({ path, message }) => ({
        path,
        code: "invalid_schema",
        message,
      })),
    };
  }

  const graph = parsed.data;
  const diagnostics = [
    ...validateWorkflowTopology(graph),
    ...validateWorkflowReferences(graph, catalog),
  ];
  if (diagnostics.length) return { ok: false, diagnostics };

  const bundle = canonicalizeWorkflowGraph(graph);
  return { ok: true, bundle, ...serializeFactoryDefinition(bundle) };
}

export function canonicalizeWorkflowGraph(graph: WorkflowGraphDefinition): WorkflowGraphDefinition {
  const { routePolicy, delegationPolicy, repositorySets, ...graphWithoutPolicies } = graph;
  return {
    ...graphWithoutPolicies,
    ...(routePolicy ? { routePolicy: canonicalRoutePolicy(routePolicy) } : {}),
    ...(delegationPolicy ? { delegationPolicy } : {}),
    ...(repositorySets && Object.keys(repositorySets).length
      ? { repositorySets: canonicalRepositorySets(repositorySets) }
      : {}),
    nodes: graph.nodes.map(canonicalWorkflowNode).sort(compareIds),
    edges: [...graph.edges].sort(compareIds),
    grants: [...graph.grants].sort(compareIds),
  };
}

function canonicalRepositorySets(sets: NonNullable<WorkflowGraphDefinition["repositorySets"]>) {
  return Object.fromEntries(
    Object.entries(sets).map(([join, repositories]) => [
      join,
      repositories
        .map((repository) => ({
          ...repository,
          branchEdgeIds: [...repository.branchEdgeIds].sort(),
        }))
        .sort((left, right) => (left.repositoryId < right.repositoryId ? -1 : 1)),
    ]),
  );
}

function canonicalRoutePolicy(policy: WorkflowRoutePolicy): WorkflowRoutePolicy {
  return {
    ...policy,
    maxLoopTraversals: Math.max(0, policy.maxLoopTraversals),
    nodes: Object.fromEntries(
      Object.entries(policy.nodes).map(([id, { foremanProfile, ...node }]) => [
        id,
        {
          ...node,
          ...(foremanProfile ? { foremanProfile } : {}),
          minimumConfidence: Math.max(0, node.minimumConfidence),
          allowedDestinationIds: [...node.allowedDestinationIds].sort(),
        },
      ]),
    ),
  };
}

function canonicalWorkflowNode(
  node: WorkflowGraphDefinition["nodes"][number],
): WorkflowGraphDefinition["nodes"][number] {
  if (node.kind === "human-gate") {
    return { ...node, approverMemberIds: [...new Set(node.approverMemberIds)].sort() };
  }
  if (node.kind === "review") {
    const { repair, ...review } = node;
    return {
      ...review,
      ruleIds: [...review.ruleIds].sort(),
      ...(repair
        ? { repair: { ...repair, eligibleRuleIds: [...repair.eligibleRuleIds].sort() } }
        : {}),
    };
  }
  if (node.kind === "agent" || node.kind === "route") {
    const { grantId, ...binding } = node;
    return grantId === undefined ? binding : node;
  }
  return node;
}

function compareIds(left: { id: string }, right: { id: string }) {
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

/**
 * The review model learns what a rule means only from the reviewer prompt, so the
 * prompt must at least name the key: "changed-files" or, in prose, "changed files".
 */
function mentionsRule(promptMd: string, ruleId: string) {
  const key = ruleId.split(/[.-]/).join("[\\s._-]+");
  // "scope" is not named by "microscope" or by the longer key "scope.files".
  return new RegExp(`(?<![a-z0-9]|[a-z0-9][._-])${key}(?![a-z0-9]|[._-][a-z0-9])`, "i").test(
    promptMd,
  );
}

function validateWorkflowReferences(
  graph: WorkflowGraphDefinition,
  { workspaceId, agentPromptRevisions, approvers, approvedGrants = [] }: WorkflowGraphCatalog,
): WorkflowDiagnostic[] {
  const diagnostics: WorkflowDiagnostic[] = [];
  const scope = normalizeFactoryId(workspaceId);
  const inWorkspace = (entry: WorkflowReference) => normalizeFactoryId(entry.workspaceId) === scope;
  const allowedGrants = new Set(
    approvedGrants
      .filter(inWorkspace)
      .map(({ id, version }) => `${normalizeFactoryId(id)}:${version}`),
  );
  const allowedAgents = new Map(
    agentPromptRevisions
      .filter(inWorkspace)
      .map(({ id, promptMd }) => [normalizeFactoryId(id), promptMd]),
  );
  const allowedApprovers = new Set(
    approvers.filter(inWorkspace).map(({ id }) => normalizeFactoryId(id)),
  );
  const declared = new Set<string>();
  graph.grants.forEach(({ id, version }, index) => {
    if (declared.has(id)) {
      diagnostics.push({
        path: ["grants", index, "id"],
        code: "invalid_grant",
        message: `Declare only one revision of grant "${id}".`,
      });
    }
    if (!allowedGrants.has(`${id}:${version}`)) {
      diagnostics.push({
        path: ["grants", index],
        code: "invalid_grant",
        message: `Grant "${id}" revision ${version} is unavailable to this workflow.`,
      });
    }
    declared.add(id);
  });
  graph.nodes.forEach((node, index) => {
    if ("agentPromptRevisionId" in node && !allowedAgents.has(node.agentPromptRevisionId)) {
      diagnostics.push({
        path: ["nodes", index, "agentPromptRevisionId"],
        code: "missing_reference",
        message: `Agent prompt revision "${node.agentPromptRevisionId}" is unavailable to this workflow.`,
      });
    }
    if (node.kind === "review") {
      const reviewerPrompt = allowedAgents.get(node.reviewerPromptRevisionId);
      if (reviewerPrompt === undefined) {
        diagnostics.push({
          path: ["nodes", index, "reviewerPromptRevisionId"],
          code: "missing_reference",
          message: `Reviewer prompt revision "${node.reviewerPromptRevisionId}" is unavailable to this workflow.`,
        });
      } else {
        node.ruleIds.forEach((ruleId, ruleIndex) => {
          if (mentionsRule(reviewerPrompt, ruleId)) return;
          diagnostics.push({
            path: ["nodes", index, "ruleIds", ruleIndex],
            code: "invalid_review",
            message: `The reviewer prompt does not mention rule key "${ruleId}". Use a key from the prompt, or choose a prompt revision that explains this one.`,
          });
        });
      }
    }
    if ("grantId" in node && node.grantId && !declared.has(node.grantId)) {
      diagnostics.push({
        path: ["nodes", index, "grantId"],
        code: "invalid_grant",
        message: `Declare an authorized revision of grant "${node.grantId}".`,
      });
    }
    if (node.kind === "human-gate") {
      node.approverMemberIds.forEach((id, approverIndex) => {
        if (allowedApprovers.has(id)) return;
        diagnostics.push({
          path: ["nodes", index, "approverMemberIds", approverIndex],
          code: "missing_reference",
          message: `Approver "${id}" is unavailable to this workflow.`,
        });
      });
    }
  });
  return diagnostics;
}

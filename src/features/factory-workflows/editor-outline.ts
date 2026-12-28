import type { EditorDiagnostic } from "@/features/factory-definition/editor-requests";
import { joinWithAnd } from "@/lib/utils";

import { edgeLabels, nodeLabels, workflowLayers, type WorkflowGraphDraft } from "./editor-graph";

/** The editor sections a part of the workflow, or a diagnostic about it, belongs to. */
export type WorkflowEditorSection = "steps" | "transitions" | "limits";

export const workflowSectionTitles = {
  steps: "Steps",
  transitions: "Transitions",
  limits: "Access & limits",
} as const satisfies Record<WorkflowEditorSection, string>;

type Path = EditorDiagnostic["path"];
type Names = readonly { id: string; label: string }[];

/**
 * Where a diagnostic is fixed. A step's own route and delegation settings and a
 * join's repositories are edited inside that step; graph-wide limits and grants
 * are edited under Access & limits.
 */
export function diagnosticSection([key, detail]: Path): WorkflowEditorSection {
  if (key === "entryNodeId" || key === "edges") return "transitions";
  if (key === "routePolicy") return detail === "nodes" ? "steps" : "limits";
  if (key === "delegationPolicy") return detail === "targets" ? "steps" : "limits";
  if (key === "grants") return "limits";
  return "steps";
}

/** The step a diagnostic belongs to, by its index in `graph.nodes`, or -1. */
export function diagnosticStep(path: Path, graph: WorkflowGraphDraft) {
  const [key, detail, nodeId] = path;
  if (key === "nodes" && typeof detail === "number") return detail;
  const id =
    (key === "routePolicy" && detail === "nodes") ||
    (key === "delegationPolicy" && detail === "targets")
      ? nodeId
      : key === "repositorySets"
        ? detail
        : undefined;
  return typeof id === "string" ? graph.nodes.findIndex((node) => node.id === id) : -1;
}

/** The transition a diagnostic belongs to, by its index in `graph.edges`, or -1. */
export function diagnosticTransition([key, index]: Path) {
  return key === "edges" && typeof index === "number" ? index : -1;
}

/**
 * Moves diagnostics to their steps' and transitions' new positions after a
 * removal, and drops those of what was removed.
 */
export function diagnosticsAfterRemoval<Diagnostic extends { path: Path }>(
  diagnostics: Diagnostic[],
  before: WorkflowGraphDraft,
  after: WorkflowGraphDraft,
) {
  return diagnostics.flatMap((diagnostic) => {
    const { path } = diagnostic;
    const step = before.nodes[diagnosticStep(path, before)];
    const transition = before.edges[diagnosticTransition(path)];
    const item = step ?? transition;
    if (!item) return [diagnostic];
    const index = (step ? after.nodes : after.edges).findIndex(({ id }) => id === item.id);
    if (index < 0) return [];
    // Other paths name the step by ID, which a removal doesn't change.
    return typeof path[1] === "number"
      ? [{ ...diagnostic, path: [path[0], index, ...path.slice(2)] }]
      : [diagnostic];
  });
}

function sectionParts(graph: WorkflowGraphDraft) {
  const { maxNodeVisits, maxLoopTraversals, nodes: routeNodes } = graph.routePolicy ?? {};
  const { targets, ...delegationLimits } = graph.delegationPolicy ?? { targets: undefined };
  return {
    steps: JSON.stringify([graph.nodes, routeNodes, targets, graph.repositorySets]),
    transitions: JSON.stringify([graph.entryNodeId, graph.edges]),
    limits: JSON.stringify([graph.grants, maxNodeVisits, maxLoopTraversals, delegationLimits]),
  } satisfies Record<WorkflowEditorSection, string>;
}

/** The sections whose part of the workflow differs from the saved draft. */
export function editedSections(graph: WorkflowGraphDraft, saved: WorkflowGraphDraft) {
  const now = sectionParts(graph);
  const before = sectionParts(saved);
  return new Set(
    (Object.keys(now) as WorkflowEditorSection[]).filter(
      (section) => now[section] !== before[section],
    ),
  );
}

export function issueLabel(count: number) {
  return count === 1 ? "1 issue" : `${count} issues`;
}

/** Step indexes in running order: the order of the map, left to right. */
export function stepsInRunningOrder(graph: WorkflowGraphDraft) {
  const rank = new Map(
    workflowLayers(graph)
      .flat()
      .map((id, position) => [id, position]),
  );
  return graph.nodes
    .map((node, index) => ({ node, index }))
    .sort(
      (left, right) =>
        (rank.get(left.node.id) ?? graph.nodes.length + left.index) -
        (rank.get(right.node.id) ?? graph.nodes.length + right.index),
    )
    .map(({ index }) => index);
}

const nextVerbs = {
  next: "then",
  route: "routes to",
  loop: "loops back to",
  branch: "splits to",
  "branch-result": "result to",
} as const;

/** One line for a closed step row: its kind, "Entry", and where it goes next. */
export function stepSummary(graph: WorkflowGraphDraft, index: number, names: Names) {
  const node = graph.nodes[index];
  if (!node) return "";
  const label = (id: string) => names.find((name) => name.id === id)?.label ?? "Unavailable step";
  const outgoing = graph.edges.filter(({ from }) => from === node.id);
  const next = (Object.keys(nextVerbs) as (keyof typeof nextVerbs)[]).flatMap((kind) => {
    const targets = [
      ...new Set(outgoing.filter((edge) => edge.kind === kind).map(({ to }) => label(to))),
    ];
    return targets.length ? [`${nextVerbs[kind]} ${joinWithAnd(targets)}`] : [];
  });
  return [
    nodeLabels[node.kind],
    ...(graph.entryNodeId === node.id ? ["Entry"] : []),
    ...(next.length ? next : ["ends the workflow"]),
  ].join(" · ");
}

/** The muted detail beside a transition row: its kind, and its limit or requirement. */
export function transitionDetail(edge: WorkflowGraphDraft["edges"][number]) {
  if (edge.kind === "loop") return `${edgeLabels.loop} · ${edge.maxTraversals} max`;
  if (edge.kind === "branch")
    return `${edgeLabels.branch} · ${edge.required ? "Required" : "Optional"}`;
  return edgeLabels[edge.kind];
}

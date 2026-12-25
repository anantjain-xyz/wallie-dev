import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";

import { serializeFactoryDefinition } from "@/lib/factory-definitions/serialization";
import type { Database } from "@/lib/supabase/database.types";

import { executeFactoryWorkflowOccurrence } from "./execute";

const workspaceId = "c5410000-0000-4000-8000-000000000001";
const factoryId = "c5410000-0000-4000-8000-000000000002";
const rootSessionId = "c5410000-0000-4000-8000-000000000003";
const graphRevisionId = "c5410000-0000-4000-8000-000000000004";
const routePromptRevisionId = "c5410000-0000-4000-8000-000000000005";
const routeOccurrenceId = "c5410000-0000-4000-8000-000000000006";
const terminalOccurrenceId = "c5410000-0000-4000-8000-000000000007";
const decisionId = "c5410000-0000-4000-8000-000000000008";
const transitionId = "c5410000-0000-4000-8000-000000000009";
const originalOwner = "c5410000-0000-4000-8000-000000000010";
const scope = {
  p_root_session_id: rootSessionId,
  p_workspace_id: workspaceId,
  p_factory_id: factoryId,
};
const structuralRouteGraph = {
  schemaVersion: 1,
  kind: "graph",
  entryNodeId: "route",
  nodes: [
    { id: "route", kind: "route", agentPromptRevisionId: routePromptRevisionId },
    { id: "finish", kind: "deterministic", operation: "policy" },
  ],
  edges: [{ id: "complete", from: "route", to: "finish", kind: "route" }],
  grants: [],
} as const;
const governedRouteGraph = {
  ...structuralRouteGraph,
  routePolicy: {
    maxNodeVisits: 2,
    maxLoopTraversals: 0,
    nodes: {
      route: {
        minimumConfidence: 0.8,
        allowedDestinationIds: ["finish"],
        fallback: { kind: "clarification" },
      },
    },
  },
};
const selectedReceipt = {
  decision_id: decisionId,
  resolution: "selected",
  transition_id: transitionId,
  target_occurrence_id: terminalOccurrenceId,
};
const clarificationReceipt = {
  decision_id: decisionId,
  resolution: "clarification",
  transition_id: null,
  target_occurrence_id: null,
};
const selectedProgress = {
  status: "route_decided",
  resolution: "selected",
  decisionId,
  transitionId,
  targetOccurrenceId: terminalOccurrenceId,
};
function fixture({
  hasPolicy = true,
  generation = 2,
  persisted = null,
  blocker,
  visitsExhausted = false,
  forwardFallback = false,
}: {
  hasPolicy?: boolean;
  generation?: number;
  persisted?: typeof selectedReceipt | typeof clarificationReceipt | null;
  blocker?: "root_unavailable" | "execution_policy_required" | "execution_budget_exhausted";
  visitsExhausted?: boolean;
  forwardFallback?: boolean;
} = {}) {
  const graph = forwardFallback
    ? {
        ...governedRouteGraph,
        nodes: [
          ...governedRouteGraph.nodes,
          { id: "fallback", kind: "deterministic", operation: "policy" },
        ],
        edges: [
          ...governedRouteGraph.edges,
          { id: "fallback", from: "route", to: "fallback", kind: "route" },
        ],
        routePolicy: {
          ...governedRouteGraph.routePolicy,
          nodes: {
            route: {
              ...governedRouteGraph.routePolicy.nodes.route,
              fallback: { kind: "route", destinationId: "fallback" },
            },
          },
        },
      }
    : governedRouteGraph;
  const { definitionJson, canonicalDigest } = serializeFactoryDefinition(
    hasPolicy ? graph : structuralRouteGraph,
  );
  const pin = {
    ...scope,
    p_expected_generation: 2,
    p_ownership_token: originalOwner,
    occurrenceId: routeOccurrenceId,
    nodeId: "route",
    workflowDigest: canonicalDigest,
  };
  const from = vi.fn(() => {
    throw new Error("The route executor must use only the ledger and guarded route RPCs.");
  });
  const rpc = vi.fn((name: string, args: Record<string, unknown>) => {
    switch (name) {
      case "read_factory_workflow_execution":
        expect(args).toEqual(scope);
        return {
          error: null,
          data: {
            execution: {
              root_session_id: rootSessionId,
              workspace_id: workspaceId,
              factory_id: factoryId,
              graph_revision_id: graphRevisionId,
              graph_input_run_id: null,
              workflow_json: definitionJson,
              workflow_digest: canonicalDigest,
              generation,
              graph_route_blocker: blocker,
              graph_visit_limit_exhausted: visitsExhausted,
            },
            occurrences: [{ occurrence_id: routeOccurrenceId, node_id: "route", is_entry: true }],
            results: [],
          },
        };
      case "read_factory_workflow_route_decision":
        expect(args).toEqual({ ...scope, p_route_occurrence_id: routeOccurrenceId });
        return { error: null, data: persisted };
      default:
        throw new Error(`Unexpected route RPC "${name}".`);
    }
  });
  return { admin: { from, rpc } as unknown as SupabaseClient<Database>, pin, rpc };
}

it("returns only a clarification receipt for a route decided without a destination", async () => {
  const { admin, pin } = fixture({ persisted: clarificationReceipt });
  expect(await executeFactoryWorkflowOccurrence(admin, pin)).toEqual({
    status: "route_decided",
    resolution: "clarification",
    decisionId,
  });
});

it("does not read a decision for a policy-free or stale occurrence", async () => {
  const legacy = fixture({ hasPolicy: false });
  expect(await executeFactoryWorkflowOccurrence(legacy.admin, legacy.pin)).toEqual({
    status: "blocked",
    code: "invalid_route_policy",
  });
  const stale = fixture({ generation: 3 });
  expect(await executeFactoryWorkflowOccurrence(stale.admin, stale.pin)).toEqual({
    status: "stale",
    currentGeneration: 3,
  });
  for (const { rpc } of [legacy, stale])
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["read_factory_workflow_execution"]);
});

it.each([{ workflowDigest: "f".repeat(64) }, { nodeId: "finish" }])(
  "is unavailable when the pin does not match the ledger: %o",
  async (mismatch) => {
    const { admin, pin, rpc } = fixture();
    expect(await executeFactoryWorkflowOccurrence(admin, { ...pin, ...mismatch })).toEqual({
      status: "unavailable",
    });
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(["read_factory_workflow_execution"]);
  },
);

it("keeps an undecided route pending until a proposal exists", async () => {
  const { admin, pin } = fixture();
  expect(await executeFactoryWorkflowOccurrence(admin, pin)).toEqual({
    status: "pending",
    code: "route_proposal_required",
  });
});

it.each(["execution_policy_required", "execution_budget_exhausted"] as const)(
  "reports %s as the reason an undecided route is blocked",
  async (blocker) => {
    const { admin, pin } = fixture({ blocker });
    expect(await executeFactoryWorkflowOccurrence(admin, pin)).toEqual({
      status: "blocked",
      code: blocker,
    });
  },
);

it("resumes a decided route after the root budget is exhausted", async () => {
  const { admin, pin } = fixture({
    persisted: selectedReceipt,
    blocker: "execution_budget_exhausted",
  });
  expect(await executeFactoryWorkflowOccurrence(admin, pin)).toEqual(selectedProgress);
});

it("reports an exhausted visit limit without requesting an unusable forward route", async () => {
  const { admin, pin, rpc } = fixture({ visitsExhausted: true, forwardFallback: true });
  expect(await executeFactoryWorkflowOccurrence(admin, pin)).toEqual({
    status: "blocked",
    code: "workflow_visit_limit_exhausted",
  });
  expect(rpc.mock.calls.map(([name]) => name)).toEqual([
    "read_factory_workflow_execution",
    "read_factory_workflow_route_decision",
  ]);
});

it("still offers clarification or returns an accepted route at the visit limit", async () => {
  const pending = fixture({ visitsExhausted: true });
  expect(await executeFactoryWorkflowOccurrence(pending.admin, pending.pin)).toEqual({
    status: "pending",
    code: "route_proposal_required",
  });
  const decided = fixture({
    visitsExhausted: true,
    forwardFallback: true,
    persisted: selectedReceipt,
  });
  expect(await executeFactoryWorkflowOccurrence(decided.admin, decided.pin)).toEqual(
    selectedProgress,
  );
});

it("returns the persisted decision without consulting the live catalog", async () => {
  const { admin, pin, rpc } = fixture({ persisted: selectedReceipt });
  expect(await executeFactoryWorkflowOccurrence(admin, pin)).toEqual(selectedProgress);
  expect(rpc.mock.calls.map(([name]) => name)).toEqual([
    "read_factory_workflow_execution",
    "read_factory_workflow_route_decision",
  ]);
});

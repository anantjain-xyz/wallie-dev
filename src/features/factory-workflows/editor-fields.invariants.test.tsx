// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { createClient } from "@supabase/supabase-js";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import type { AgentProvider } from "@/lib/agent-config/contracts";
import { compileFactoryDefinition } from "@/lib/factory-definitions/compiler";
import { workflowAuthoringGraphSchema } from "@/lib/factory-workflows/authoring-contracts";
import { foremanProviderRoute } from "@/lib/factory-workflows/foreman-provider-route";
import { loadWorkflowEditorChoices } from "@/lib/factory-workflows/reference-catalog";
import type { Database } from "@/lib/supabase/database.types";

import { NodeFields, workflowFieldId } from "./editor-fields";
import {
  defaultDelegationPolicy,
  initialGraph,
  makeEdge,
  makeNode,
  type RouteDraft,
  type WorkflowEditorChoices,
  type WorkflowGraphDraft,
} from "./editor-graph";

afterEach(cleanup);

const uuid = (kind: number, index: number) =>
  `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(index).padStart(12, "0")}`;
const digest = "a".repeat(64);
const noChoices: WorkflowEditorChoices = {
  prompts: [],
  approvers: [],
  profiles: [],
  writers: [],
  grant: null,
};
const clarify: RouteDraft = {
  minimumConfidence: 0.5,
  allowedDestinationIds: [],
  fallback: { kind: "clarification" },
};
const routePolicy = (route: RouteDraft) => ({
  maxNodeVisits: 8,
  maxLoopTraversals: 2,
  nodes: { route },
});

/** The fields of one step, with edits applied and the latest graph readable by the test. */
function renderNode(
  initial: WorkflowGraphDraft,
  index: number,
  choices: WorkflowEditorChoices = noChoices,
) {
  cleanup();
  const latest = { graph: initial };
  function Harness() {
    const [graph, setGraph] = useState(initial);
    latest.graph = graph;
    return (
      <NodeFields graph={graph} edit={setGraph} diagnostics={[]} choices={choices} index={index} />
    );
  }
  render(<Harness />);
  return latest;
}

describe("workflow diagnostics", () => {
  const idValue = fc.constantFrom("ok", "Bad", "x".repeat(97), "X".repeat(97));
  const uuidValue = fc.constantFrom(uuid(1, 1), "not-a-uuid");
  const digestValue = fc.constantFrom(digest, "short");
  const profile = fc.record({ definitionRevisionId: uuidValue, definitionDigest: digestValue });
  const ids = fc.uniqueArray(idValue, { minLength: 1, maxLength: 4 });
  const routePath = ["routePolicy", "nodes", "route"];
  const writerPath = ["repositorySets", "join", 0];
  const controls = [
    ["group", "Required approvers", ["nodes", 0, "approverMemberIds"]],
    ["group", "Rules eligible for repair", ["nodes", 1, "repair", "eligibleRuleIds"]],
    ["group", "Allowed route destinations", [...routePath, "allowedDestinationIds"]],
    ["combobox", "Foreman execution profile", [...routePath, "foremanProfile"]],
    ["combobox", "Fallback", [...routePath, "fallback"]],
    ["combobox", "Delegated execution profile", ["delegationPolicy", "targets", "agent"]],
    ["combobox", "Repository and exact writer grant", [...writerPath, "writerGrant"]],
    ["group", "Assigned branch outputs", [...writerPath, "branchEdgeIds"]],
  ] as const;

  // Fix: 25b8f730 (#818)
  it("shows every distinct problem inside a list or a reference on the control that owns it, whatever the item's index", () => {
    fc.assert(
      fc.property(
        fc.record({
          approvers: fc.uniqueArray(uuidValue, { minLength: 1 }),
          rules: ids,
          allowed: ids,
          branches: ids,
          foreman: profile,
          delegate: profile,
          grant: fc.record({ id: uuidValue, version: fc.constantFrom(1, 0, -1.5) }),
          fallback: fc.constantFrom("clarification", "unknown"),
        }),
        ({ approvers, rules, allowed, branches, foreman, delegate, grant, fallback }) => {
          const graph: WorkflowGraphDraft = {
            ...initialGraph,
            entryNodeId: "gate",
            nodes: [
              {
                id: "gate",
                kind: "human-gate",
                anyoneCanApprove: false,
                approverMemberIds: approvers,
              },
              {
                id: "review",
                kind: "review",
                reviewerPromptRevisionId: "",
                ruleIds: ["ok"],
                repair: { edgeId: "repair", maxRepairs: 1, eligibleRuleIds: rules },
              },
              makeNode("route", "route"),
              makeNode("agent", "agent"),
              makeNode("join", "join"),
            ],
            routePolicy: routePolicy({
              ...clarify,
              allowedDestinationIds: allowed,
              foremanProfile: foreman,
              fallback: { kind: fallback as "clarification" },
            }),
            delegationPolicy: { ...defaultDelegationPolicy, targets: { agent: delegate } },
            repositorySets: {
              join: [{ repositoryId: uuid(2, 1), writerGrant: grant, branchEdgeIds: branches }],
            },
          };
          const issues = workflowAuthoringGraphSchema.safeParse(graph).error?.issues ?? [];
          const diagnostics = issues.map(({ path, message }) => ({ path, message }));
          cleanup();
          render(
            graph.nodes.map((node, index) => (
              <NodeFields
                key={node.id}
                graph={graph}
                edit={() => undefined}
                diagnostics={diagnostics}
                choices={noChoices}
                index={index}
              />
            )),
          );
          let owned = 0;
          for (const [role, name, owner] of controls) {
            const mine = diagnostics.filter(({ path }) =>
              owner.every((part, position) => part === path[position]),
            );
            owned += mine.length;
            const control = screen.getByRole(role, { name });
            const shown = (control.getAttribute("aria-describedby") ?? "")
              .split(" ")
              .flatMap((id) => [...(document.getElementById(id)?.querySelectorAll("p") ?? [])])
              .map(({ textContent }) => textContent);
            expect({ name, shown }).toEqual({
              name,
              shown: [...new Set(mine.map(({ message }) => message))],
            });
            expect(control.hasAttribute("aria-invalid")).toBe(mine.length > 0);
            for (const { path } of mine)
              expect(document.getElementById(workflowFieldId(path))).toBe(control);
          }
          expect(owned).toBe(diagnostics.length);
        },
      ),
      { numRuns: 25 },
    );
  });
});

describe("route destination pickers", () => {
  const steps = ["a", "b", "c", "d", "e"];
  const edges = fc.array(
    fc.record({
      from: fc.constantFrom("route", "route", "a", "b"),
      to: fc.constantFrom("route", ...steps),
      kind: fc.constantFrom("next", "route", "loop", "branch", "branch-result"),
    }),
    { maxLength: 8 },
  );

  // Fix: 25b8f730 (#818)
  it("offers as allowed exactly the other targets of the step's own Route or Loop transitions that are not its fallback, and as fallback exactly its Route targets that are not allowed", () => {
    fc.assert(
      fc.property(
        edges,
        fc.subarray(steps, { maxLength: 3 }),
        fc.constantFrom(...steps),
        (drafts, allowedDestinationIds, destinationId) => {
          const graph: WorkflowGraphDraft = {
            ...initialGraph,
            entryNodeId: "route",
            nodes: [makeNode("route", "route"), ...steps.map((id) => makeNode(id, "join"))],
            edges: drafts.map(({ kind, ...ends }, index) =>
              makeEdge({ id: `edge-${index}`, ...ends }, kind),
            ),
            routePolicy: routePolicy({
              ...clarify,
              allowedDestinationIds,
              fallback: { kind: "route", destinationId },
            }),
          };
          const reached = (...kinds: string[]) =>
            steps.filter((id) =>
              drafts.some(
                ({ from, to, kind }) => from === "route" && to === id && kinds.includes(kind),
              ),
            );
          renderNode(graph, 0);

          const allowed = within(screen.getByRole("group", { name: "Allowed route destinations" }))
            .queryAllByRole("checkbox")
            .filter((box) => !box.closest("label")?.textContent?.startsWith("No longer eligible"))
            .map((box) => box.getAttribute("value"));
          expect({ allowed }).toEqual({
            allowed: reached("route", "loop").filter((id) => id !== destinationId),
          });

          fireEvent.click(screen.getByRole("combobox", { name: "Fallback destination" }));
          const fallback = within(screen.getByRole("listbox", { name: "Fallback destination" }))
            .getAllByRole("option")
            .filter((option) => option.getAttribute("aria-disabled") !== "true")
            .map((option) => option.getAttribute("data-value"));
          expect({ fallback }).toEqual({
            fallback: ["", ...reached("route").filter((id) => !allowedDestinationIds.includes(id))],
          });
        },
      ),
      { numRuns: 25 },
    );
  });
});

describe("checkbox pickers", () => {
  const options = Array.from({ length: 5 }, (_, index) => uuid(3, index));
  const pickers: {
    name: string;
    missing?: string[];
    graph: (selected: string[]) => WorkflowGraphDraft;
    saved: (graph: WorkflowGraphDraft) => string[] | null | undefined;
  }[] = [
    {
      name: "Required approvers",
      graph: (selected: string[]): WorkflowGraphDraft => ({
        ...initialGraph,
        nodes: [
          { id: "gate", kind: "human-gate", anyoneCanApprove: false, approverMemberIds: selected },
        ],
      }),
      saved: ({ nodes: [node] }: WorkflowGraphDraft) =>
        node?.kind === "human-gate" ? node.approverMemberIds : null,
    },
    {
      name: "Allowed route destinations",
      graph: (selected: string[]): WorkflowGraphDraft => ({
        ...initialGraph,
        nodes: [makeNode("route", "route"), ...options.map((id) => makeNode(id, "join"))],
        edges: options.map((to) => makeEdge({ id: `to-${to}`, from: "route", to }, "route")),
        routePolicy: routePolicy({ ...clarify, allowedDestinationIds: selected }),
      }),
      saved: ({ routePolicy }: WorkflowGraphDraft) =>
        routePolicy?.nodes.route?.allowedDestinationIds,
    },
    {
      name: "Rules eligible for repair",
      graph: (selected: string[]): WorkflowGraphDraft => ({
        ...initialGraph,
        nodes: [
          {
            id: "review",
            kind: "review",
            reviewerPromptRevisionId: "",
            ruleIds: options,
            repair: { edgeId: "repair", maxRepairs: 1, eligibleRuleIds: selected },
          },
        ],
      }),
      saved: ({ nodes: [node] }: WorkflowGraphDraft) =>
        node?.kind === "review" ? node.repair?.eligibleRuleIds : null,
    },
    {
      name: "Assigned branch outputs",
      // Every edit of a join drops assignments of removed branches, so none can be unavailable.
      missing: [],
      graph: (selected: string[]): WorkflowGraphDraft => ({
        ...initialGraph,
        nodes: [
          makeNode("join", "join"),
          ...options.map((_, at) => makeNode(`agent-${at}`, "agent")),
        ],
        edges: options.flatMap((id, at) => [
          makeEdge({ id, from: "split", to: `agent-${at}` }, "branch"),
          makeEdge({ id: `result-${at}`, from: `agent-${at}`, to: "join" }, "branch-result"),
        ]),
        repositorySets: {
          join: [
            {
              repositoryId: uuid(2, 1),
              writerGrant: { id: uuid(2, 2), version: 1 },
              branchEdgeIds: selected,
            },
          ],
        },
      }),
      saved: ({ repositorySets }: WorkflowGraphDraft) => repositorySets?.join?.[0]?.branchEdgeIds,
    },
  ];

  // Fix: c152129b (#865)
  it.each(pickers)(
    "changes only the clicked choice of $name and keeps the rest in option order",
    ({ name, missing = [uuid(4, 1), uuid(4, 2)], graph, saved }) => {
      const choices = {
        ...noChoices,
        approvers: options.map((id, index) => ({ id, label: `Member ${index}` })),
      };
      fc.assert(
        fc.property(
          fc.shuffledSubarray([...missing, ...options]),
          fc.array(fc.nat(options.length + missing.length - 1), { minLength: 1, maxLength: 5 }),
          (selected, clicks) => {
            const latest = renderNode(graph(selected), 0, choices);
            const group = within(screen.getByRole("group", { name }));
            const model = new Set(selected);
            const order = [...selected.filter((id) => missing.includes(id)), ...options];
            for (const click of clicks) {
              const boxes = group.getAllByRole("checkbox");
              const box = boxes[click % boxes.length]!;
              const id = box.getAttribute("value")!;
              if (!model.delete(id)) model.add(id);
              fireEvent.click(box);
              expect(saved(latest.graph)).toEqual(order.filter((item) => model.has(item)));
              expect(
                group
                  .queryAllByRole("checkbox", { checked: true })
                  .map((item) => item.getAttribute("value")),
              ).toEqual(order.filter((item) => model.has(item)));
            }
          },
        ),
        { numRuns: 20 },
      );
    },
  );
});

describe("foreman profile picker", () => {
  const [workspaceId, repository, pipeline, policy] = [1, 2, 3, 4].map((index) => uuid(5, index));
  const agents: { provider: AgentProvider; model: string }[] = [
    { provider: "codex", model: "gpt-5.5" },
    { provider: "codex", model: "gpt-5.3-codex" },
    { provider: "opencode", model: "openrouter/z-ai/glm-5" },
    { provider: "opencode", model: "openrouter/~z-ai/glm-5" },
    { provider: "opencode", model: "anthropic/claude-sonnet-4-5" },
    { provider: "claude-code", model: "claude-sonnet-4-5" },
    { provider: "cursor", model: "gpt-5.5" },
    { provider: "pi", model: "openrouter/z-ai/glm-5" },
  ];

  function definitionRow(agent: (typeof agents)[number], index: number) {
    const compiled = compileFactoryDefinition(
      {
        kind: "structured",
        value: {
          kind: "serial",
          schemaVersion: 1,
          pipeline,
          repository,
          sandboxProvider: "vercel",
          executionPolicy: policy,
          agent: {
            ...agent,
            effort: null,
            concurrencyLimit: 1,
            stallTimeoutMs: 90_000,
            maxRetries: 1,
            maxTurns: 12,
          },
          stages: [{ id: uuid(5, 5), slug: "plan", name: "Plan", promptTemplateMd: "Plan." }],
        },
      },
      {
        workspaceId: workspaceId!,
        repositories: [{ id: repository!, workspaceId: workspaceId! }],
        pipelines: [{ id: pipeline!, workspaceId: workspaceId! }],
        skills: [],
        tools: [],
        executionPolicyRevisions: [{ id: policy!, workspaceId: workspaceId! }],
        deliveryPolicyRevisions: [],
        approvers: [],
        sandboxProviders: ["vercel"],
      },
    );
    if (!compiled.ok) throw new Error(JSON.stringify([agent, compiled.diagnostics]));
    return {
      id: uuid(6, index),
      canonical_digest: compiled.canonicalDigest,
      definition_json: compiled.definitionJson,
      created_at: "2026-12-01T00:00:00.000Z",
      factory_definition_activations: [],
    };
  }

  // Fix: 7942ae52 (#1279)
  it("enables a loaded profile exactly when its agent has a foreman route, and gives a reason for every other or already saved one", async () => {
    expect(new Set(agents.map((agent) => foremanProviderRoute(agent))).size).toBe(3);
    const rows = agents.map(definitionRow);
    const supabase = createClient<Database>("http://localhost:9999", "test-key", {
      global: {
        fetch: async (input: string | Request | URL) =>
          Response.json(String(input).includes("/factory_definition_revisions?") ? rows : []),
      },
    });
    const scope = { supabase, workspaceId: workspaceId!, factoryId: uuid(5, 6) };
    const { profiles } = await loadWorkflowEditorChoices(scope, null);
    expect(profiles).toHaveLength(agents.length);

    fc.assert(
      fc.property(
        fc.subarray([...agents.keys()], { minLength: 1, maxLength: 8 }),
        fc.nat(7),
        (offered, pick) => {
          const saved = offered[pick % offered.length]!;
          const graph: WorkflowGraphDraft = {
            ...initialGraph,
            nodes: [makeNode("route", "route")],
            routePolicy: routePolicy({
              ...clarify,
              foremanProfile: {
                definitionRevisionId: profiles[saved]!.id,
                definitionDigest: profiles[saved]!.digest,
              },
            }),
          };
          const canRun = (index: number) => foremanProviderRoute(agents[index]!) !== null;
          renderNode(graph, 0, {
            ...noChoices,
            profiles: offered.map((index) => profiles[index]!),
          });

          const label = "Foreman execution profile";
          fireEvent.click(screen.getByRole("combobox", { name: label }));
          const options = within(screen.getByRole("listbox", { name: label }))
            .getAllByRole("option")
            .filter((option) => option.getAttribute("data-value"));
          expect(
            options.map((option) => ({
              id: option.getAttribute("data-value"),
              enabled: option.getAttribute("aria-disabled") !== "true",
              reason: /Can't run the foreman: \S/.test(option.textContent ?? ""),
            })),
          ).toEqual(
            offered.map((index) => ({
              id: uuid(6, index),
              enabled: canRun(index),
              reason: !canRun(index),
            })),
          );
          const warning = screen.queryByText(/The selected profile can't run the foreman: \S/);
          expect(warning !== null).toBe(!canRun(saved));
        },
      ),
      { numRuns: 25 },
    );
  });
});

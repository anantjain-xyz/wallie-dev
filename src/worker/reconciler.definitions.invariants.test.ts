import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LINEAR_ROUTE_KEYS, type LinearRouteKey } from "@/lib/linear-routing/contracts";

vi.mock("@/lib/pipeline/cancel", () => ({ cleanupSessionWorkReceipt: async () => {} }));
vi.mock("@/lib/wallie/service", () => ({
  resolveQueuedRunConfig: async () => ({
    modelName: "model",
    modelProvider: "codex",
    runType: "project",
  }),
}));
vi.mock("@/lib/secrets/crypto", () => ({ decryptSecretValue: (value: string) => value }));

import { reconcileLinearState } from "./reconciler";

const at = "2026-10-02T00:00:00Z";
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

type Mappings = Record<LinearRouteKey, string[]>;
type RoutingRead =
  | { kind: "valid"; mappings: Mappings }
  | { kind: "malformed"; mappings: unknown }
  | { kind: "missing" }
  | { kind: "error" }
  | { kind: "factoryError"; mappings: Mappings };
type Workspace = {
  routing: RoutingRead;
  /** Linear's own state: a display name plus one of its fixed state types. */
  state: { name: string; type: string };
};

/** One linked session per workspace, a Linear API that answers the requested fields, and a log of transitions. */
function sweepWorld(workspaces: Workspace[]) {
  const transitions: Array<Record<string, unknown>> = [];
  const byId = new Map(workspaces.map((workspace, index) => [`ws-${index}`, workspace]));
  const tables: Record<string, (workspaceId: string) => { data: unknown; error: unknown }> = {
    sessions: () => ({
      data: workspaces.map((_, index) => ({
        id: `session-${index}`,
        workspace_id: `ws-${index}`,
        factory_id: "factory",
        linear_issue_id: uuid(index),
        updated_at: at,
        phase_status: "awaiting_review",
        execution_exhausted_at: null,
      })),
      error: null,
    }),
    workspace_secrets: () => ({
      data: [...byId.keys()].map((id) => ({ workspace_id: id, encrypted_value: id })),
      error: null,
    }),
    workspace_linear_routing: (id) => {
      const { routing } = byId.get(id)!;
      if (routing.kind === "error") return { data: null, error: new Error("routing unavailable") };
      if (routing.kind === "missing") return { data: null, error: null };
      return { data: { status_mappings: routing.mappings, updated_at: at }, error: null };
    },
    factory_linear_stage_routing: (id) =>
      byId.get(id)!.routing.kind === "factoryError"
        ? { data: null, error: new Error("stage routing unavailable") }
        : { data: [], error: null },
    linear_observed_statuses: () => ({ data: [], error: null }),
  };
  const admin = {
    rpc: async (name: string, input: Record<string, unknown>) => {
      if (name === "read_linear_automation_span_cursor")
        return { data: [{ after_session_id: null, generation: 0 }], error: null };
      if (name === "commit_linear_automation_span_page")
        return { data: [{ after_session_id: null, generation: 1 }], error: null };
      transitions.push({ name, ...input });
      return { data: [{ outcome: "routed", job_ids: [], run_ids: [] }], error: null };
    },
    from: (table: string) => {
      let workspaceId = "";
      const result = async () => tables[table]!(workspaceId);
      const query: Record<string, unknown> = {
        maybeSingle: result,
        then: (...args: Parameters<Promise<unknown>["then"]>) => result().then(...args),
      };
      for (const step of ["select", "neq", "is", "in", "order", "limit", "gt"])
        query[step] = () => query;
      query.upsert = async () => ({ error: null });
      query.eq = (column: string, value: string) => {
        if (column === "workspace_id") workspaceId = value;
        return query;
      };
      return query;
    },
  };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { query, variables } = JSON.parse(String(init.body)) as {
      query: string;
      variables: Record<string, string>;
    };
    // Resolve the fields (with GraphQL aliases) the caller selected on the issue's state.
    const selected = /\bstate \{([^}]*)\}/.exec(query)![1]!.replace(/:\s*/g, ":").trim();
    const data = Object.fromEntries(
      Object.entries(variables).map(([key, issueId]) => {
        const index = Number(issueId.slice(-12));
        const state: Record<string, string> = { id: `state-${index}`, ...workspaces[index]!.state };
        const fields = selected.split(/\s+/).map((field) => {
          const [alias, source = alias] = field.split(":") as [string, string?];
          return [alias, state[source!]];
        });
        return [
          key.replace("id", "issue"),
          {
            id: issueId,
            updatedAt: at,
            state: Object.fromEntries(fields),
            team: null,
            project: null,
            stateHistory: {
              nodes: [{ id: "span", stateId: state.id, startedAt: at, endedAt: null }],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        ];
      }),
    );
    return new Response(JSON.stringify({ data }));
  });
  return { admin, transitions };
}

const linearType: Record<LinearRouteKey, string> = {
  backlog: "backlog",
  todo: "unstarted",
  in_progress: "started",
  in_review: "started",
  rework: "started",
  merging: "started",
  done: "completed",
  canceled: "canceled",
};
const stockNames: Record<LinearRouteKey, string> = {
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In Progress",
  in_review: "In Review",
  rework: "Rework",
  merging: "Merging",
  done: "Done",
  canceled: "Canceled",
};

/** Eight distinct status names per workspace: Linear's stock names, or custom ones, in any order of words. */
const mappingsArbitrary: fc.Arbitrary<Mappings> = fc
  .tuple(fc.boolean(), fc.constantFrom("Ship", "QA Team", "état"), fc.nat(99))
  .map(
    ([stock, word, id]) =>
      Object.fromEntries(
        LINEAR_ROUTE_KEYS.map((route, index) => [
          route,
          stock ? [stockNames[route]] : [`${word} ${id}-${index}`, `${id}-${index} alias`],
        ]),
      ) as Mappings,
  );

/** The same status name in another letter case and with extra space around and between its words. */
const respelled = (name: string) =>
  fc
    .record({
      casing: fc.constantFrom("same", "upper", "lower"),
      gap: fc.constantFrom(" ", "  ", "\t"),
      pad: fc.constantFrom("", " ", "\n"),
    })
    .map(({ casing, gap, pad }) => {
      const cased =
        casing === "upper" ? name.toUpperCase() : casing === "lower" ? name.toLowerCase() : name;
      return pad + cased.replaceAll(" ", gap) + pad;
    });

const routeArbitrary = fc.constantFrom(...LINEAR_ROUTE_KEYS);
const configuredStatus = (mappings: Mappings) =>
  routeArbitrary.chain((route) =>
    fc.constantFrom(...mappings[route]).chain((name) =>
      // A workspace may map a status of any Linear type to any route.
      fc
        .tuple(respelled(name), fc.constantFrom(...Object.values(linearType)))
        .map(([spelled, type]) => ({ route, state: { name: spelled, type } })),
    ),
  );

const malformed: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom<unknown>(null, [], "done", 7, {}),
  fc
    .tuple(
      mappingsArbitrary,
      routeArbitrary,
      fc.constantFrom<unknown>(undefined, [], [""], [1], "Done"),
    )
    .map(([mappings, route, value]) => ({ ...mappings, [route]: value })),
);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reconcileLinearState invariants", () => {
  // Fix: bc6968d5 (#68)
  it("routes an issue by its status name, matched to the workspace's mapping regardless of case, spacing and Linear's state type", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          mappingsArbitrary.chain((mappings) =>
            configuredStatus(mappings).map((status) => ({ mappings, ...status })),
          ),
          { minLength: 3, maxLength: 6 },
        ),
        async (cases) => {
          const { admin, transitions } = sweepWorld(
            cases.map(({ mappings, state }) => ({ routing: { kind: "valid", mappings }, state })),
          );
          await reconcileLinearState(admin as never);

          const routed = transitions.map((call) => ({
            workspace: call.p_workspace_id,
            closesSession: call.p_retain_terminal_span,
            startsRun: call.p_run_type !== undefined,
          }));
          expect(
            routed.sort((a, b) => (String(a.workspace) < String(b.workspace) ? -1 : 1)),
          ).toEqual(
            cases.map(({ route }, index) => ({
              workspace: `ws-${index}`,
              closesSession: route === "done" || route === "canceled",
              startsRun: route === "rework",
            })),
          );
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: 4056c414 (#543)
  it("applies no transition in a workspace whose routing configuration cannot be read or parsed, and still sweeps the others", async () => {
    // The issue's status is a stock name, so built-in defaults would route it.
    const status = routeArbitrary.map((route) => ({
      name: stockNames[route],
      type: linearType[route],
    }));
    const unusable: fc.Arbitrary<RoutingRead> = fc.oneof(
      malformed.map((mappings): RoutingRead => ({ kind: "malformed", mappings })),
      fc.constant<RoutingRead>({ kind: "missing" }),
      fc.constant<RoutingRead>({ kind: "error" }),
      mappingsArbitrary.map((mappings): RoutingRead => ({ kind: "factoryError", mappings })),
    );
    const usable = mappingsArbitrary.map((mappings): RoutingRead => ({ kind: "valid", mappings }));

    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            routing: fc.oneof({ weight: 3, arbitrary: unusable }, usable),
            state: status,
          }),
          {
            minLength: 1,
            maxLength: 6,
          },
        ),
        async (workspaces) => {
          const { admin, transitions } = sweepWorld(workspaces);
          const result = await reconcileLinearState(admin as never);

          const usableIds = workspaces.flatMap(({ routing }, index) =>
            routing.kind === "valid" ? [`ws-${index}`] : [],
          );
          expect(transitions.map((call) => String(call.p_workspace_id)).sort()).toEqual(usableIds);
          expect(result.incomplete ?? false).toBe(usableIds.length < workspaces.length);
        },
      ),
      { numRuns: 100 },
    );
  });
});

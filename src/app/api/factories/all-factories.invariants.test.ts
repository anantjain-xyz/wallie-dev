import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ supabase: undefined as unknown }));
const workspace = vi.hoisted(() => ({
  id: "57300000-0000-4000-8000-000000000001",
  name: "Acme",
  slug: "acme",
}));
const member = vi.hoisted(() => ({
  id: "member-1",
  is_active: true,
  kind: "human",
  role: "admin",
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => session.supabase,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: async () => ({
    ok: true,
    context: { supabase: session.supabase, workspace },
  }),
}));
vi.mock("@/features/workspaces/authenticated-context", async (original) => ({
  ...(await original<typeof import("@/features/workspaces/authenticated-context")>()),
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: member,
    supabase: session.supabase,
    user: { id: "user-1" },
    workspace,
  }),
}));
vi.mock("@/features/workspaces/workspace-layout-data", () => ({
  loadWorkspaceLayoutContext: async () => ({
    currentMember: member,
    onboarding: null,
    supabase: session.supabase,
    workspace,
  }),
}));
vi.mock("@/features/wallie/run-catalog-recovery", () => ({
  loadRunCatalogRecovery: async () => new Map(),
}));

import { loadWorkspaceRouteScope } from "@/components/app-shell/workspace-scope.server";
import { loadSessionListPageData } from "@/features/sessions/list/data";
import { loadRunsListData } from "@/features/wallie/runs-list-data";

import { GET as getBoard } from "../workspaces/[workspaceId]/pipeline-dashboard/route";
import { GET as getInbox } from "./inbox/route";

type Factory = { id: string; name: string; status: "active" | "archived"; rows: number };
const id = (kind: number, slot: number) =>
  `573000${String(kind).padStart(2, "0")}-0000-4000-8000-${String(slot).padStart(12, "0")}`;
/** The id of the nth row a factory owns; its slot names the factory. */
const rowIds = (factory: Factory, kind: number) =>
  Array.from({ length: factory.rows }, (_, index) =>
    id(kind, Number(factory.id.slice(-12)) * 10 + index),
  );
const at = (rowId: string) =>
  new Date(1_795_000_000_000 + Number(rowId.slice(-4)) * 1_000).toISOString();

/** `factories` rows, also embedded in their workspace, and the browse RPCs, which answer for one factory, or for every one without it. */
function workspaceDatabase(factories: readonly Factory[]) {
  const scoped = (factoryId: unknown) =>
    factories.filter((factory) => factoryId === undefined || factory.id === factoryId);
  const rpcs: Record<string, (args: Record<string, unknown>) => unknown> = {
    get_factory_inbox: ({ p_factory_id }) => {
      const items = scoped(p_factory_id).flatMap((factory) =>
        rowIds(factory, 10).map((artifactId) => ({
          sessionId: artifactId,
          sessionNumber: 1,
          title: "Review the plan",
          factoryId: factory.id,
          factoryName: factory.name,
          stageId: artifactId,
          stageSlug: "plan",
          stageName: "Plan",
          artifactId,
          artifactVersion: 1,
          reviewRevision: 0,
          sourceLabel: "Wallie",
          occurredAt: at(artifactId),
          hasBlockingFeedback: false,
          kind: "review",
          clarificationId: null,
        })),
      );
      return { items, counts: { review: items.length, clarification: 0 }, next: null };
    },
    get_filtered_pipeline_dashboard_page: ({ target_factory_id }) => ({
      lanes: scoped(target_factory_id).flatMap((factory) =>
        rowIds(factory, 11).map((laneId) => ({
          cards: [],
          cursor: null,
          description: "",
          id: laneId,
          name: "Plan",
          pipeline: { id: factory.id, name: "Default" },
          position: 1,
          slug: "plan",
          totalCount: 0,
        })),
      ),
    }),
    get_session_list_page: ({ target_factory_id }) => {
      const sessions = scoped(target_factory_id).flatMap((factory) =>
        rowIds(factory, 12).map((sessionId, index) => ({
          id: sessionId,
          number: Number(factory.id.slice(-12)) * 10 + index,
          pipelineId: factory.id,
          updatedAt: at(sessionId),
        })),
      );
      return {
        sessions,
        hasMore: false,
        hasAnySession: sessions.length > 0,
        scopeFacets: { active: sessions.length, archived: 0, all: sessions.length },
        stageFacets: [],
      };
    },
    list_workspace_run_catalog: ({ p_factory_id, p_status }) =>
      p_status
        ? []
        : scoped(p_factory_id).flatMap((factory) =>
            rowIds(factory, 13).map((runId) => ({
              run_id: runId,
              factory_id: factory.id,
              session_id: runId,
              session_number: 1,
              session_title: "Fix the flaky test",
              stage_ordinal: 1,
              model_provider: "codex",
              model_name: "gpt-5",
              status: "success",
              created_at: at(runId),
              token_provenance: "measured",
              cost_provenance: "estimated",
            })),
          ),
  };
  const from = (table: string) => {
    const factoryRows = factories.map(({ id: factoryId, name, status }) => ({
      id: factoryId,
      name,
      slug: name.toLowerCase().replace(" ", "-"),
      status,
      is_default: false,
      workspace_id: workspace.id,
      factory_members: [],
    }));
    let rows: Array<Record<string, unknown>> =
      table === "factories"
        ? factoryRows
        : table === "workspaces"
          ? [{ ...workspace, factories: factoryRows }]
          : [];
    const answer = (data: unknown) => Promise.resolve({ data, error: null });
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => {
        // A filter on an embedded table only narrows what is embedded here.
        if (!column.includes(".")) rows = rows.filter((row) => row[column] === value);
        return query;
      },
      is: () => query,
      not: () => query,
      order: () => query,
      limit: () => query,
      range: (first: number, last: number, options?: { referencedTable?: string }) => {
        const embedded = options?.referencedTable;
        return answer(
          embedded
            ? rows.map((row) => ({
                ...row,
                [embedded]: (row[embedded] as unknown[]).slice(first, last + 1),
              }))
            : rows.slice(first, last + 1),
        );
      },
      maybeSingle: () => answer(rows[0] ?? null),
      then: (resolve: (value: unknown) => unknown) => answer(rows).then(resolve),
    };
    return query;
  };
  return {
    from,
    rpc: async (name: string, args: Record<string, unknown>) => ({
      data: rpcs[name]!(args),
      error: null,
    }),
  };
}

const activeFactories = async (route: "sessions" | "runs") =>
  (await loadWorkspaceRouteScope({ route, search: { factory: "all" }, workspaceSlug: "acme" }))
    .factories;

/** Each All-factories view: what it loads, as the ids of the rows it shows. */
const views: Record<string, { kind: number; load: () => Promise<string[]> }> = {
  Inbox: {
    kind: 10,
    load: async () => {
      const response = await getInbox(
        new Request(`https://wallie.test/api/factories/inbox?workspaceId=${workspace.id}`),
      );
      const { items, counts } = (await response.json()) as {
        items: Array<{ artifactId: string }>;
        counts: { review: number };
      };
      expect(counts.review).toBe(items.length);
      return items.map(({ artifactId }) => artifactId);
    },
  },
  Board: {
    kind: 11,
    load: async () => {
      const response = await getBoard(
        new Request(`https://wallie.test/api/workspaces/${workspace.id}/pipeline-dashboard`),
        { params: Promise.resolve({ workspaceId: workspace.id }) },
      );
      const { lanes } = (await response.json()) as { lanes: Array<{ id: string }> };
      return lanes.map((lane) => lane.id);
    },
  },
  Sessions: {
    kind: 12,
    load: async () => {
      const { sessions, scopeFacets } = await loadSessionListPageData(
        "acme",
        { factory: "all" },
        await activeFactories("sessions"),
      );
      expect(scopeFacets.all).toBe(sessions.length);
      return sessions.map((row) => row.id);
    },
  },
  Runs: {
    kind: 13,
    load: async () => {
      const { state } = await loadRunsListData("acme", {}, await activeFactories("runs"));
      if (state.kind !== "ready") throw new Error(`Runs answered ${state.kind}.`);
      return state.page.runs.map((run) => run.id);
    },
  },
};

const workspaceFactories = fc
  .array(
    fc.record({
      status: fc.constantFrom("active" as const, "archived" as const),
      rows: fc.integer({ min: 0, max: 2 }),
    }),
    { maxLength: 12 },
  )
  .map((list) =>
    list.map((factory, index) => ({
      ...factory,
      id: id(1, index + 1),
      name: `Factory ${String(index + 1)}`,
    })),
  );

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

describe("All-factories invariants", () => {
  // Fix: eca37af3 (#922)
  it.each(Object.keys(views))(
    "%s across all factories shows exactly the rows of the active factories, none of an archived one",
    async (view) => {
      const { kind, load } = views[view]!;
      await fc.assert(
        fc.asyncProperty(workspaceFactories, async (factories) => {
          session.supabase = workspaceDatabase(factories);
          const expected = factories
            .filter(({ status }) => status === "active")
            .flatMap((factory) => rowIds(factory, kind));

          expect((await load()).sort()).toEqual(expected.sort());
        }),
        { numRuns: 60 },
      );
    },
  );
});

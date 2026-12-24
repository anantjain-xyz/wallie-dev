import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import {
  loadPipelineDashboardLanePage,
  loadPipelineDashboardSnapshot,
  PipelineWorkspaceUnavailableError,
} from "@/features/pipeline/data";

type Client = Parameters<typeof loadPipelineDashboardSnapshot>[0]["supabase"];
type Row = Record<string, unknown>;
type RpcArgs = { target_factory_id?: string; target_pipeline_id?: string };

const WORKSPACES = ["workspace-a", "workspace-b"] as const;
const FACTORIES = ["factory-1", "factory-2", "factory-3"] as const;

/** Reads a PostgREST filter path such as `pipelines.factories.status` from a joined row. */
function valueAt(row: Row, path: string) {
  return path
    .split(".")
    .reduce<unknown>((value, key) => (value as Row | undefined)?.[key] ?? null, row);
}

/** A client over in-memory rows that applies the filters the loader sends. */
function fakeClient(tables: Record<string, Row[]>, rpc: (args: RpcArgs) => unknown): Client {
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    const query = {
      eq(path: string, expected: unknown) {
        rows = rows.filter((row) => valueAt(row, path) === expected);
        return query;
      },
      limit(count: number) {
        rows = rows.slice(0, count);
        return query;
      },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      not(path: string, _operator: "is", excluded: null) {
        rows = rows.filter((row) => valueAt(row, path) !== excluded);
        return query;
      },
      select: () => query,
      then: (resolve: (value: { data: Row[]; error: null }) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(resolve),
    };
    return query;
  };
  const client = {
    from,
    rpc: vi.fn(async (_name: string, args: RpcArgs) => ({ data: rpc(args), error: null })),
  };
  return client as unknown as Client;
}

function lane(pipelineId: string, totalCount: number) {
  return {
    cards: [],
    cursor: null,
    description: "",
    id: `stage-of-${pipelineId}`,
    name: "Plan",
    pipeline: { id: pipelineId, isDefault: true, name: "Default" },
    position: 1,
    slug: "plan",
    totalCount,
  };
}

const factoryStatus = fc.constantFrom("active", "archived");

describe("pipeline dashboard loader invariants", () => {
  // Fix: 91622b9c (#339)
  it("reports session history exactly when the active factories in view hold any session, archived ones included", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            archived: fc.oneof(
              { arbitrary: fc.constant(true), weight: 3 },
              { arbitrary: fc.constant(false), weight: 1 },
            ),
            factory: fc.constantFrom(...FACTORIES),
            workspace: fc.constantFrom(...WORKSPACES),
          }),
          { maxLength: 4 },
        ),
        fc.record({
          "factory-1": factoryStatus,
          "factory-2": factoryStatus,
          "factory-3": factoryStatus,
        }),
        fc.option(fc.constantFrom(...FACTORIES), { nil: undefined }),
        async (sessions, statuses, factoryId) => {
          const inView = FACTORIES.filter(
            (id) => statuses[id] === "active" && (!factoryId || id === factoryId),
          );
          const owned = sessions.filter(
            ({ factory, workspace }) => workspace === "workspace-a" && inView.includes(factory),
          );
          const supabase = fakeClient(
            {
              sessions: sessions.map(({ archived, factory, workspace }, index) => ({
                archived_at: archived ? "2026-08-01T00:00:00Z" : null,
                factories: { status: statuses[factory] },
                factory_id: factory,
                id: `session-${index}`,
                workspace_id: workspace,
              })),
            },
            // The board RPC counts unarchived sessions only.
            ({ target_factory_id: id }) => ({
              lanes: [
                lane(
                  `pipeline-of-${id}`,
                  owned.filter(({ archived, factory }) => !archived && factory === id).length,
                ),
              ],
            }),
          );

          const snapshot = await loadPipelineDashboardSnapshot({
            factories: inView.map((id) => ({ id, name: id })),
            factoryId,
            supabase,
            workspaceId: "workspace-a",
          });

          expect(snapshot.hasAnySession).toBe(owned.length > 0);
        },
      ),
      { numRuns: 300 },
    );
  });

  // Fix: d5ba6e1f (#559)
  it("rejects a board snapshot as workspace unavailable whenever the RPC answers null for any factory, and only then", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc.constant(null),
            fc.constant({}),
            fc.constant({ lanes: [] }),
            fc.nat({ max: 5 }).map((count) => ({ lanes: [lane("pipeline", count)] })),
          ),
          { maxLength: FACTORIES.length, minLength: 1 },
        ),
        fc.boolean(),
        async (answers, scoped) => {
          const factories = answers.map((_, index) => ({
            id: `factory-${index}`,
            name: "Factory",
          }));
          const read = loadPipelineDashboardSnapshot({
            factories: scoped ? factories.slice(0, 1) : factories,
            factoryId: scoped ? "factory-0" : undefined,
            supabase: fakeClient(
              {},
              ({ target_factory_id: id }) =>
                answers[factories.findIndex((factory) => factory.id === id)],
            ),
            workspaceId: "workspace-a",
          });
          const seen = scoped ? answers.slice(0, 1) : answers;

          if (seen.includes(null))
            await expect(read).rejects.toBeInstanceOf(PipelineWorkspaceUnavailableError);
          else
            await expect(read).resolves.toMatchObject({
              lanes: seen.flatMap((answer) =>
                answer && "lanes" in answer ? answer.lanes.map(({ id }) => ({ id })) : [],
              ),
            });
        },
      ),
      { numRuns: 200 },
    );
  });

  // Fix: d5ba6e1f (#559)
  it("rejects a lane page as workspace unavailable whenever the RPC answers null, and only then", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constant(null),
          fc.constant({}),
          fc.constant({ lanes: [] }),
          fc.nat({ max: 5 }).map((count) => ({ lanes: [lane("pipeline-1", count)] })),
        ),
        fc.array(fc.uuid(), { maxLength: 3 }),
        async (answer, seenIds) => {
          const read = loadPipelineDashboardLanePage({
            pipelineId: "pipeline-1",
            seenIds,
            stageId: "stage-of-pipeline-1",
            supabase: fakeClient(
              {
                pipelines: [
                  {
                    factories: { status: "active" },
                    factory_id: "factory-1",
                    id: "pipeline-1",
                    workspace_id: "workspace-a",
                  },
                ],
              },
              () => answer,
            ),
            workspaceId: "workspace-a",
          });

          if (answer === null)
            await expect(read).rejects.toBeInstanceOf(PipelineWorkspaceUnavailableError);
          else if ("lanes" in answer && answer.lanes[0])
            await expect(read).resolves.toMatchObject({ totalCount: answer.lanes[0].totalCount });
          else await expect(read).resolves.toBeNull();
        },
      ),
      { numRuns: 200 },
    );
  });

  // Fix: eca37af3 (#922)
  it("pages a lane only while the factory that owns its pipeline is active and in the requested scope", async () => {
    const pipelineRow = fc.record({
      factory: fc.constantFrom(...FACTORIES),
      workspace: fc.oneof(
        { arbitrary: fc.constant(WORKSPACES[0]), weight: 4 },
        { arbitrary: fc.constant(WORKSPACES[1]), weight: 1 },
      ),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(pipelineRow, { maxLength: 4, minLength: 1 }),
        fc.record({
          "factory-1": factoryStatus,
          "factory-2": factoryStatus,
          "factory-3": factoryStatus,
        }),
        fc.option(fc.constantFrom(...FACTORIES), { nil: undefined }),
        fc.nat(),
        async (pipelines, statuses, factoryId, pick) => {
          const index = pick % pipelines.length;
          const requested = pipelines[index]!;
          const supabase = fakeClient(
            {
              pipelines: pipelines.map(({ factory, workspace }, row) => ({
                factories: { status: statuses[factory] },
                factory_id: factory,
                id: `pipeline-${row}`,
                workspace_id: workspace,
              })),
            },
            // The board RPC scopes to a workspace and factory; it does not look at factory status.
            ({ target_factory_id: scope, target_pipeline_id: id }) => {
              const owner = pipelines.findIndex((_, row) => `pipeline-${row}` === id);
              const visible =
                pipelines[owner]?.workspace === "workspace-a" &&
                (!scope || pipelines[owner]?.factory === scope);
              return { lanes: visible ? [lane(id!, 7)] : [] };
            },
          );

          const page = await loadPipelineDashboardLanePage({
            factoryId,
            pipelineId: `pipeline-${index}`,
            seenIds: [],
            stageId: `stage-of-pipeline-${index}`,
            supabase,
            workspaceId: "workspace-a",
          });

          expect(page !== null).toBe(
            requested.workspace === "workspace-a" &&
              statuses[requested.factory] === "active" &&
              (!factoryId || factoryId === requested.factory),
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});

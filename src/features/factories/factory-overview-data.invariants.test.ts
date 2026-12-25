import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { loadFactoryOverviewData } from "./factory-overview-data";
import type { FactorySelectionOption } from "./factory-selection";

const mocks = vi.hoisted(() => ({ workflows: vi.fn<() => unknown[]>(() => []) }));
vi.mock("@/lib/factory-workflows/directory", () => ({
  loadWorkflowDirectory: async () => ({ nextAfterId: null, workflows: mocks.workflows() }),
}));
vi.mock("@/lib/factory-automations/service", () => ({
  listFactoryAutomations: async () => ({ automations: [], nextCursor: null }),
}));

type Row = Record<string, unknown>;

/** An in-memory client: equality and null filters, newest-first order, and tables that fail. */
function database(tables: Record<string, Row[]>, failing: readonly string[] = []) {
  const from = (table: string) => {
    let rows = tables[table] ?? [];
    const keep = (test: (row: Row) => boolean) => {
      rows = rows.filter(test);
      return query;
    };
    const respond = (data: unknown) =>
      failing.includes(table)
        ? { count: null, data: null, error: { message: "unavailable" } }
        : { count: rows.length, data, error: null };
    const query = {
      eq: (column: string, value: unknown) => keep((row) => row[column] === value),
      gt: (column: string, value: string) => keep((row) => String(row[column]) > value),
      is: (column: string, value: unknown) => keep((row) => (row[column] ?? null) === value),
      limit: () => query,
      match: (owner: Row) =>
        keep((row) => Object.entries(owner).every(([column, value]) => row[column] === value)),
      maybeSingle: async () => respond(rows[0] ?? null),
      neq: (column: string, value: unknown) => keep((row) => row[column] !== value),
      not: (column: string, _is: string, value: unknown) => keep((row) => row[column] !== value),
      order: (column: string, { ascending }: { ascending: boolean }) => {
        const sign = ascending ? 1 : -1;
        rows = rows.toSorted((a, b) => sign * (Number(a[column]) - Number(b[column])));
        return query;
      },
      select: () => query,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(respond(rows)).then(resolve),
    };
    return query;
  };
  return { from } as unknown as Parameters<typeof loadFactoryOverviewData>[0];
}

const factory: FactorySelectionOption = {
  canManage: true,
  id: "factory",
  isDefault: true,
  name: "Paper",
  status: "active",
};
const load = (client: Parameters<typeof loadFactoryOverviewData>[0], canManageDefinition = true) =>
  loadFactoryOverviewData(client, {
    canManageDefinition,
    factory,
    workspaceId: "workspace",
  });

/** How many releases went live, and the release each draft was started from (null: none yet). */
const history = fc.nat(4).chain((releases) =>
  fc.record({
    drafts: fc.array(
      fc.record({
        base: releases
          ? fc.oneof(fc.constant(null), fc.integer({ min: 1, max: releases }))
          : fc.constant(null),
        factory: fc.constantFrom("factory", "factory", "factory", "another factory"),
      }),
      { maxLength: 5 },
    ),
    releases: fc.constant(releases),
  }),
);

function tablesOf({
  drafts,
  releases,
}: {
  drafts: { base: number | null; factory: string }[];
  releases: number;
}) {
  const owner = { factory_id: "factory", workspace_id: "workspace" };
  return {
    factory_definition_activations: Array.from({ length: releases }, (_, index) => ({
      ...owner,
      activation_number: index + 1,
      revision_id: `revision-${index + 1}`,
    })),
    factory_definition_drafts: drafts.map((draft, index) => ({
      ...owner,
      base_activation_number: draft.base,
      created_at: index,
      factory_id: draft.factory,
      id: `draft-${index}`,
    })),
  };
}

describe("factory overview invariants", () => {
  // Fix: f4bdd0fd (#983)
  it("reports a draft exactly when the member may manage the definition and one was started from the live release, or from none before the first", async () => {
    await fc.assert(
      fc.asyncProperty(history, fc.boolean(), async (input, canManage) => {
        const live = input.releases || null;
        const { hasDraft } = await load(database(tablesOf(input)), canManage);
        expect(hasDraft).toBe(
          canManage &&
            input.drafts.some((draft) => draft.factory === "factory" && draft.base === live),
        );
      }),
    );
  });

  // Fix: f4bdd0fd (#983)
  it("reports an unknown draft, never no draft, whenever the draft lookup fails", async () => {
    await fc.assert(
      fc.asyncProperty(
        history,
        fc.subarray(["factory_agents", "factory_scorers", "factory_memories"]),
        async (input, alsoFailing) => {
          const client = database(tablesOf(input), ["factory_definition_drafts", ...alsoFailing]);
          expect((await load(client)).hasDraft).toBeNull();
        },
      ),
    );
  });

  // Fix: f4bdd0fd (#983)
  it("lists every blocked published workflow of the loaded page, wherever it is in the page", async () => {
    const publication = fc.option(
      fc.record({
        intake: fc.constantFrom("eligible", "definition_changed", "unavailable"),
        number: fc.integer({ min: 1, max: 9 }),
      }),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(publication, { maxLength: 50, size: "+1" }),
        async (publications) => {
          mocks.workflows.mockReturnValue(
            publications.map((entry, index) => ({
              displayName: `Workflow ${index}`,
              publication: entry,
              workflowId: `workflow-${index}`,
            })),
          );
          const { workflows } = await load(database({}));
          expect(workflows?.blocked).toEqual(
            publications.flatMap((entry, index) =>
              entry === null || entry.intake === "eligible"
                ? []
                : [
                    {
                      displayName: `Workflow ${index}`,
                      reason: entry.intake,
                      workflowId: `workflow-${index}`,
                    },
                  ],
            ),
          );
        },
      ),
    );
  });

  it("reports unknown default stages, never none, whenever a pipeline or stage read fails before the first release", async () => {
    const owner = { factory_id: "factory", workspace_id: "workspace" };
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom("Plan", "Build", "Verify"), { maxLength: 3 }),
        fc.subarray(["pipelines", "pipeline_stages"]),
        async (names, failing) => {
          const tables = {
            pipelines: [{ ...owner, id: "pipeline", is_default: true }],
            pipeline_stages: names.map((name, position) => ({
              ...owner,
              name,
              pipeline_id: "pipeline",
              position,
            })),
          };
          const { defaultStageNames } = await load(database(tables, failing));
          expect(defaultStageNames).toEqual(failing.length ? null : names);
        },
      ),
      {
        examples: [
          [["Plan"], ["pipelines"]],
          [["Plan"], ["pipeline_stages"]],
        ],
      },
    );
  });
});

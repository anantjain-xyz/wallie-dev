import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadFactoryOverviewData } from "@/features/factories/factory-overview-data";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";

const mocks = vi.hoisted(() => ({
  loadWorkflowDirectory: vi.fn(),
  listFactoryAutomations: vi.fn(),
}));

vi.mock("@/lib/factory-workflows/directory", () => ({
  loadWorkflowDirectory: mocks.loadWorkflowDirectory,
}));
vi.mock("@/lib/factory-automations/service", () => ({
  listFactoryAutomations: mocks.listFactoryAutomations,
}));

type TableOverrides = Record<
  string,
  { count?: number | null; data?: unknown; error?: { message: string } | null }
>;

function makeSupabaseMock(counts: Record<string, number> = {}, overrides: TableOverrides = {}) {
  const queriedTables: string[] = [];
  const makeBuilder = (table: string) => {
    const result =
      table in overrides
        ? { count: null, data: null, error: null, ...overrides[table] }
        : table === "pipelines"
          ? {
              data: { id: "pipe-1", name: "Default", is_default: true, operating_rules_md: "" },
              error: null,
            }
          : table === "pipeline_stages"
            ? { data: [{ name: "Plan" }, { name: "Build" }], error: null }
            : table in counts
              ? { count: counts[table], data: null, error: null }
              : { data: null, error: null };

    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: () => builder,
      neq: () => builder,
      is: () => builder,
      not: () => builder,
      match: () => builder,
      order: () => builder,
      limit: () => builder,
      maybeSingle: () => Promise.resolve(result),
      then: (resolve: (value: unknown) => unknown, reject?: (err: unknown) => unknown) =>
        Promise.resolve(result).then(resolve, reject),
    };
    return builder;
  };

  const supabase = {
    from: (table: string) => {
      queriedTables.push(table);
      return makeBuilder(table);
    },
  };

  return {
    queriedTables,
    supabase: supabase as unknown as Parameters<typeof loadFactoryOverviewData>[0],
  };
}

const factory: FactorySelectionOption = {
  id: "029d7bb8-d497-4ad1-b085-d3264e568faf",
  name: "Core App",
  isDefault: true,
  status: "active",
  canManage: false,
};

describe("loadFactoryOverviewData", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not query manager-only tables or RPCs for read-only factory members", async () => {
    const { queriedTables, supabase } = makeSupabaseMock({
      factory_agents: 2,
      factory_scorers: 1,
    });

    const data = await loadFactoryOverviewData(supabase, {
      workspaceId: "ws-1",
      factory,
      canManageDefinition: false,
    });

    expect(data.release).toEqual({ kind: "unpublished" });
    expect(data.hasDraft).toBe(false);
    expect(data.defaultStageNames).toEqual(["Plan", "Build"]);
    expect(data.agentsCount).toBe(2);
    expect(data.scorersCount).toBe(1);
    expect(data.workflows).toBeNull();
    expect(data.automations).toBeNull();
    expect(data.contextCount).toBeNull();
    expect(data.memory).toBeNull();
    expect(data.activeGrantsCount).toBeNull();
    expect(mocks.loadWorkflowDirectory).not.toHaveBeenCalled();
    expect(mocks.listFactoryAutomations).not.toHaveBeenCalled();
    expect(queriedTables).not.toContain("factory_definition_drafts");
    expect(queriedTables).not.toContain("factory_context_sources");
    expect(queriedTables).not.toContain("factory_memories");
    expect(queriedTables).not.toContain("factory_execution_grants");
  });

  it("returns an unavailable release state when the activation query fails", async () => {
    const { queriedTables, supabase } = makeSupabaseMock(
      { factory_agents: 2, factory_scorers: 1 },
      { factory_definition_activations: { data: null, error: { message: "boom" } } },
    );

    const data = await loadFactoryOverviewData(supabase, {
      workspaceId: "ws-1",
      factory,
      canManageDefinition: false,
    });

    expect(data.release).toEqual({ kind: "unavailable" });
    expect(data.defaultStageNames).toEqual([]);
    expect(queriedTables).not.toContain("pipelines");
  });

  it("returns an unavailable release state when the active revision cannot be read or verified", async () => {
    const { supabase: failedRevisionSupabase } = makeSupabaseMock(
      { factory_agents: 1, factory_scorers: 0 },
      {
        factory_definition_activations: {
          data: { activation_number: 3, revision_id: "rev-3" },
          error: null,
        },
        factory_definition_revisions: {
          data: null,
          error: { message: "revision read failed" },
        },
      },
    );

    const failedRead = await loadFactoryOverviewData(failedRevisionSupabase, {
      workspaceId: "ws-1",
      factory,
      canManageDefinition: false,
    });
    expect(failedRead.release).toEqual({ kind: "unavailable" });

    const { supabase: invalidDigestSupabase } = makeSupabaseMock(
      { factory_agents: 1, factory_scorers: 0 },
      {
        factory_definition_activations: {
          data: { activation_number: 3, revision_id: "rev-3" },
          error: null,
        },
        factory_definition_revisions: {
          data: {
            id: "rev-3",
            canonical_digest: "0".repeat(64),
            definition_json: JSON.stringify({ invalid: true }),
          },
          error: null,
        },
      },
    );

    const failedDigest = await loadFactoryOverviewData(invalidDigestSupabase, {
      workspaceId: "ws-1",
      factory,
      canManageDefinition: false,
    });
    expect(failedDigest.release).toEqual({ kind: "unavailable" });
  });

  it("returns null workflow and automation summaries when manager RPC reads fail", async () => {
    const { supabase } = makeSupabaseMock({
      factory_agents: 1,
      factory_scorers: 1,
    });
    mocks.loadWorkflowDirectory.mockRejectedValue(new Error("workflow rpc failed"));
    mocks.listFactoryAutomations.mockRejectedValue(new Error("automation rpc failed"));

    const data = await loadFactoryOverviewData(supabase, {
      workspaceId: "ws-1",
      factory: { ...factory, canManage: true },
      canManageDefinition: true,
    });

    expect(data.release).toEqual({ kind: "unpublished" });
    expect(data.workflows).toBeNull();
    expect(data.automations).toBeNull();
  });

  it("loads workflow, automation, context, memory, and grant summaries for factory managers", async () => {
    const { queriedTables, supabase } = makeSupabaseMock({
      factory_agents: 3,
      factory_scorers: 2,
      factory_context_sources: 4,
      factory_memories: 1,
      factory_execution_grants: 2,
    });
    mocks.loadWorkflowDirectory.mockResolvedValue({
      baseDefinition: null,
      cursorUnavailable: false,
      workflows: [
        {
          workflowId: "11111111-1111-4111-8111-111111111111",
          displayName: "Product delivery workflow",
          createdAt: "2026-11-25T00:00:00Z",
          template: null,
          draftRevision: 1,
          publication: null,
        },
      ],
      nextAfterId: undefined,
    });
    mocks.listFactoryAutomations.mockResolvedValue({
      automations: [
        { archivedAt: null, publishedRevisionId: "rev-1" },
        { archivedAt: null, publishedRevisionId: null },
        { archivedAt: "2026-11-20T00:00:00Z", publishedRevisionId: "rev-2" },
      ],
      nextCursor: null,
    });

    const data = await loadFactoryOverviewData(supabase, {
      workspaceId: "ws-1",
      factory: { ...factory, canManage: true },
      canManageDefinition: true,
    });

    expect(data.release).toEqual({ kind: "unpublished" });
    expect(data.workflows).toEqual({
      total: 1,
      publishedCount: 0,
      hasMore: false,
      items: [
        {
          workflowId: "11111111-1111-4111-8111-111111111111",
          displayName: "Product delivery workflow",
          publishedNumber: null,
          intake: null,
        },
      ],
    });
    expect(data.automations).toEqual({
      total: 2,
      publishedCount: 1,
      hasMore: false,
    });
    expect(data.contextCount).toBe(4);
    expect(data.memory).toEqual({ approvedCount: 1, pendingReviewCount: 1 });
    expect(data.activeGrantsCount).toBe(2);
    expect(queriedTables).toContain("factory_definition_drafts");
  });
});

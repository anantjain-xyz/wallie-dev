import { describe, expect, it } from "vitest";

import {
  DEFAULT_LINEAR_ROUTING_CONFIG,
  type LinearRoutingUpdateInput,
} from "@/lib/linear-routing/contracts";
import {
  linearRoutingForFactory,
  loadLinearRoutingSnapshot,
  readFactoryLinearStageRouting,
  saveFactoryLinearStageRouting,
  saveLinearRoutingConfig,
  saveLinearStatusMappings,
} from "@/lib/linear-routing/server";

const statusMappings = DEFAULT_LINEAR_ROUTING_CONFIG.statusMappings;
const updatedAt = "2026-10-02T00:00:00Z";

function buildAdmin(
  workspaceRow: Record<string, unknown> | null,
  factoryRows: Array<Record<string, unknown>> = [],
  rpcData: unknown = workspaceRow,
) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const reads: string[] = [];
  const admin = {
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      return Promise.resolve({ data: rpcData, error: null });
    },
    from(table: string) {
      reads.push(table);
      if (table === "workspace_linear_routing") {
        const query = {
          eq: () => query,
          maybeSingle: async () => ({ data: workspaceRow, error: null }),
        };
        return { select: () => query };
      }
      if (table === "factory_linear_stage_routing") {
        return {
          select: () => ({ eq: async () => ({ data: factoryRows, error: null }) }),
        };
      }
      throw new Error(`unexpected table: ${table}`);
    },
  };
  return { admin, calls, reads };
}

describe("loadLinearRoutingSnapshot", () => {
  const factoryA = "00000000-0000-4000-8000-00000000000a";
  const factoryB = "00000000-0000-4000-8000-00000000000b";
  const reworkStageId = "5e000000-0000-4000-8000-000000000001";

  it("reads the routing version before the factory rows and resolves routing by factory", async () => {
    const { admin, reads } = buildAdmin(
      { status_mappings: statusMappings, updated_at: updatedAt },
      [
        {
          factory_id: factoryA,
          land_stage_id: null,
          land_stage_slug: null,
          rework_stage_id: null,
          rework_stage_slug: "implement",
        },
        {
          factory_id: factoryB,
          land_stage_id: null,
          land_stage_slug: "ship",
          rework_stage_id: reworkStageId,
          rework_stage_slug: "fix",
        },
      ],
    );
    const snapshot = await loadLinearRoutingSnapshot(admin as never, "workspace");
    expect(reads).toEqual(["workspace_linear_routing", "factory_linear_stage_routing"]);
    expect(snapshot.updatedAt).toBe(updatedAt);

    expect(linearRoutingForFactory(snapshot, factoryA)).toEqual({
      config: { landStageSlug: null, reworkStageSlug: "implement", statusMappings },
    });
    expect(linearRoutingForFactory(snapshot, factoryB)).toEqual({
      config: { landStageSlug: "ship", reworkStageSlug: "fix", statusMappings },
      stageIds: { land: null, rework: reworkStageId },
    });
    // A factory without a stored row reworks at build and merges manually.
    expect(linearRoutingForFactory(snapshot, "other")).toEqual({
      config: { landStageSlug: null, reworkStageSlug: "build", statusMappings },
    });
  });
  it("rejects missing config instead of routing with defaults", async () => {
    const { admin } = buildAdmin(null);
    await expect(loadLinearRoutingSnapshot(admin as never, "workspace")).rejects.toThrow("missing");
  });
  it("rejects malformed persisted mappings instead of routing with defaults", async () => {
    const { admin } = buildAdmin({ status_mappings: {}, updated_at: updatedAt });
    await expect(loadLinearRoutingSnapshot(admin as never, "workspace")).rejects.toThrow();
  });
});

describe("saveLinearRoutingConfig", () => {
  it("saves normalized mappings with the default factory's stage routing", async () => {
    const mappings = { ...statusMappings, backlog: ["Icebox"] };
    const { admin, calls } = buildAdmin({ status_mappings: mappings });
    const config: LinearRoutingUpdateInput = {
      expectedFactoryRevisionId: null,
      landStageSlug: null,
      reworkStageSlug: "implement",
      statusMappings: { ...mappings, backlog: [" Icebox ", "icebox"] },
    };

    await expect(
      saveLinearRoutingConfig({
        actorUserId: "user-1",
        admin: admin as never,
        config,
        workspaceId: "workspace-1",
      }),
    ).resolves.toEqual({
      landStageSlug: null,
      reworkStageSlug: "implement",
      statusMappings: mappings,
    });
    expect(calls).toEqual([
      {
        name: "save_linear_routing_config",
        args: {
          p_actor_user_id: "user-1",
          p_workspace_id: "workspace-1",
          p_land_slug: undefined,
          p_rework_slug: "implement",
          p_status_mappings: mappings,
          p_check_revision: true,
          p_expected_revision_id: undefined,
        },
      },
    ]);
  });
});

describe("saveLinearStatusMappings", () => {
  it("saves only the workspace status mappings", async () => {
    const { admin, calls } = buildAdmin({ status_mappings: statusMappings });
    await expect(
      saveLinearStatusMappings({
        actorUserId: "user-1",
        admin: admin as never,
        statusMappings,
        workspaceId: "workspace-1",
      }),
    ).resolves.toEqual(statusMappings);
    expect(calls).toEqual([
      {
        name: "save_linear_status_mappings",
        args: {
          p_actor_user_id: "user-1",
          p_workspace_id: "workspace-1",
          p_status_mappings: statusMappings,
        },
      },
    ]);
  });
});

describe("factory stage routing", () => {
  const revisionId = "00000000-0000-4000-8000-000000000009";
  it("saves targets against the given factory", async () => {
    const { admin, calls } = buildAdmin(null, [], {
      land_stage_id: null,
      land_stage_slug: "ship",
      rework_stage_id: null,
      rework_stage_slug: "fix",
    });
    await expect(
      saveFactoryLinearStageRouting({
        actorUserId: "user-1",
        admin: admin as never,
        factoryId: "factory-b",
        routing: {
          expectedFactoryRevisionId: revisionId,
          landStageSlug: "ship",
          reworkStageSlug: "fix",
        },
        workspaceId: "workspace-1",
      }),
    ).resolves.toEqual({
      landStageId: null,
      landStageSlug: "ship",
      reworkStageId: null,
      reworkStageSlug: "fix",
    });
    expect(calls[0]).toEqual({
      name: "save_factory_linear_stage_routing",
      args: {
        p_actor_user_id: "user-1",
        p_factory_id: "factory-b",
        p_workspace_id: "workspace-1",
        p_land_slug: "ship",
        p_rework_slug: "fix",
        p_check_revision: true,
        p_expected_revision_id: revisionId,
      },
    });
  });
  it("parses the read model", async () => {
    const view = {
      canManage: false,
      revisionId: null,
      routing: {
        landStageId: null,
        landStageSlug: null,
        reworkStageId: null,
        reworkStageSlug: "build",
      },
      stages: [{ id: "stage-1", name: "Build", slug: "build" }],
    };
    const { admin, calls } = buildAdmin(null, [], view);
    await expect(
      readFactoryLinearStageRouting({
        actorUserId: "user-1",
        admin: admin as never,
        factoryId: "factory-b",
        workspaceId: "workspace-1",
      }),
    ).resolves.toEqual(view);
    expect(calls[0]?.name).toBe("read_factory_linear_stage_routing");
  });
});

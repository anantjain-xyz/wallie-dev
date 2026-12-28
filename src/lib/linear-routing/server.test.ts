import { describe, expect, it } from "vitest";

import { DEFAULT_LINEAR_ROUTING_CONFIG } from "@/lib/linear-routing/contracts";
import {
  linearRoutingForFactory,
  loadLinearRoutingSnapshot,
  readFactoryLinearStageRouting,
  recordObservedLinearStatuses,
  saveFactoryLinearStageRouting,
  saveLinearStatusMappings,
} from "@/lib/linear-routing/server";

const statusMappings = DEFAULT_LINEAR_ROUTING_CONFIG.statusMappings;
const updatedAt = "2026-10-02T00:00:00Z";

function buildAdmin(
  workspaceRow: Record<string, unknown> | null,
  factoryRows: Array<Record<string, unknown>> = [],
  rpcData: unknown = workspaceRow,
  statuses: { data: unknown; error: unknown } = { data: [], error: null },
) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const reads: string[] = [];
  const upserts: unknown[][] = [];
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
      if (table === "linear_observed_statuses") {
        return {
          select: () => ({ eq: async () => statuses }),
          upsert: async (rows: unknown[]) => {
            upserts.push(rows);
            return { error: null };
          },
        };
      }
      throw new Error(`unexpected table: ${table}`);
    },
  };
  return { admin, calls, reads, upserts };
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
    expect(reads).toEqual([
      "workspace_linear_routing",
      "factory_linear_stage_routing",
      "linear_observed_statuses",
    ]);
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
  it("rejects an unreadable status history, which would drop the action of a renamed status", async () => {
    const { admin } = buildAdmin(
      { status_mappings: statusMappings, updated_at: updatedAt },
      [],
      null,
      {
        data: null,
        error: new Error("statuses unavailable"),
      },
    );
    await expect(loadLinearRoutingSnapshot(admin as never, "workspace")).rejects.toThrow(
      "statuses unavailable",
    );
  });
});

describe("recordObservedLinearStatuses", () => {
  it("records new, renamed and day-old statuses once each, and keeps the last mapped name", async () => {
    const recently = new Date().toISOString();
    const row = (id: string, name: string | null, mapped: string[], observedAt = recently) => ({
      linear_state_id: id,
      mapped_names: mapped,
      observed_at: observedAt,
      status_name: name,
    });
    const { admin, upserts } = buildAdmin(
      { status_mappings: statusMappings, updated_at: updatedAt },
      [],
      null,
      {
        data: [
          row("same", "Todo", ["Todo"]),
          row("old", "Rework", ["Rework"], updatedAt),
          row("renamed", "Done", ["Done"]),
          row("remapped", "Shipped", ["Done"]),
          row("from-receipt", null, ["Canceled", "Duplicate"]),
        ],
        error: null,
      },
    );
    const snapshot = await loadLinearRoutingSnapshot(admin as never, "workspace");
    const seen = (stateId: string, statusName: string) => ({ stateId, statusName });
    await recordObservedLinearStatuses(admin as never, "workspace", snapshot, [
      seen("same", "Todo"),
      null,
      seen("renamed", "Shipped"),
      seen("renamed", "Shipped"),
      seen("remapped", "in  progress"),
      seen("old", "Rework"),
      seen("new", "Triage"),
      seen("from-receipt", "Dropped"),
    ]);
    const written = (id: string, name: string, mapped: { mapped_names?: string[] } = {}) => ({
      linear_state_id: id,
      observed_at: expect.any(String),
      status_name: name,
      workspace_id: "workspace",
      ...mapped,
    });
    // An unmatched name leaves the stored names out of the write, so a sweep with an
    // older snapshot cannot erase what another one has just learned.
    expect(upserts).toEqual([
      [
        written("old", "Rework", { mapped_names: ["Rework"] }),
        written("remapped", "in  progress", { mapped_names: ["in  progress"] }),
      ],
      [written("from-receipt", "Dropped"), written("new", "Triage"), written("renamed", "Shipped")],
    ]);
    await recordObservedLinearStatuses(admin as never, "workspace", snapshot, [
      seen("same", "Todo"),
    ]);
    expect(upserts).toHaveLength(2);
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

  it("trims and de-duplicates status names before saving", async () => {
    const mappings = { ...statusMappings, backlog: ["Icebox"] };
    const { admin, calls } = buildAdmin({ status_mappings: mappings });
    await expect(
      saveLinearStatusMappings({
        actorUserId: "user-1",
        admin: admin as never,
        statusMappings: { ...mappings, backlog: [" Icebox ", "icebox"] },
        workspaceId: "workspace-1",
      }),
    ).resolves.toEqual(mappings);
    expect(calls[0]?.args.p_status_mappings).toEqual(mappings);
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

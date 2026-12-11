import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  DEFAULT_FACTORY_LINEAR_STAGE_ROUTING,
  coerceLinearRoutingConfig,
  factoryLinearStageRoutingUpdateSchema,
  factoryLinearStageRoutingViewSchema,
  linearRoutingUpdateSchema,
  linearStatusMappingsSchema,
  normalizeStatusMappings,
  type FactoryLinearStageRouting,
  type FactoryLinearStageRoutingUpdateInput,
  type FactoryLinearStageRoutingView,
  type LinearRoutingConfig,
  type LinearRoutingUpdateInput,
  type LinearStatusMappings,
} from "@/lib/linear-routing/contracts";
import type { Database, Tables } from "@/lib/supabase/database.types";

type AdminClient = SupabaseClient<Database>;
type StageRoutingRow = Pick<
  Tables<"factory_linear_stage_routing">,
  "land_stage_id" | "land_stage_slug" | "rework_stage_id" | "rework_stage_slug"
>;

const STAGE_ROUTING_COLUMNS = "land_stage_id, land_stage_slug, rework_stage_id, rework_stage_slug";

function mapStageRouting(row: StageRoutingRow | null | undefined): FactoryLinearStageRouting {
  if (!row) return DEFAULT_FACTORY_LINEAR_STAGE_ROUTING;
  return {
    landStageId: row.land_stage_id,
    landStageSlug: row.land_stage_slug,
    reworkStageId: row.rework_stage_id,
    reworkStageSlug: row.rework_stage_slug,
  };
}

/** Workspace status mappings combined with one factory's stage targets. */
export function combineLinearRouting(
  statusMappings: LinearStatusMappings,
  stageRouting: FactoryLinearStageRouting,
): LinearRoutingConfig {
  return coerceLinearRoutingConfig({
    landStageId: stageRouting.landStageId,
    landStageSlug: stageRouting.landStageSlug,
    reworkStageId: stageRouting.reworkStageId,
    reworkStageSlug: stageRouting.reworkStageSlug,
    statusMappings,
  });
}

/**
 * Reconciliation must never turn a failed/malformed config read into defaults.
 *
 * Read order matters: the workspace row's `updated_at` is the routing version
 * that `apply_linear_session_transition` compares, and every factory
 * stage-routing write advances it. Reading the version first means any factory
 * change after it is caught as stale by the transition.
 */
export async function loadLinearRoutingSnapshot(admin: AdminClient, workspaceId: string) {
  const { data, error } = await admin
    .from("workspace_linear_routing")
    .select("status_mappings, updated_at")
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Linear routing configuration is missing.");
  const statusMappings = linearStatusMappingsSchema.parse(data.status_mappings);
  const { data: rows, error: factoryError } = await admin
    .from("factory_linear_stage_routing")
    .select(`factory_id, ${STAGE_ROUTING_COLUMNS}`)
    .eq("workspace_id", workspaceId);
  if (factoryError) throw factoryError;
  return {
    factories: new Map(
      (rows ?? []).map((row) => [row.factory_id, mapStageRouting(row)] as const),
    ),
    statusMappings,
    updatedAt: data.updated_at,
  };
}

export type LinearRoutingSnapshot = Awaited<ReturnType<typeof loadLinearRoutingSnapshot>>;

/** The routing a session in `factoryId` follows; a factory without a row uses the defaults. */
export function linearRoutingForFactory(snapshot: LinearRoutingSnapshot, factoryId: string) {
  const stageRouting =
    snapshot.factories.get(factoryId) ?? DEFAULT_FACTORY_LINEAR_STAGE_ROUTING;
  return {
    config: linearRoutingUpdateSchema.parse({
      landStageSlug: stageRouting.landStageSlug,
      reworkStageSlug: stageRouting.reworkStageSlug,
      statusMappings: snapshot.statusMappings,
    }),
    // The transition prefers a stable stage id over its slug when one is recorded.
    ...(stageRouting.landStageId || stageRouting.reworkStageId
      ? { stageIds: { land: stageRouting.landStageId, rework: stageRouting.reworkStageId } }
      : {}),
  };
}

export async function saveLinearStatusMappings(input: {
  actorUserId: string;
  admin: AdminClient;
  statusMappings: LinearStatusMappings;
  workspaceId: string;
}): Promise<LinearStatusMappings> {
  const parsed = linearStatusMappingsSchema.parse(input.statusMappings);
  const { data, error } = await input.admin.rpc("save_linear_status_mappings", {
    p_actor_user_id: input.actorUserId,
    p_workspace_id: input.workspaceId,
    p_status_mappings: normalizeStatusMappings(parsed),
  });
  if (error) throw error;
  return coerceLinearRoutingConfig({
    landStageSlug: null,
    reworkStageSlug: "build",
    statusMappings: data.status_mappings,
  }).statusMappings;
}

/** Onboarding: workspace mappings plus the default factory's stage routing, atomically. */
export async function saveLinearRoutingConfig(input: {
  actorUserId: string;
  admin: AdminClient;
  config: LinearRoutingUpdateInput;
  workspaceId: string;
}): Promise<LinearRoutingConfig> {
  const parsed = linearRoutingUpdateSchema.parse(input.config);
  const { data, error } = await input.admin.rpc("save_linear_routing_config", {
    p_actor_user_id: input.actorUserId,
    p_workspace_id: input.workspaceId,
    p_land_slug: parsed.landStageSlug ?? undefined,
    p_rework_slug: parsed.reworkStageSlug,
    p_status_mappings: normalizeStatusMappings(parsed.statusMappings),
    p_check_revision: parsed.expectedFactoryRevisionId !== undefined,
    p_expected_revision_id: parsed.expectedFactoryRevisionId ?? undefined,
  });

  if (error) throw error;
  return coerceLinearRoutingConfig({
    landStageSlug: parsed.landStageSlug,
    reworkStageSlug: parsed.reworkStageSlug,
    statusMappings: data.status_mappings,
  });
}

export async function readFactoryLinearStageRouting(input: {
  actorUserId: string;
  admin: AdminClient;
  factoryId: string;
  workspaceId: string;
}): Promise<FactoryLinearStageRoutingView> {
  const { data, error } = await input.admin.rpc("read_factory_linear_stage_routing", {
    p_actor_user_id: input.actorUserId,
    p_factory_id: input.factoryId,
    p_workspace_id: input.workspaceId,
  });
  if (error) throw error;
  return factoryLinearStageRoutingViewSchema.parse(data);
}

export async function saveFactoryLinearStageRouting(input: {
  actorUserId: string;
  admin: AdminClient;
  factoryId: string;
  routing: FactoryLinearStageRoutingUpdateInput;
  workspaceId: string;
}): Promise<FactoryLinearStageRouting> {
  const parsed = factoryLinearStageRoutingUpdateSchema.parse(input.routing);
  const { data, error } = await input.admin.rpc("save_factory_linear_stage_routing", {
    p_actor_user_id: input.actorUserId,
    p_factory_id: input.factoryId,
    p_workspace_id: input.workspaceId,
    p_land_slug: parsed.landStageSlug ?? undefined,
    p_rework_slug: parsed.reworkStageSlug,
    p_check_revision: parsed.expectedFactoryRevisionId !== undefined,
    p_expected_revision_id: parsed.expectedFactoryRevisionId ?? undefined,
  });
  if (error) throw error;
  return mapStageRouting(data);
}

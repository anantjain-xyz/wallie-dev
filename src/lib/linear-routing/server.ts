import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  classifyLinearStatus,
  DEFAULT_FACTORY_LINEAR_STAGE_ROUTING,
  DEFAULT_LINEAR_ROUTING_CONFIG,
  factoryLinearStageRoutingUpdateSchema,
  factoryLinearStageRoutingViewSchema,
  linearRoutingUpdateSchema,
  linearStatusMappingsSchema,
  normalizeStatusMappings,
  type FactoryLinearStageRouting,
  type FactoryLinearStageRoutingUpdateInput,
  type FactoryLinearStageRoutingView,
  type LinearStatusMappings,
  type ObservedLinearStatus,
} from "@/lib/linear-routing/contracts";
import type { LinearStateObservation } from "@/lib/linear-routing/observations";
import type { Database, Tables, TablesInsert } from "@/lib/supabase/database.types";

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
  const { data: statuses, error: statusError } = await admin
    .from("linear_observed_statuses")
    .select("linear_state_id, status_name, mapped_names, observed_at")
    .eq("workspace_id", workspaceId);
  if (statusError) throw statusError;
  return {
    /** Earlier names by Linear status ID, so a renamed status keeps its action. */
    observedStatuses: new Map(
      (statuses ?? []).map((row): [string, ObservedLinearStatus & { observedAt: string }] => [
        row.linear_state_id,
        { mappedNames: row.mapped_names, name: row.status_name, observedAt: row.observed_at },
      ]),
    ),
    factories: new Map((rows ?? []).map((row) => [row.factory_id, mapStageRouting(row)] as const)),
    statusMappings,
    updatedAt: data.updated_at,
  };
}

export type LinearRoutingSnapshot = Awaited<ReturnType<typeof loadLinearRoutingSnapshot>>;

/** The routing a session in `factoryId` follows; a factory without a row uses the defaults. */
export function linearRoutingForFactory(snapshot: LinearRoutingSnapshot, factoryId: string) {
  const stageRouting = snapshot.factories.get(factoryId) ?? DEFAULT_FACTORY_LINEAR_STAGE_ROUTING;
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

const observedStatusRefreshMs = 24 * 60 * 60_000;

/**
 * Remembers the Linear statuses a sweep saw, by ID. A name that a mapping matches replaces the
 * earlier one. A name that matches nothing leaves the stored one out of the write: this snapshot
 * may be older than what an overlapping sweep has just learned. Unchanged statuses are written
 * once a day.
 */
export async function recordObservedLinearStatuses(
  admin: AdminClient,
  workspaceId: string,
  snapshot: LinearRoutingSnapshot,
  observations: Iterable<Pick<LinearStateObservation, "stateId" | "statusName"> | null>,
): Promise<void> {
  const config = { ...DEFAULT_LINEAR_ROUTING_CONFIG, statusMappings: snapshot.statusMappings };
  const now = Date.now();
  const matched = new Map<string, TablesInsert<"linear_observed_statuses">>();
  const unmatched = new Map<string, TablesInsert<"linear_observed_statuses">>();
  for (const observation of observations) {
    if (!observation) continue;
    const { stateId, statusName } = observation;
    const known = snapshot.observedStatuses.get(stateId);
    const isMatched = classifyLinearStatus(statusName, config).route !== null;
    if (
      known?.name === statusName &&
      (!isMatched || known.mappedNames.join("\n") === statusName) &&
      now - Date.parse(known.observedAt) < observedStatusRefreshMs
    ) {
      continue;
    }
    const row = {
      linear_state_id: stateId,
      observed_at: new Date(now).toISOString(),
      status_name: statusName,
      workspace_id: workspaceId,
    };
    if (isMatched) matched.set(stateId, { ...row, mapped_names: [statusName] });
    else unmatched.set(stateId, row);
  }
  // An upsert updates only the columns that its rows carry, so the two kinds go separately.
  for (const rows of [matched, unmatched]) {
    if (rows.size === 0) continue;
    // One order for every sweep, so two of them cannot wait on each other's rows.
    const ordered = [...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
    const { error } = await admin
      .from("linear_observed_statuses")
      .upsert(ordered, { onConflict: "workspace_id,linear_state_id" });
    if (error) throw error;
  }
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
  return linearStatusMappingsSchema.parse(data.status_mappings);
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

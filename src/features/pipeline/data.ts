import "server-only";

import { z } from "zod";

import { readFactoryPages, type BrowseFactory } from "@/lib/factories/browse";
import { mapOnboardingResumeState } from "@/features/onboarding/flow";
import { encodePipelineDashboardCursor } from "@/features/pipeline/cursor";
import type {
  PipelineDashboardData,
  PipelineDashboardFilters,
  PipelineDashboardLane,
  PipelineDashboardLanePage,
} from "@/features/pipeline/types";
import { PIPELINE_DASHBOARD_PAGE_SIZE } from "@/features/pipeline/types";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { approximatePayloadSizeBytes, withServerTiming } from "@/lib/server-timing";
import type { Database } from "@/lib/supabase/database.types";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

export class PipelineWorkspaceUnavailableError extends Error {
  constructor() {
    super("Workspace not found.");
  }
}

type SupabaseServerClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

type PipelineDashboardCursor = {
  pipelineId: string;
  stageId: string;
};

type PipelineDashboardRpcArgs =
  Database["public"]["Functions"]["get_filtered_pipeline_dashboard_page"]["Args"];

type PipelineDashboardRpcCursor = {
  pipelineId: string;
  stageId: string;
};

type PipelineDashboardRpcLane = Omit<PipelineDashboardLane, "cursor"> & {
  cursor: PipelineDashboardRpcCursor | null;
};

type PipelineDashboardRpcPayload = {
  lanes?: PipelineDashboardRpcLane[];
};

const cursorSchema = z.object({
  pipelineId: z.string().uuid(),
  stageId: z.string().uuid(),
});

export function decodePipelineDashboardCursor(raw: string | null): PipelineDashboardCursor | null {
  if (!raw) return null;

  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

function normalizeLane(lane: PipelineDashboardRpcLane): PipelineDashboardLane {
  return {
    ...(lane.activeCount !== undefined ? { activeCount: lane.activeCount } : {}),
    cards: Array.isArray(lane.cards) ? lane.cards.slice(0, PIPELINE_DASHBOARD_PAGE_SIZE) : [],
    cursor: lane.cursor ? encodePipelineDashboardCursor(lane.cursor) : null,
    description: lane.description,
    ...(lane.factoryName !== undefined ? { factoryName: lane.factoryName } : {}),
    id: lane.id,
    name: lane.name,
    pipeline: lane.pipeline,
    position: lane.position,
    slug: lane.slug,
    totalCount: lane.totalCount,
  };
}

export function normalizePipelineDashboardRpcPayload(payload: unknown) {
  const rpcPayload = (payload ?? {}) as PipelineDashboardRpcPayload;
  return {
    lanes: (rpcPayload.lanes ?? []).map(normalizeLane),
  };
}

export function filterArchivedPipelineDashboardLanes(
  lanes: PipelineDashboardLane[],
  archivedStageIds: ReadonlySet<string>,
): PipelineDashboardLane[] {
  return lanes.filter(
    (lane) => !archivedStageIds.has(lane.id) || (lane.activeCount ?? lane.totalCount) > 0,
  );
}

async function queryPipelineDashboard(
  supabase: SupabaseServerClient,
  args: PipelineDashboardRpcArgs,
) {
  return supabase.rpc("get_filtered_pipeline_dashboard_page", args);
}

function filterArgs(filters: PipelineDashboardFilters | undefined) {
  return {
    ...(filters?.query ? { search_query: filters.query } : {}),
    ...(filters && filters.status !== "all" ? { status_filter: filters.status } : {}),
  };
}

export async function loadPipelineDashboardLanePage({
  factoryId,
  filters,
  pipelineId,
  seenIds,
  stageId,
  supabase,
  workspaceId,
}: {
  factoryId?: string;
  filters?: PipelineDashboardFilters;
  pipelineId: string;
  seenIds: string[];
  stageId: string;
  supabase: SupabaseServerClient;
  workspaceId: string;
}): Promise<PipelineDashboardLanePage | null> {
  let pipeline = supabase
    .from("pipelines")
    .select("factory_id, factories!pipelines_workspace_factory_fkey!inner()")
    .eq("workspace_id", workspaceId)
    .eq("id", pipelineId)
    .eq("factories.status", "active");
  if (factoryId) pipeline = pipeline.eq("factory_id", factoryId);
  const { data: owner, error: ownerError } = await pipeline.maybeSingle();
  if (ownerError) throw ownerError;
  if (!owner) return null;

  const { data, error } = await queryPipelineDashboard(supabase, {
    cursor_seen_ids: seenIds,
    page_limit: PIPELINE_DASHBOARD_PAGE_SIZE,
    target_factory_id: owner.factory_id,
    ...filterArgs(filters),
    target_pipeline_id: pipelineId,
    target_stage_id: stageId,
    target_workspace_id: workspaceId,
  });

  if (error) throw error;
  if (data === null) throw new PipelineWorkspaceUnavailableError();

  const lane = normalizePipelineDashboardRpcPayload(data).lanes[0];
  if (!lane) return null;

  return {
    cards: lane.cards,
    cursor: lane.cursor,
    id: lane.id,
    pipeline: lane.pipeline,
    totalCount: lane.totalCount,
  };
}

/** The bounded authoritative board snapshot used by initial render and recovery. */
export async function loadPipelineDashboardSnapshot({
  factories,
  factoryId,
  filters,
  supabase,
  workspaceId,
}: {
  factories: readonly BrowseFactory[];
  factoryId?: string;
  filters?: PipelineDashboardFilters;
  supabase: SupabaseServerClient;
  workspaceId: string;
}): Promise<
  Pick<PipelineDashboardData, "lanes" | "hasAnySession" | "onboarding" | "overviewFactories">
> {
  const sessions = supabase
    .from("sessions")
    .select("id, factories!sessions_workspace_factory_fkey!inner()")
    .eq("workspace_id", workspaceId)
    .eq("factories.status", "active");
  const archivedStages = supabase
    .from("pipeline_stages")
    .select("id, pipelines!inner(factory_id, factories!pipelines_workspace_factory_fkey!inner())")
    .eq("workspace_id", workspaceId)
    .eq("pipelines.factories.status", "active")
    .not("archived_at", "is", null);
  const [onboardingResult, dashboards, stages, anySessionResult] = await Promise.all([
    supabase
      .from("workspace_onboarding")
      .select("current_step, status")
      .eq("workspace_id", workspaceId)
      .maybeSingle(),
    readFactoryPages(
      factories.map(({ id }) => id),
      (id) =>
        queryPipelineDashboard(supabase, {
          page_limit: PIPELINE_DASHBOARD_PAGE_SIZE,
          target_workspace_id: workspaceId,
          target_factory_id: id,
          ...filterArgs(filters),
        }),
    ),
    factories.length
      ? factoryId
        ? archivedStages.eq("pipelines.factory_id", factoryId)
        : archivedStages
      : null,
    factories.length
      ? (factoryId ? sessions.eq("factory_id", factoryId) : sessions).limit(1)
      : null,
  ]);
  if (onboardingResult.error) throw onboardingResult.error;
  if (stages?.error) throw stages.error;
  if (anySessionResult?.error) throw anySessionResult.error;
  const lanes = filterArchivedPipelineDashboardLanes(
    dashboards.flatMap(({ data, error }, index) => {
      if (error) throw error;
      if (data === null) throw new PipelineWorkspaceUnavailableError();
      const { lanes } = normalizePipelineDashboardRpcPayload(data);
      const { id, name } = factories[index];
      return factoryId ? lanes : lanes.map((lane) => ({ ...lane, factory: { id, name } }));
    }),
    new Set(stages?.data?.map(({ id }) => id)),
  );
  return {
    hasAnySession: (anySessionResult?.data?.length ?? 0) > 0,
    onboarding: mapOnboardingResumeState(onboardingResult.data),
    lanes,
    ...(factoryId ? {} : { overviewFactories: factories.map(({ id, name }) => ({ id, name })) }),
  };
}

export async function loadPipelineDashboardData(
  workspaceSlug: string,
  factories: readonly BrowseFactory[],
  factoryId?: string,
): Promise<PipelineDashboardData> {
  return withServerTiming(
    "pipeline.dashboard",
    { pageSize: PIPELINE_DASHBOARD_PAGE_SIZE, workspaceSlug },
    async (timing) => {
      const { currentMember, supabase, workspace } = await timing.segment(
        "auth-workspace-context",
        () => loadAuthenticatedWorkspaceContext(workspaceSlug),
        (context) => ({ rows: 1, workspaceId: context.workspace.id }),
      );

      const snapshot = await timing.segment(
        "pipeline.snapshot",
        () =>
          loadPipelineDashboardSnapshot({
            factories,
            factoryId,
            supabase,
            workspaceId: workspace.id,
          }),
        (snapshot) => ({
          payloadBytes: approximatePayloadSizeBytes(snapshot),
          rows: snapshot.lanes.reduce((count, lane) => count + lane.cards.length, 0),
        }),
      );

      const result: PipelineDashboardData = {
        ...snapshot,
        canManageSetup: isWorkspaceOperator(currentMember),
        ...(factoryId ? { factoryId } : {}),
        workspace: {
          id: workspace.id,
          name: workspace.name,
          slug: workspace.slug,
        },
      };

      await timing.segment("pipeline.rsc-payload", () => result, {
        payloadBytes: approximatePayloadSizeBytes(result),
        rows: result.lanes.reduce((count, lane) => count + lane.cards.length, 0),
      });

      return result;
    },
  );
}

export type {
  PipelineDashboardData,
  PipelineDashboardLane,
  PipelineDashboardLanePage,
} from "@/features/pipeline/types";

import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { listFactoryAutomations } from "@/lib/factory-automations/service";
import { FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION } from "@/lib/factory-definitions/schema";
import {
  selectCurrentFactoryActivation,
  selectFactoryBaselinePipeline,
  selectStoredFactoryDefinition,
} from "@/lib/factory-definitions/storage";
import { readVerifiedFactoryDefinition } from "@/lib/factory-definitions/stored-definition";
import { loadWorkflowDirectory } from "@/lib/factory-workflows/directory";
import type { Database } from "@/lib/supabase/database.types";

type Client = SupabaseClient<Database>;

export type FactoryOverviewWorkflowPreview = {
  workflowId: string;
  displayName: string;
  publishedNumber: number | null;
  intake: "eligible" | "definition_changed" | "unavailable" | null;
};

export type FactoryOverviewData = {
  published: {
    activationNumber: number;
    digest: string;
    repositoryName: string | null;
    sandboxProvider: string;
    agentProvider: string;
    agentModel: string;
    stageNames: string[];
    pinnedImplementationAgent: boolean;
    pinnedContextCount: number;
    pinnedScorersCount: number;
    pinnedSkillsCount: number;
    pinnedMcpCount: number;
    hasExecutionGrant: boolean;
  } | null;
  hasDraft: boolean;
  defaultStageNames: string[];
  agentsCount: number | null;
  scorersCount: number | null;
  workflows: {
    total: number;
    publishedCount: number;
    hasMore: boolean;
    items: FactoryOverviewWorkflowPreview[];
  } | null;
  automations: {
    total: number;
    activeCount: number;
    hasMore: boolean;
  } | null;
  contextCount: number | null;
  memory: {
    approvedCount: number;
    pendingReviewCount: number;
  } | null;
  activeGrantsCount: number | null;
};

export async function loadDefaultWorkflowStageNames(
  supabase: Client,
  workspaceId: string,
  factory: { id: string; is_default: boolean },
  publishedStages?: readonly { name: string }[],
): Promise<string[]> {
  if (publishedStages?.length) {
    return publishedStages.map(({ name }) => name.trim()).filter(Boolean);
  }
  const { data: pipeline } = await selectFactoryBaselinePipeline(supabase, workspaceId, factory);
  if (!pipeline) return [];
  const { data: stages } = await supabase
    .from("pipeline_stages")
    .select("name")
    .eq("workspace_id", workspaceId)
    .eq("pipeline_id", pipeline.id)
    .is("archived_at", null)
    .order("position", { ascending: true });
  return (stages ?? []).map(({ name }) => name.trim()).filter(Boolean);
}

export async function loadFactoryOverviewData(
  supabase: Client,
  {
    workspaceId,
    factory,
    canManageDefinition,
  }: {
    workspaceId: string;
    factory: FactorySelectionOption;
    canManageDefinition: boolean;
  },
): Promise<FactoryOverviewData> {
  const factoryId = factory.id;
  const owner = { workspace_id: workspaceId, factory_id: factoryId };

  const [
    activationResult,
    draftResult,
    agentsCountResult,
    scorersCountResult,
    workflowsResult,
    automationsResult,
    contextCountResult,
    memoryApprovedResult,
    memoryPendingResult,
    grantsCountResult,
  ] = await Promise.all([
    selectCurrentFactoryActivation(supabase, workspaceId, factoryId),
    canManageDefinition
      ? supabase
          .from("factory_definition_drafts")
          .select("id")
          .match(owner)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase.from("factory_agents").select("id", { count: "exact", head: true }).match(owner),
    supabase.from("factory_scorers").select("id", { count: "exact", head: true }).match(owner),
    factory.canManage
      ? loadWorkflowDirectory(supabase, { workspaceId, factoryId }, {}).catch(() => null)
      : Promise.resolve(null),
    factory.canManage
      ? listFactoryAutomations(supabase, { workspaceId, factoryId }).catch(() => null)
      : Promise.resolve(null),
    factory.canManage
      ? supabase
          .from("factory_context_sources")
          .select("id", { count: "exact", head: true })
          .match(owner)
          .is("deleted_at", null)
          .neq("status", "deleted")
      : Promise.resolve({ count: null, error: null }),
    factory.canManage
      ? supabase
          .from("factory_memories")
          .select("id", { count: "exact", head: true })
          .match(owner)
          .is("forgotten_at", null)
          .not("current_revision_id", "is", null)
      : Promise.resolve({ count: null, error: null }),
    factory.canManage
      ? supabase
          .from("factory_memories")
          .select("id", { count: "exact", head: true })
          .match(owner)
          .is("forgotten_at", null)
          .not("pending_revision_id", "is", null)
      : Promise.resolve({ count: null, error: null }),
    factory.canManage
      ? supabase
          .from("factory_execution_grants")
          .select("id", { count: "exact", head: true })
          .match(owner)
          .is("revoked_at", null)
      : Promise.resolve({ count: null, error: null }),
  ]);

  let published: FactoryOverviewData["published"] = null;
  const activation = activationResult.error ? null : activationResult.data;
  if (activation) {
    const { data: revision } = await selectStoredFactoryDefinition(
      supabase,
      workspaceId,
      factoryId,
      { kind: "revision", id: activation.revision_id },
    );
    const verified = revision
      ? readVerifiedFactoryDefinition(revision.definition_json, revision.canonical_digest)
      : null;
    if (revision && verified) {
      const { data: repo } = await supabase
        .from("github_repositories")
        .select("full_name")
        .eq("workspace_id", workspaceId)
        .eq("id", verified.repositoryId)
        .maybeSingle();
      published = {
        activationNumber: activation.activation_number,
        digest: revision.canonical_digest,
        repositoryName: repo?.full_name ?? null,
        sandboxProvider: verified.sandboxProvider,
        agentProvider: verified.agent.provider,
        agentModel: verified.agent.model,
        stageNames: verified.stages.map(({ name }) => name.trim()).filter(Boolean),
        pinnedImplementationAgent: Boolean(verified.implementationAgent),
        pinnedContextCount: verified.contextDocuments?.length ?? 0,
        pinnedScorersCount:
          verified.schemaVersion === FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION
            ? verified.scorerRevisionIds.length
            : 0,
        pinnedSkillsCount: verified.skillIds.length,
        pinnedMcpCount: verified.mcpManifest?.servers.length ?? 0,
        hasExecutionGrant: Boolean(verified.executionGrant),
      };
    }
  }

  const defaultStageNames = published
    ? published.stageNames
    : await loadDefaultWorkflowStageNames(supabase, workspaceId, {
        id: factory.id,
        is_default: factory.isDefault,
      }).catch(() => []);

  const workflows = workflowsResult
    ? {
        total: workflowsResult.workflows.length,
        publishedCount: workflowsResult.workflows.filter(({ publication }) => Boolean(publication))
          .length,
        hasMore: Boolean(workflowsResult.nextAfterId),
        items: workflowsResult.workflows.slice(0, 4).map((workflow) => ({
          workflowId: workflow.workflowId,
          displayName: workflow.displayName,
          publishedNumber: workflow.publication?.number ?? null,
          intake: workflow.publication?.intake ?? null,
        })),
      }
    : null;

  const automations = automationsResult
    ? {
        total: automationsResult.automations.filter(({ archivedAt }) => !archivedAt).length,
        activeCount: automationsResult.automations.filter(
          ({ archivedAt, publishedRevisionId }) => !archivedAt && Boolean(publishedRevisionId),
        ).length,
        hasMore: Boolean(automationsResult.nextCursor),
      }
    : null;

  const memory =
    factory.canManage && !memoryApprovedResult.error && !memoryPendingResult.error
      ? {
          approvedCount: memoryApprovedResult.count ?? 0,
          pendingReviewCount: memoryPendingResult.count ?? 0,
        }
      : null;

  return {
    published,
    hasDraft: Boolean(!draftResult.error && draftResult.data),
    defaultStageNames,
    agentsCount: agentsCountResult.error ? null : (agentsCountResult.count ?? 0),
    scorersCount: scorersCountResult.error ? null : (scorersCountResult.count ?? 0),
    workflows,
    automations,
    contextCount:
      factory.canManage && !contextCountResult.error ? (contextCountResult.count ?? 0) : null,
    memory,
    activeGrantsCount:
      factory.canManage && !grantsCountResult.error ? (grantsCountResult.count ?? 0) : null,
  };
}

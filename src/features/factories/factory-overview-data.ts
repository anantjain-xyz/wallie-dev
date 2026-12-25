import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { AgentProvider } from "@/lib/agent-config/contracts";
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

/** A published workflow that can no longer start sessions, and why. */
export type FactoryOverviewBlockedWorkflow = {
  workflowId: string;
  displayName: string;
  reason: "definition_changed" | "unavailable";
};

export type FactoryOverviewPublishedRelease = {
  activationNumber: number;
  digest: string;
  repositoryName: string | null;
  sandboxProvider: string;
  agentProvider: AgentProvider;
  agentModel: string;
  stageNames: string[];
  pinnedImplementationAgent: boolean;
  pinnedContextCount: number;
  pinnedScorersCount: number;
  pinnedSkillsCount: number;
  pinnedMcpCount: number;
  hasExecutionGrant: boolean;
};

export type FactoryOverviewReleaseState =
  | { kind: "published"; release: FactoryOverviewPublishedRelease }
  | { kind: "unpublished" }
  | { kind: "unavailable" };

export type FactoryOverviewData = {
  release: FactoryOverviewReleaseState;
  /**
   * A draft saved on top of what is live: based on the current release, or on
   * nothing while no release is published. `null` when the lookup failed, so
   * the page cannot say either way. Always false for people who cannot manage
   * the definition (it is not read for them).
   */
  hasDraft: boolean | null;
  defaultStageNames: string[];
  agentsCount: number | null;
  scorersCount: number | null;
  workflows: {
    total: number;
    publishedCount: number;
    hasMore: boolean;
    /** Published workflows on the loaded page that can no longer start sessions. */
    blocked: FactoryOverviewBlockedWorkflow[];
  } | null;
  automations: {
    total: number;
    publishedCount: number;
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
  // eslint-disable-next-line wallie-supabase/no-ignored-query-error -- frozen: a read error is shown as no rows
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
  // One request, awaited twice: the draft lookup needs the live release number.
  const activationPromise = Promise.resolve(
    selectCurrentFactoryActivation(supabase, workspaceId, factoryId),
  );

  const [
    activationResult,
    hasDraft,
    agentsCountResult,
    scorersCountResult,
    workflowsResult,
    automationsResult,
    contextCountResult,
    memoryApprovedResult,
    memoryPendingResult,
    grantsCountResult,
  ] = await Promise.all([
    activationPromise,
    // Runtime & Releases shows the newest draft based on the live release (or
    // on nothing before the first release); match it so a draft that was since
    // published does not read as waiting.
    canManageDefinition
      ? activationPromise.then(async (activation) => {
          if (activation.error) return null;
          const drafts = supabase.from("factory_definition_drafts").select("id").match(owner);
          const draft = await (
            activation.data
              ? drafts.eq("base_activation_number", activation.data.activation_number)
              : drafts.is("base_activation_number", null)
          )
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          return draft.error ? null : Boolean(draft.data);
        })
      : Promise.resolve<boolean | null>(false),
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
          .gt("expires_at", new Date().toISOString())
      : Promise.resolve({ count: null, error: null }),
  ]);

  let release: FactoryOverviewReleaseState;
  if (activationResult.error) {
    release = { kind: "unavailable" };
  } else if (!activationResult.data) {
    release = { kind: "unpublished" };
  } else {
    const activation = activationResult.data;
    const revisionResult = await selectStoredFactoryDefinition(supabase, workspaceId, factoryId, {
      kind: "revision",
      id: activation.revision_id,
    });
    const revision = revisionResult.error ? null : revisionResult.data;
    const verified = revision
      ? readVerifiedFactoryDefinition(revision.definition_json, revision.canonical_digest)
      : null;
    if (!revision || !verified) {
      release = { kind: "unavailable" };
    } else {
      const repoResult = await supabase
        .from("github_repositories")
        .select("full_name")
        .eq("workspace_id", workspaceId)
        .eq("id", verified.repositoryId)
        .maybeSingle();
      release = {
        kind: "published",
        release: {
          activationNumber: activation.activation_number,
          digest: revision.canonical_digest,
          repositoryName: repoResult.error ? null : (repoResult.data?.full_name ?? null),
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
        },
      };
    }
  }

  const defaultStageNames =
    release.kind === "published"
      ? release.release.stageNames
      : release.kind === "unpublished"
        ? await loadDefaultWorkflowStageNames(supabase, workspaceId, {
            id: factory.id,
            is_default: factory.isDefault,
          }).catch(() => [])
        : [];

  const workflows = workflowsResult
    ? {
        total: workflowsResult.workflows.length,
        publishedCount: workflowsResult.workflows.filter(({ publication }) => Boolean(publication))
          .length,
        hasMore: Boolean(workflowsResult.nextAfterId),
        blocked: workflowsResult.workflows.flatMap(({ displayName, publication, workflowId }) =>
          publication && publication.intake !== "eligible"
            ? [{ workflowId, displayName, reason: publication.intake }]
            : [],
        ),
      }
    : null;

  const automations = automationsResult
    ? {
        total: automationsResult.automations.filter(({ archivedAt }) => !archivedAt).length,
        publishedCount: automationsResult.automations.filter(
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
    release,
    hasDraft,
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

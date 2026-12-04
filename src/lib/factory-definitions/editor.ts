import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { loadFactoryRoutingCanaryAlert } from "@/lib/model-routing/canary-alert-storage";
import { loadFactoryRoutingCanary } from "@/lib/model-routing/canary-storage";
import {
  orderRoutingDraftReceipts,
  routingDraftReceiptsSchema,
} from "@/lib/model-routing/draft-contracts";
import { routingQualificationStatusSchema } from "@/lib/model-routing/qualification-status";
import { selectReviewedFactoryRoutingActivation } from "@/lib/model-routing/reviewed-activation";
import { loadWorkspaceSandboxOverview } from "@/lib/sandbox-connections/server";
import type { Database } from "@/lib/supabase/database.types";

import { loadFactoryDefinitionCatalog, loadFactoryDefinitionRepositories } from "./authority";
import { compileFactoryDefinition, factoryComponentRevisionsForSource } from "./compiler";
import type {
  FactoryEditorContent,
  FactoryEditorDocument,
  FactoryEditorPreviewRequest,
  FactoryEditorSnapshot,
} from "./editor-contracts";
import {
  invalidDefinition,
  mutationError,
  type FactoryDefinitionMutationFailure,
} from "./mutations";
import { emptyFactorySetupSourceSchema, serialFactoryDefinitionSchema } from "./schema";
import {
  catalogForStoredFactoryDefinition,
  latestFactoryDraft,
  loadStageAnchors,
  projectFactoryStageArchive,
  readFactorySettingsMetadata,
} from "./settings-persistence";
import { loadSettingsBaseline, type FactoryBaselineSetup } from "./settings-baseline";
import {
  selectCurrentFactoryActivation,
  selectFactory,
  selectFactoryBaselinePipeline,
  selectStoredFactoryDefinition,
  type FactoryDefinitionTarget,
} from "./storage";
import { factoryDefinitionFromBundle, readCompiledFactoryDefinition } from "./stored-definition";

type Client = SupabaseClient<Database>;

async function loadEditorHead(client: Client, workspaceId: string, factoryId?: string) {
  const { data: factory, error: factoryError } = await selectFactory(
    client,
    workspaceId,
    factoryId,
  );
  if (factoryError) throw factoryError;
  if (!factory) return null;

  const { data: activation, error: activationError } = await selectCurrentFactoryActivation(
    client,
    workspaceId,
    factory.id,
  );
  if (activationError) throw activationError;
  const activationNumber = activation?.activation_number ?? 0;
  const { data: draft, error: draftError } = await latestFactoryDraft(
    client,
    workspaceId,
    factory.id,
    activationNumber,
  );
  if (draftError) throw draftError;
  return { factory, activation, activationNumber, draft };
}

async function editorDocument(
  client: Client,
  scope: { workspaceId: string; factoryId: string },
  row: {
    id: string;
    definition_json: string;
    canonical_digest: string;
    created_at: string;
    source_draft_id?: string | null;
    routing_evidence_source_draft_id?: string | null;
    settings_metadata?: unknown;
  },
  kind: FactoryDefinitionTarget["kind"],
): Promise<FactoryEditorDocument> {
  const bundle = readCompiledFactoryDefinition(row.definition_json);
  if (!bundle) throw new Error("Stored factory definition is invalid.");
  const document: FactoryEditorDocument = {
    id: row.id,
    kind,
    createdAt: row.created_at,
    digest: row.canonical_digest,
    sourceDraftId: row.source_draft_id ?? null,
    source: factoryDefinitionFromBundle(bundle),
    bundle,
  };
  if (kind === "draft") {
    const { pipelineName, executionPolicy, deliveryPolicy } = readFactorySettingsMetadata(
      row.settings_metadata,
    );
    if (pipelineName) document.pipelineName = pipelineName;
    const execution =
      executionPolicy?.id === bundle.executionPolicyRevisionId
        ? executionPolicy.requirements
        : undefined;
    const delivery =
      deliveryPolicy?.id === bundle.deliveryPolicyRevisionId
        ? deliveryPolicy.requirements
        : undefined;
    if (execution || delivery) document.stagedPolicies = { execution, delivery };
  }
  if (kind === "draft" && bundle.modelRouting) {
    const evidenceDraftIds = [row.id];
    if (row.routing_evidence_source_draft_id)
      evidenceDraftIds.push(row.routing_evidence_source_draft_id);
    const { data, error } = await client
      .from("factory_routing_draft_evidence")
      .select("draft_id, evidence")
      .eq("workspace_id", scope.workspaceId)
      .eq("factory_id", scope.factoryId)
      .in("draft_id", evidenceDraftIds);
    if (error) throw error;
    // A draft holds its receipts itself, or carries every receipt of the
    // earlier draft it names. Its own rows win, as in the database readers.
    const own = data.filter(({ draft_id }) => draft_id === row.id);
    const retained = own.length > 0 ? own : data;
    if (retained.length > 0) {
      document.routingDraftReceipts = orderRoutingDraftReceipts(
        routingDraftReceiptsSchema.parse(retained.map(({ evidence }) => evidence)),
        bundle.modelRouting.rules.map(({ id }) => id),
      );
    }
  }
  return document;
}

async function readEditorDocument(
  client: Client,
  workspaceId: string,
  factoryId: string,
  target: FactoryDefinitionTarget,
): Promise<FactoryEditorDocument | null> {
  const { data, error } = await selectStoredFactoryDefinition(
    client,
    workspaceId,
    factoryId,
    target,
  );
  if (error) throw error;
  return data ? editorDocument(client, { workspaceId, factoryId }, data, target.kind) : null;
}

async function withRoutingQualification(
  client: Client,
  workspaceId: string,
  factoryId: string,
  document: FactoryEditorDocument,
  activationNumber?: number,
): Promise<FactoryEditorDocument> {
  const target =
    document.kind === "draft"
      ? { p_draft_id: document.id }
      : activationNumber
        ? { p_activation_number: activationNumber }
        : null;
  if (!document.bundle.modelRouting || !target) return document;

  const { data, error } = await client.rpc("get_factory_routing_qualification_status", {
    p_workspace_id: workspaceId,
    p_factory_id: factoryId,
    ...target,
  });
  if (error) throw error;
  if (!data) return document;
  const routingQualification = routingQualificationStatusSchema.parse(data);
  const matchesTarget =
    document.kind === "draft"
      ? routingQualification.draftId === document.id
      : routingQualification.revisionId === document.id &&
        routingQualification.activationNumber === activationNumber;
  if (!matchesTarget || routingQualification.definitionDigest !== document.digest) {
    throw new Error("The routing qualification describes a different definition.");
  }
  return { ...document, routingQualification };
}

export async function loadFactoryEditorDocument(
  client: Client,
  workspaceId: string,
  target: FactoryDefinitionTarget,
  factoryId?: string,
  activationNumber?: number,
  includeActivationEvidence = false,
): Promise<FactoryEditorDocument | null> {
  const { data: factory, error } = await selectFactory(client, workspaceId, factoryId);
  if (error) throw error;
  if (!factory) return null;
  const document = await readEditorDocument(client, workspaceId, factory.id, target);
  if (!document) return null;
  if (target.kind === "draft") {
    return withRoutingQualification(client, workspaceId, factory.id, document);
  }

  const activations = client
    .from("factory_definition_activations")
    .select("activation_number")
    .eq("workspace_id", workspaceId)
    .eq("factory_id", factory.id)
    .eq("revision_id", target.id);
  const { data, error: activationError } = await (activationNumber
    ? activations.eq("activation_number", activationNumber).maybeSingle()
    : activations.order("activation_number", { ascending: false }).limit(1).maybeSingle());
  if (activationError) throw activationError;
  if (!data) return activationNumber ? null : document;
  const qualified = await withRoutingQualification(
    client,
    workspaceId,
    factory.id,
    { ...document, activationNumber: data.activation_number },
    data.activation_number,
  );
  if (!includeActivationEvidence) return qualified;
  const scope = { workspaceId, factoryId: factory.id, activationNumber: data.activation_number };
  const [rollback, reviewed, canary] = await Promise.all([
    client
      .from("factory_routing_rollbacks")
      .select("target_activation_number")
      .eq("workspace_id", workspaceId)
      .eq("factory_id", factory.id)
      .eq("activation_number", scope.activationNumber)
      .maybeSingle(),
    selectReviewedFactoryRoutingActivation(client, scope),
    loadFactoryRoutingCanary(client, scope),
  ]);
  if (rollback.error) throw rollback.error;
  if (reviewed.error) throw reviewed.error;
  return {
    ...qualified,
    activationEvidence: {
      rollbackTargetActivationNumber: rollback.data?.target_activation_number ?? null,
      routingMode: reviewed.data ? ("active" as const) : ("shadow" as const),
      canary,
    },
  };
}

async function loadEditorBaseline(
  client: Client,
  workspaceId: string,
  factory: { id: string; is_default: boolean },
  setup: FactoryBaselineSetup | undefined,
) {
  const { data: livePipeline, error } = await selectFactoryBaselinePipeline(
    client,
    workspaceId,
    factory,
  );
  if (error) throw error;
  let pipeline = livePipeline;
  if (!pipeline && setup) {
    const fallback = await client
      .from("pipelines")
      .select("id, name, is_default, operating_rules_md")
      .eq("workspace_id", workspaceId)
      .eq("factory_id", factory.id)
      .order("created_at")
      .order("id")
      .limit(1)
      .maybeSingle();
    if (fallback.error) throw fallback.error;
    pipeline = fallback.data;
  }
  if (!pipeline) return { baseline: null, pipeline: null };

  const stages = await loadStageAnchors(client, workspaceId, pipeline.id);
  const pipelineState = { row: pipeline, stages };
  if (setup && !setup.repositories.length) return { baseline: null, pipeline: pipelineState };
  const bundle = await loadSettingsBaseline(
    client,
    workspaceId,
    pipeline.id,
    stages,
    pipeline.operating_rules_md,
    factory,
    setup,
  );
  if (!bundle) return { baseline: null, pipeline: pipelineState };

  // The live baseline seeds authoring. The compiler checks current authority when it is previewed.
  const schema = bundle.stages.length
    ? serialFactoryDefinitionSchema
    : emptyFactorySetupSourceSchema;
  const source = schema.safeParse(factoryDefinitionFromBundle(bundle));
  return { baseline: source.success ? { source: source.data } : null, pipeline: pipelineState };
}

async function loadEditorPipeline(
  client: Client,
  workspaceId: string,
  factoryId: string,
  pipelineId: string,
) {
  const { data: row, error } = await client
    .from("pipelines")
    .select("id, name, is_default, operating_rules_md")
    .eq("workspace_id", workspaceId)
    .eq("factory_id", factoryId)
    .eq("id", pipelineId)
    .maybeSingle();
  if (error) throw error;
  return row ? { row, stages: await loadStageAnchors(client, workspaceId, row.id) } : null;
}

export async function loadFactoryEditorSnapshot(
  client: Client,
  workspaceId: string,
  factoryId?: string,
): Promise<FactoryEditorSnapshot | null> {
  const head = await loadEditorHead(client, workspaceId, factoryId);
  if (!head) return null;
  const { activation, activationNumber, draft, factory } = head;
  const [published, workingDraft, sandbox, repositories] = await Promise.all([
    activation
      ? readEditorDocument(client, workspaceId, factory.id, {
          kind: "revision",
          id: activation.revision_id,
        })
      : null,
    draft ? editorDocument(client, { workspaceId, factoryId: factory.id }, draft, "draft") : null,
    loadWorkspaceSandboxOverview(client, workspaceId),
    factory.is_default ? null : loadFactoryDefinitionRepositories(client, workspaceId, factory.id),
  ]);
  // If the workspace is deleted during the load, the observed activation can no longer be resolved.
  if (activation && !published) return null;
  const readySandboxProviders = sandbox.enabledProviders.filter(
    (provider) => sandbox.connections[provider]?.status === "connected",
  );
  const initialSandboxProvider = readySandboxProviders.includes(sandbox.activeProvider)
    ? sandbox.activeProvider
    : (readySandboxProviders[0] ?? sandbox.activeProvider);
  const working = workingDraft ?? published;
  const setupPipelineId = published?.bundle.pipelineId ?? workingDraft?.bundle.pipelineId;
  const [baselineSetup, workingPipeline, publishedMetadata, otherSetupPipeline] = await Promise.all(
    [
      !activation && !draft
        ? loadEditorBaseline(
            client,
            workspaceId,
            factory,
            repositories ? { repositories, sandboxProvider: initialSandboxProvider } : undefined,
          )
        : null,
      working
        ? loadEditorPipeline(client, workspaceId, factory.id, working.bundle.pipelineId)
        : null,
      !draft && published?.sourceDraftId
        ? client
            .from("factory_definition_drafts")
            .select("settings_metadata")
            .eq("workspace_id", workspaceId)
            .eq("factory_id", factory.id)
            .eq("id", published.sourceDraftId)
            .maybeSingle()
        : null,
      repositories && setupPipelineId && setupPipelineId !== working?.bundle.pipelineId
        ? client
            .from("pipelines")
            .select("id")
            .eq("workspace_id", workspaceId)
            .eq("factory_id", factory.id)
            .eq("id", setupPipelineId)
            .maybeSingle()
        : null,
    ],
  );
  if (otherSetupPipeline?.error) throw otherSetupPipeline.error;
  if (publishedMetadata?.error) throw publishedMetadata.error;
  const pipeline = baselineSetup?.pipeline ?? workingPipeline;
  const pipelineAvailable = Boolean(otherSetupPipeline ? otherSetupPipeline.data : pipeline);
  const remainingPipeline =
    repositories && setupPipelineId && !pipelineAvailable
      ? await client
          .from("pipelines")
          .select("id")
          .eq("workspace_id", workspaceId)
          .eq("factory_id", factory.id)
          .limit(1)
          .maybeSingle()
      : null;
  if (remainingPipeline?.error) throw remainingPipeline.error;
  const metadata = readFactorySettingsMetadata(
    draft?.settings_metadata ?? publishedMetadata?.data?.settings_metadata,
  );
  let defaultPipelineState: FactoryEditorSnapshot["defaultPipeline"];
  if (factory.is_default) {
    let defaultPipeline = pipeline?.row.is_default ? pipeline : null;
    if (!defaultPipeline && working) {
      const { data, error } = await selectFactoryBaselinePipeline(client, workspaceId, factory);
      if (error) throw error;
      if (data)
        defaultPipeline = {
          row: data,
          stages: await loadStageAnchors(client, workspaceId, data.id),
        };
    }
    defaultPipelineState = defaultPipeline
      ? {
          id: defaultPipeline.row.id,
          hasActiveStages: defaultPipeline.stages.some(({ archived_at }) => !archived_at),
        }
      : null;
  }
  let routingMode: FactoryEditorSnapshot["routingMode"];
  let routingCanary: FactoryEditorSnapshot["routingCanary"];
  let routingCanaryAlertId: FactoryEditorSnapshot["routingCanaryAlertId"];
  if (published?.bundle.modelRouting) {
    const scope = { workspaceId, factoryId: factory.id, activationNumber };
    const [review, canary] = await Promise.all([
      selectReviewedFactoryRoutingActivation(client, scope),
      loadFactoryRoutingCanary(client, scope),
    ]);
    if (review.error) throw review.error;
    routingMode = review.data ? "active" : "shadow";
    routingCanary = canary ?? undefined;
    if (canary) {
      const alert = await loadFactoryRoutingCanaryAlert(client, {
        workspaceId,
        factoryId: factory.id,
        canaryId: canary.id,
      });
      routingCanaryAlertId = alert?.id;
    }
  }
  const [publishedDefinition, draftDefinition] = await Promise.all([
    published
      ? withRoutingQualification(client, workspaceId, factory.id, published, activationNumber)
      : null,
    workingDraft ? withRoutingQualification(client, workspaceId, factory.id, workingDraft) : null,
  ]);
  return {
    activationNumber,
    ...(routingMode ? { routingMode } : {}),
    ...(routingCanary ? { routingCanary } : {}),
    ...(routingCanaryAlertId ? { routingCanaryAlertId } : {}),
    published: publishedDefinition,
    draft: draftDefinition,
    baseline: baselineSetup?.baseline ?? null,
    readySandboxProviders,
    sandboxProviders: sandbox.enabledProviders.map((provider) => {
      const connection = sandbox.connections[provider];
      return {
        provider,
        connectionRevision:
          connection?.status === "connected" ? (connection.connectionRevision ?? null) : null,
      };
    }),
    ...(factory.is_default ? { defaultPipeline: defaultPipelineState } : {}),
    ...(pipeline
      ? {
          pipeline: {
            id: pipeline.row.id,
            name: workingDraft?.pipelineName ?? pipeline.row.name,
            liveName: pipeline.row.name,
            archivedStages: projectFactoryStageArchive(
              pipeline.stages,
              metadata.archivedStages ?? [],
              working?.source.stages ?? baselineSetup?.baseline?.source.stages ?? [],
            ),
          },
        }
      : {}),
    ...(repositories
      ? {
          setup: {
            repositories: repositories
              .map(({ id, full_name }) => ({ id, fullName: full_name }))
              .sort((left, right) => left.fullName.localeCompare(right.fullName)),
            hasPipeline: pipelineAvailable || Boolean(remainingPipeline?.data),
            pipelineAvailable,
            enabledSandboxProviders: sandbox.enabledProviders,
          },
        }
      : {}),
  };
}

export async function previewFactoryEditorDefinition(
  client: Client,
  workspaceId: string,
  request: FactoryEditorPreviewRequest,
  factoryId?: string,
): Promise<{ ok: true; content: FactoryEditorContent } | FactoryDefinitionMutationFailure> {
  const head = await loadEditorHead(client, workspaceId, factoryId);
  if (!head) return mutationError({ code: "P0002" });
  if (
    head.activationNumber !== request.expectedActivationNumber ||
    (head.draft?.id ?? null) !== request.expectedDraftId
  ) {
    return mutationError({
      code: "PT409",
      message: "The factory draft or active revision changed. Reload before previewing.",
    });
  }

  const catalog = await loadFactoryDefinitionCatalog(client, {
    workspaceId,
    factoryId: head.factory.id,
    ...factoryComponentRevisionsForSource(request.source),
  });
  const compiled = compileFactoryDefinition(
    request.source,
    head.draft ? catalogForStoredFactoryDefinition(catalog, head.draft) : catalog,
  );
  if (!compiled.ok) return invalidDefinition(compiled.diagnostics);
  return {
    ok: true,
    content: {
      source: factoryDefinitionFromBundle(compiled.bundle),
      bundle: compiled.bundle,
      digest: compiled.canonicalDigest,
    },
  };
}

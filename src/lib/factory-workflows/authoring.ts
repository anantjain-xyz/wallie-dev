import "server-only";

import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { serializeFactoryDefinition } from "@/lib/factory-definitions/serialization";
import { readVerifiedFactoryDefinition } from "@/lib/factory-definitions/stored-definition";
import {
  canonicalizeWorkflowGraph,
  compileWorkflowGraph,
} from "@/lib/factory-definitions/workflow-compiler";
import {
  workflowGraphSchema,
  type WorkflowDiagnostic,
} from "@/lib/factory-definitions/workflow-schema";
import { validateWorkflowTopology } from "@/lib/factory-definitions/workflow-topology";
import type { Database } from "@/lib/supabase/database.types";

import {
  createWorkflowAuthoringSchema,
  workflowAuthoringGraphSchema,
  workflowAuthoringListSchema,
  workflowAuthoringSnapshotSchema,
  workflowDeleteReceiptSchema,
  workflowPublishReceiptSchema,
  workflowSaveReceiptSchema,
  type WorkflowAuthoringCommand,
  type WorkflowBaseDefinition,
} from "./authoring-contracts";
import {
  loadProductDeliveryPublishBlockers,
  loadWorkflowGraphReferences,
  loadWorkflowPrimaryGrant,
} from "./reference-catalog";
import type { WorkflowTemplateRevision } from "./workflow-templates";

type Client = SupabaseClient<Database>;
type FactoryScope = { workspaceId: string; factoryId: string };
type WorkflowScope = FactoryScope & { workflowId: string };
type Author = WorkflowScope & { actorUserId: string };

export async function listWorkflowAuthoring(client: Client, scope: FactoryScope, afterId?: string) {
  const { data, error } = await client.rpc("list_factory_workflow_authoring", {
    p_workspace_id: scope.workspaceId,
    p_factory_id: scope.factoryId,
    ...(afterId ? { p_after_id: afterId } : {}),
  });
  if (error) throw error;
  if (!data) return null;
  const { workflows } = workflowAuthoringListSchema.parse(data);
  return {
    workflows: workflows.slice(0, 50),
    nextAfterId: workflows.length > 50 ? workflows[49]?.workflowId : undefined,
  };
}

export async function createWorkflowAuthoring(
  admin: Client,
  scope: Author,
  displayName: string,
  template?: WorkflowTemplateRevision,
) {
  const { data, error } = await admin.rpc("create_factory_workflow_authoring", {
    p_workspace_id: scope.workspaceId,
    p_factory_id: scope.factoryId,
    p_actor_user_id: scope.actorUserId,
    p_workflow_id: scope.workflowId,
    p_display_name: displayName,
    ...(template ? { p_template_id: template.id, p_template_version: template.version } : {}),
  });
  if (error) throw error;
  return createWorkflowAuthoringSchema.parse({ workflowId: data, displayName, template });
}

export async function readWorkflowAuthoring(
  client: Client,
  scope: WorkflowScope,
  draftId?: string,
) {
  const { data, error } = await client.rpc("read_factory_workflow_authoring", {
    p_workspace_id: scope.workspaceId,
    p_factory_id: scope.factoryId,
    p_workflow_id: scope.workflowId,
    ...(draftId ? { p_selected_draft_id: draftId } : {}),
  });
  if (error) throw error;
  return data ? workflowAuthoringSnapshotSchema.parse(data) : null;
}

async function compileScopedWorkflow(
  admin: Client,
  scope: WorkflowScope,
  base: WorkflowBaseDefinition,
  input: unknown,
  productDelivery: boolean,
) {
  const { workspaceId, factoryId } = scope;
  const source = { kind: "structured", value: input } as const;
  const parsed = workflowGraphSchema.safeParse(input);
  if (!parsed.success) {
    return compileWorkflowGraph(source, { workspaceId, agentPromptRevisions: [], approvers: [] });
  }
  const graph = parsed.data;
  const { data: revision, error } = await admin
    .from("factory_definition_revisions")
    .select("definition_json")
    .eq("workspace_id", workspaceId)
    .eq("factory_id", factoryId)
    .eq("id", base.revisionId)
    .eq("canonical_digest", base.digest)
    .maybeSingle();
  if (error) throw error;
  const definition =
    revision && readVerifiedFactoryDefinition(revision.definition_json, base.digest);
  if (!definition) return null;

  if (productDelivery) {
    const blockers = await loadProductDeliveryPublishBlockers(
      { supabase: admin, ...scope },
      definition,
    );
    if (blockers.length) {
      const diagnostics = blockers.map(
        ({ message }) =>
          ({
            code: "missing_reference",
            path: [],
            message,
          }) satisfies WorkflowDiagnostic,
      );
      return { ok: false, diagnostics } as const;
    }
  }

  const { executionGrant, repositoryId, executionPolicyRevisionId } = definition;
  const secondary = Object.values(graph.repositorySets ?? {}).flat();
  const declaredGrants = new Set(graph.grants.map(({ id }) => id));
  const secondaryIds = [
    ...new Set(
      secondary.flatMap(({ writerGrant }) =>
        declaredGrants.has(writerGrant.id) ? [writerGrant.id] : [],
      ),
    ),
  ];
  const [references, grant, writerResult] = await Promise.all([
    loadWorkflowGraphReferences(admin, { workspaceId, factoryId, graph }),
    graph.grants.length
      ? loadWorkflowPrimaryGrant({ supabase: admin, ...scope }, definition)
      : null,
    executionGrant && repositoryId && executionPolicyRevisionId && secondaryIds.length
      ? admin
          .from("factory_execution_grants")
          .select("id, version, workspace_id, github_repository_id")
          .eq("workspace_id", workspaceId)
          .eq("factory_id", factoryId)
          .eq("execution_policy_revision_id", executionPolicyRevisionId)
          .in("id", secondaryIds)
          .neq("github_repository_id", repositoryId)
          .is("revoked_at", null)
          .gt("expires_at", new Date().toISOString())
      : { data: [], error: null },
  ]);
  if (writerResult.error) throw writerResult.error;
  const writerGrants = (writerResult.data ?? []).filter((row) =>
    secondary.some(
      ({ repositoryId: targetRepository, writerGrant }) =>
        row.id === writerGrant.id &&
        row.version === writerGrant.version &&
        row.github_repository_id === targetRepository,
    ),
  );
  return compileWorkflowGraph(source, {
    workspaceId,
    ...references,
    approvedGrants: [...(grant ? [grant] : []), ...writerGrants].map(
      ({ id, version, workspace_id }) => ({ id, version, workspaceId: workspace_id }),
    ),
  });
}

function compileProductDeliveryDraft(graph: unknown) {
  const parsed = workflowAuthoringGraphSchema.safeParse(graph);
  if (!parsed.success) {
    const diagnostics = parsed.error.issues.map(
      ({ path, message }) =>
        ({
          code: "invalid_schema",
          path,
          message,
        }) satisfies WorkflowDiagnostic,
    );
    return { ok: false, diagnostics } as const;
  }
  const diagnostics = validateWorkflowTopology(parsed.data, {
    allowUnassignedDelegationTargets: true,
  });
  if (diagnostics.length) return { ok: false, diagnostics } as const;
  return {
    ok: true,
    ...serializeFactoryDefinition(canonicalizeWorkflowGraph(parsed.data)),
  } as const;
}

function sameBase(left: WorkflowBaseDefinition | null, right: WorkflowBaseDefinition) {
  return (
    left?.activationId === right.activationId &&
    left.revisionId === right.revisionId &&
    left.digest === right.digest
  );
}

function workflowDeleteFingerprint(requestId: string, workflowId: string) {
  return createHash("sha256")
    .update(JSON.stringify({ action: "delete", requestId, workflowId }))
    .digest("hex");
}

function workflowAuthoringFingerprint(
  command: Exclude<WorkflowAuthoringCommand, { action: "delete" }>,
) {
  if (command.action === "publish") return serializeFactoryDefinition(command).canonicalDigest;
  const graph = workflowAuthoringGraphSchema.safeParse(command.graph);
  return graph.success
    ? serializeFactoryDefinition({ ...command, graph: graph.data }).canonicalDigest
    : null;
}

export async function readWorkflowAuthoringReceipt(
  admin: Client,
  scope: Author,
  command: WorkflowAuthoringCommand,
) {
  if (command.action === "delete") return null;
  const requestFingerprint = workflowAuthoringFingerprint(command);
  if (!requestFingerprint) return null;
  const { data, error } = await admin.rpc("find_factory_workflow_authoring_receipt", {
    p_workspace_id: scope.workspaceId,
    p_factory_id: scope.factoryId,
    p_workflow_id: scope.workflowId,
    p_actor_user_id: scope.actorUserId,
    p_request_id: command.requestId,
    p_action: command.action,
    p_request_fingerprint: requestFingerprint,
  });
  if (error) throw error;
  if (!data) return null;
  return command.action === "save"
    ? ({ ok: true, action: "save", receipt: workflowSaveReceiptSchema.parse(data) } as const)
    : ({
        ok: true,
        action: "publish",
        receipt: workflowPublishReceiptSchema.parse(data),
      } as const);
}

export async function mutateWorkflowAuthoring(
  reader: Client,
  createAdmin: () => Client,
  scope: Author,
  command: WorkflowAuthoringCommand,
) {
  if (command.action === "delete") {
    const current = await readWorkflowAuthoring(reader, scope);
    if (current?.activationId || current?.publishedDraftId) {
      return {
        ok: false,
        status: 409,
        error: "A published workflow cannot be deleted.",
      } as const;
    }
    // A hidden read is not proof the draft is gone. The discard RPC replays the
    // same request and rejects a workflow the caller can no longer manage.
    const { data, error } = await createAdmin().rpc("discard_factory_workflow_authoring", {
      p_workspace_id: scope.workspaceId,
      p_factory_id: scope.factoryId,
      p_actor_user_id: scope.actorUserId,
      p_workflow_id: scope.workflowId,
      p_request_id: command.requestId,
      p_request_fingerprint: workflowDeleteFingerprint(command.requestId, scope.workflowId),
    });
    if (error) throw error;
    return {
      ok: true,
      action: "delete",
      receipt: workflowDeleteReceiptSchema.parse(data),
    } as const;
  }
  // The same signed-in, scoped read covers exact historical selection and current manager authority.
  const snapshot = await readWorkflowAuthoring(
    reader,
    scope,
    command.action === "publish" ? command.expected.draftId : undefined,
  );
  if (!snapshot) return { ok: false, status: 404, error: "Workflow draft not found." } as const;
  const { baseDefinition: base } = command.expected;
  const admin = createAdmin();
  const requestFingerprint = workflowAuthoringFingerprint(command);
  const findReceipt = () => readWorkflowAuthoringReceipt(admin, scope, command);
  const existing = await findReceipt();
  if (existing) return existing;
  if (
    command.action === "publish" &&
    !sameBase(snapshot.selectedDraftBaseDefinition, command.expected.baseDefinition)
  ) {
    return {
      ok: false,
      status: 409,
      error: "Rebase the workflow draft before publication.",
    } as const;
  }
  const graph = command.action === "save" ? command.graph : snapshot.selectedDraftGraph;
  const productDelivery = snapshot.template?.id === "product-delivery";
  let compiled:
    | Awaited<ReturnType<typeof compileScopedWorkflow>>
    | ReturnType<typeof compileProductDeliveryDraft>;
  try {
    compiled =
      productDelivery && command.action === "save"
        ? compileProductDeliveryDraft(graph)
        : base && (await compileScopedWorkflow(admin, scope, base, graph, productDelivery));
  } catch (error) {
    const committed = await findReceipt();
    if (committed) return committed;
    throw error;
  }
  if (!compiled?.ok) {
    // A concurrent exact request can commit before these live references change.
    const committed = await findReceipt();
    if (committed) return committed;
    if (!compiled)
      return {
        ok: false,
        status: 409,
        error: "The workflow base definition is unavailable.",
      } as const;
    return {
      ok: false,
      status: 422,
      error: "Resolve the workflow diagnostics.",
      diagnostics: compiled.diagnostics,
    } as const;
  }
  if (!requestFingerprint) throw new Error("The compiled workflow command has no fingerprint.");
  const expected = {
    p_workspace_id: scope.workspaceId,
    p_factory_id: scope.factoryId,
    p_workflow_id: scope.workflowId,
    p_actor_user_id: scope.actorUserId,
    p_request_id: command.requestId,
    p_request_fingerprint: requestFingerprint,
    ...(command.expected.activationId
      ? { p_expected_activation_id: command.expected.activationId }
      : {}),
  };
  if (command.action === "save") {
    const { data, error } = await admin.rpc("save_factory_workflow_authoring_draft", {
      ...expected,
      ...(base ? workflowBaseExpectation(base) : {}),
      ...(command.expected.draftId ? { p_expected_draft_id: command.expected.draftId } : {}),
      p_workflow_json: compiled.definitionJson,
      p_workflow_digest: compiled.canonicalDigest,
      p_rebase: command.rebase,
    });
    if (error) throw error;
    return { ok: true, action: "save", receipt: workflowSaveReceiptSchema.parse(data) } as const;
  }
  if (compiled.canonicalDigest !== snapshot.selectedDraftDigest) {
    const committed = await findReceipt();
    if (committed) return committed;
    return {
      ok: false,
      status: 409,
      error: "The recompiled workflow does not match the saved draft.",
    } as const;
  }
  const { data, error } = await admin.rpc("publish_factory_workflow_authoring_draft", {
    ...expected,
    ...workflowBaseExpectation(command.expected.baseDefinition),
    p_expected_draft_id: command.expected.draftId,
    p_verified_draft_digest: compiled.canonicalDigest,
  });
  if (error) throw error;
  return {
    ok: true,
    action: "publish",
    receipt: workflowPublishReceiptSchema.parse(data),
  } as const;
}

function workflowBaseExpectation(base: WorkflowBaseDefinition) {
  return {
    p_expected_base_activation_id: base.activationId,
    p_expected_base_revision_id: base.revisionId,
    p_expected_base_digest: base.digest,
  };
}

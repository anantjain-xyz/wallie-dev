import "server-only";

import { notFound } from "next/navigation";
import { z } from "zod";

import { loadWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import {
  loadWorkspaceRunCatalogItem,
  RunCatalogWorkspaceUnavailableError,
  type WorkspaceRunCatalogItem,
} from "@/features/wallie/run-catalog";
import { runCatalogItemParamsSchema } from "@/features/wallie/run-catalog-contracts";
import type { RepairReason } from "@/features/wallie/required-input-label";
import { loadRunInspectorNames } from "@/features/wallie/run-inspector-names";
import {
  loadRunTranscript,
  RunTranscriptReadError,
  RunTranscriptResetError,
} from "@/features/wallie/run-transcript";
import {
  isWorkspaceOperator,
  loadAuthenticatedWorkspaceContext,
} from "@/features/workspaces/authenticated-context";
import { isWallieRunTerminalStatus } from "@/features/wallie/utils";
import {
  recordedRunExecutionProfileSchema,
  type RecordedRunExecutionProfile,
} from "@/lib/factory-definitions/execution-profile-contracts";
import {
  executionRequirementsSchema,
  type ExecutionRequirements,
} from "@/lib/execution-policy/contracts";
import { factoryMcpManifestSchema } from "@/lib/factory-mcp/manifest";
import { loadWorkflowInspectionHeader } from "@/lib/factory-workflows/inspection";
import {
  modelRoutingConfigurationSchema,
  type ModelRoutingConfiguration,
} from "@/lib/model-routing/contracts";
import {
  routingDecisionSchema,
  routingOverrideReceiptSchema,
} from "@/lib/model-routing/decision-contracts";
import { routingDraftEvidenceSchema } from "@/lib/model-routing/draft-contracts";
import { runContextInspectionSchema } from "@/lib/run-context/contracts";
import type { RunTranscriptPage } from "@/features/wallie/run-transcript-contracts";
import { workspaceMemoryPath, workspaceSessionDetailPath } from "@/lib/routes";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

export type RunInspectorArtifact =
  | {
      kind: "available";
      id: string;
      stageSlug: string;
      version: number;
      href: string;
    }
  | { kind: "none" | "unrecorded" | "unavailable" };

const runSkillRevisionsSchema = z.array(
  z
    .object({
      skillId: z.string().uuid(),
      revisionId: z.string().uuid(),
      name: z.string().min(1),
      version: z.number().int().positive(),
      contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
      sourceKind: z.enum(["wallie_builtin", "manual", "repository"]),
    })
    .strict(),
);

export type RunInspectorSkills =
  | { kind: "recorded"; revisions: z.infer<typeof runSkillRevisionsSchema> }
  | { kind: "unrecorded" }
  | { kind: "unavailable" };

export type RunInspectorCredential = {
  bindingVersion: number;
  materialRevision: number;
  servicePrincipalId: string;
  resolvedAt: string;
};

const runMcpManifestSchema = z
  .object({
    kind: z.enum(["planned", "pinned"]),
    manifest: factoryMcpManifestSchema,
  })
  .strict();

export type RunInspectorMcpManifest = z.infer<typeof runMcpManifestSchema>;

export type RunInspectorExecutionProfile =
  | { kind: "recorded"; profile: RecordedRunExecutionProfile }
  | { kind: "unrecorded" | "unavailable" };

const runRoutingDecisionSchema = z
  .strictObject({
    factoryId: z.string().uuid(),
    canManageFactory: z.boolean(),
    decision: routingDecisionSchema,
    taskClassName: z.string().nullable(),
    benchmarkEvidence: routingDraftEvidenceSchema.nullable(),
    override: routingOverrideReceiptSchema.nullable().optional(),
    // Present only for a stage-scoped admission: the stage whose decision this is.
    stage: z.strictObject({ id: z.string().uuid(), slug: z.string().min(1) }).optional(),
  })
  .refine(
    ({ canManageFactory, decision, benchmarkEvidence }) =>
      benchmarkEvidence === null ||
      (canManageFactory &&
        decision.disposition === "selected" &&
        decision.source === "primary" &&
        benchmarkEvidence.ruleId === decision.ruleId &&
        benchmarkEvidence.candidateKey === decision.benchmarkCandidateKey &&
        benchmarkEvidence.experimentId === decision.configuration.experimentId &&
        (!decision.configuration.scorerRevisionId ||
          benchmarkEvidence.scorerRevisionId === decision.configuration.scorerRevisionId)),
  );

export type RunInspectorRoutingDecision =
  | {
      kind: "recorded";
      receipt: z.infer<typeof runRoutingDecisionSchema>;
      /** Set when a canary's baseline group ran the routing that was active before the canary. */
      canaryBaselineConfiguration?: ModelRoutingConfiguration;
    }
  | { kind: "unrecorded" | "unavailable" };

export async function loadRunInspectorRoutingDecision({
  supabase,
  workspaceId,
  run,
}: {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  workspaceId: string;
  run: Pick<WorkspaceRunCatalogItem, "id" | "attemptCount">;
}): Promise<RunInspectorRoutingDecision> {
  if (run.attemptCount === null) return { kind: "unrecorded" };
  const attempt = {
    target_workspace_id: workspaceId,
    target_run_id: run.id,
    target_attempt_count: run.attemptCount,
  };
  const { data, error } = await supabase.rpc("get_run_routing_decision", attempt);
  if (error) return { kind: "unavailable" };
  if (data === null) return { kind: "unrecorded" };
  const parsed = runRoutingDecisionSchema.safeParse(data);
  if (!parsed.success) return { kind: "unavailable" };
  const receipt = parsed.data;
  if (receipt.decision.mode === "active" || receipt.override) return { kind: "recorded", receipt };

  // A canary's baseline group also keeps a shadow decision, but its runs were routed.
  const routed = await supabase.rpc("get_run_routed_configuration", attempt);
  if (routed.error) return { kind: "unavailable" };
  if (routed.data === null) return { kind: "recorded", receipt };
  const configuration = modelRoutingConfigurationSchema.safeParse(routed.data);
  return configuration.success
    ? { kind: "recorded", receipt, canaryBaselineConfiguration: configuration.data }
    : { kind: "unavailable" };
}

export async function loadRunInspectorExecutionProfile({
  supabase,
  workspaceId,
  run,
}: {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  workspaceId: string;
  run: Pick<WorkspaceRunCatalogItem, "id" | "attemptCount">;
}): Promise<RunInspectorExecutionProfile> {
  if (run.attemptCount === null) return { kind: "unrecorded" };
  const { data, error } = await supabase.rpc("get_run_execution_profile", {
    target_workspace_id: workspaceId,
    target_run_id: run.id,
    target_attempt_count: run.attemptCount,
  });
  if (error) return { kind: "unavailable" };
  if (data === null) return { kind: "unrecorded" };
  const parsed = recordedRunExecutionProfileSchema.safeParse(data);
  return parsed.success ? { kind: "recorded", profile: parsed.data } : { kind: "unavailable" };
}

export async function loadRunInspectorMcpManifest(input: {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  workspaceId: string;
  run: Pick<WorkspaceRunCatalogItem, "id" | "attemptCount">;
}): Promise<RunInspectorMcpManifest | "unavailable" | null> {
  const { supabase, workspaceId, run } = input;
  const { data, error } = await supabase.rpc("get_run_mcp_manifest", {
    target_workspace_id: workspaceId,
    target_run_id: run.id,
    ...(run.attemptCount === null ? {} : { target_attempt_count: run.attemptCount }),
  });
  if (error) return "unavailable";
  if (!data) return null;
  const parsed = runMcpManifestSchema.safeParse(data);
  return parsed.success ? parsed.data : "unavailable";
}

export async function loadRunInspectorCredential(input: {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  workspaceId: string;
  run: Pick<WorkspaceRunCatalogItem, "id" | "sessionId" | "attemptCount">;
}): Promise<RunInspectorCredential | "unavailable" | null> {
  const { supabase, workspaceId, run } = input;
  if (run.attemptCount === null) return null;
  const { data, error } = await supabase
    .from("factory_run_credential_receipts")
    .select("binding_version, material_revision, service_principal_id, resolved_at")
    .eq("workspace_id", workspaceId)
    .eq("session_id", run.sessionId)
    .eq("run_id", run.id)
    .eq("attempt_count", run.attemptCount)
    .maybeSingle();
  if (error) return "unavailable";
  if (!data) return null;
  return {
    bindingVersion: data.binding_version,
    materialRevision: data.material_revision,
    servicePrincipalId: data.service_principal_id,
    resolvedAt: data.resolved_at,
  };
}

export async function loadRunInspectorSkills(input: {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  workspaceId: string;
  run: Pick<WorkspaceRunCatalogItem, "id" | "attemptCount">;
}): Promise<RunInspectorSkills> {
  const { supabase, workspaceId, run } = input;
  if (run.attemptCount === null) return { kind: "unrecorded" };

  const { data, error } = await supabase.rpc("get_run_skill_revisions", {
    target_workspace_id: workspaceId,
    target_run_id: run.id,
    target_attempt_count: run.attemptCount,
  });
  if (error) return { kind: "unavailable" };
  if (data === null) return { kind: "unrecorded" };
  const parsed = runSkillRevisionsSchema.safeParse(data);
  return parsed.success ? { kind: "recorded", revisions: parsed.data } : { kind: "unavailable" };
}

export async function loadRunInspectorArtifact(input: {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  workspaceId: string;
  workspaceSlug: string;
  run: Pick<WorkspaceRunCatalogItem, "id" | "attemptCount" | "sessionId" | "sessionNumber">;
}): Promise<RunInspectorArtifact> {
  const { supabase, workspaceId, workspaceSlug, run } = input;
  if (run.attemptCount === null) return { kind: "unrecorded" };

  const checkpoint = await supabase
    .from("session_git_checkpoints")
    .select("artifact_id")
    .eq("workspace_id", workspaceId)
    .eq("session_id", run.sessionId)
    .eq("run_id", run.id)
    .eq("attempt_count", run.attemptCount)
    .maybeSingle();
  if (checkpoint.error) return { kind: "unavailable" };
  if (!checkpoint.data) return { kind: "none" };

  const artifact = await supabase
    .from("session_artifacts")
    .select("id, stage_slug, version")
    .eq("workspace_id", workspaceId)
    .eq("session_id", run.sessionId)
    .eq("id", checkpoint.data.artifact_id)
    .maybeSingle();
  if (artifact.error || !artifact.data) return { kind: "unavailable" };
  return {
    kind: "available",
    id: artifact.data.id,
    stageSlug: artifact.data.stage_slug,
    version: artifact.data.version,
    href: workspaceSessionDetailPath(workspaceSlug, run.sessionNumber, {
      artifactStage: artifact.data.stage_slug,
      artifactVersion: artifact.data.version,
      artifactId: artifact.data.id,
    }),
  };
}

const REPAIR_KEY_PREFIX = "feedback/ci-repair/";
const repairReasonSchema = z.enum(["ci_failure", "review_comments"]);

export type RunInspectorContext =
  | {
      kind: "recorded";
      context: z.infer<typeof runContextInspectionSchema>;
      /** Set when the attempt was given automatic repair evidence whose record can be read. */
      repairReason?: RepairReason;
    }
  | { kind: "unrecorded" | "unavailable" };

export async function loadRunInspectorContext({
  supabase,
  workspaceId,
  run,
}: {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  workspaceId: string;
  run: Pick<WorkspaceRunCatalogItem, "id" | "sessionId" | "attemptCount">;
}): Promise<RunInspectorContext> {
  if (run.attemptCount === null) return { kind: "unrecorded" };
  const { data, error } = await supabase.rpc("get_run_context_inputs", {
    target_workspace_id: workspaceId,
    target_run_id: run.id,
    target_attempt_count: run.attemptCount,
  });
  if (error) return { kind: "unavailable" };
  if (data === null) return { kind: "unrecorded" };
  const parsed = runContextInspectionSchema.safeParse(data);
  if (!parsed.success) return { kind: "unavailable" };
  const context = parsed.data;
  const repairKey = context.manifest.required.find(({ key }) => key.startsWith(REPAIR_KEY_PREFIX));
  if (!repairKey) return { kind: "recorded", context };
  // The label stays neutral if the reason cannot be read.
  const repair = await supabase
    .from("session_review_repairs")
    .select("reason")
    .eq("workspace_id", workspaceId)
    .eq("session_id", run.sessionId)
    .eq("id", repairKey.key.slice(REPAIR_KEY_PREFIX.length))
    .maybeSingle();
  const reason = repairReasonSchema.safeParse(repair.data?.reason);
  return { kind: "recorded", context, ...(reason.success ? { repairReason: reason.data } : {}) };
}

const BUDGET_RUN_LIMIT = 500;

/**
 * The session's pinned execution limits and what its runs used, split into this attempt and the
 * session's other runs. Usage follows the rules Postgres enforces: only started runs count, elapsed
 * time runs from start to finish (or to now while active), and unreported tokens or cost are left
 * out and flagged rather than counted as zero.
 */
export type RunInspectorBudget =
  | {
      kind: "recorded";
      policyRevision: number;
      limits: ExecutionRequirements;
      repairAttemptsUsed: number;
      exhaustionCode: string | null;
      startedRuns: number;
      /** Every started run has finalized usage; until then token and spend totals can still grow. */
      usageFinal: boolean;
      elapsedMs: { total: number; run: number | null };
      tokens: BudgetUsage;
      costUsd: BudgetUsage;
    }
  | { kind: "unrecorded" | "unavailable" };

/** `reportedRuns` counts started runs whose harness reported the value; the rest are not summed. */
type BudgetUsage = { total: number; run: number | null; reportedRuns: number; unreported: boolean };

type BudgetRunRow = {
  id: string;
  started_at: string | null;
  finished_at: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  token_provenance: string;
  total_cost_usd: number | null;
  cost_provenance: string;
  usage_finalized_at: string | null;
};

export function summarizeRunBudget(
  runs: readonly BudgetRunRow[],
  runId: string,
  nowMs: number,
): Omit<
  Extract<RunInspectorBudget, { kind: "recorded" }>,
  "kind" | "policyRevision" | "limits" | "repairAttemptsUsed" | "exhaustionCode"
> {
  const reported = (provenance: string) => provenance === "measured" || provenance === "estimated";
  const started = runs.filter((run) => run.started_at !== null);
  const elapsed = (run: BudgetRunRow) =>
    Math.max(
      0,
      (run.finished_at ? Date.parse(run.finished_at) : nowMs) - Date.parse(run.started_at ?? ""),
    ) || 0;
  const tokens = (run: BudgetRunRow) =>
    reported(run.token_provenance) && run.input_tokens !== null && run.output_tokens !== null
      ? run.input_tokens + run.output_tokens
      : null;
  const cost = (run: BudgetRunRow) =>
    reported(run.cost_provenance) && run.total_cost_usd !== null
      ? Number(run.total_cost_usd)
      : null;
  const self = started.find((run) => run.id === runId);
  return {
    startedRuns: started.length,
    usageFinal: started.every((run) => run.usage_finalized_at !== null),
    elapsedMs: {
      total: started.reduce((sum, run) => sum + elapsed(run), 0),
      run: self ? elapsed(self) : null,
    },
    tokens: {
      total: started.reduce((sum, run) => sum + (tokens(run) ?? 0), 0),
      run: self ? tokens(self) : null,
      reportedRuns: started.filter((run) => tokens(run) !== null).length,
      unreported: started.some(
        (run) => run.usage_finalized_at !== null && !reported(run.token_provenance),
      ),
    },
    costUsd: {
      total: started.reduce((sum, run) => sum + (cost(run) ?? 0), 0),
      run: self ? cost(self) : null,
      reportedRuns: started.filter((run) => cost(run) !== null).length,
      unreported: started.some(
        (run) => run.usage_finalized_at !== null && !reported(run.cost_provenance),
      ),
    },
  };
}

export async function loadRunInspectorBudget({
  supabase,
  workspaceId,
  run,
}: {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  workspaceId: string;
  run: Pick<WorkspaceRunCatalogItem, "id" | "sessionId">;
}): Promise<RunInspectorBudget> {
  const session = await supabase
    .from("sessions")
    .select("execution_policy_revision_id, execution_repair_attempts, execution_exhaustion_code")
    .eq("workspace_id", workspaceId)
    .eq("id", run.sessionId)
    .maybeSingle();
  if (session.error || !session.data) return { kind: "unavailable" };
  const revisionId = session.data.execution_policy_revision_id;
  if (!revisionId) return { kind: "unrecorded" };
  const [policy, runs] = await Promise.all([
    supabase
      .from("execution_policy_revisions")
      .select("revision, requirements")
      .eq("workspace_id", workspaceId)
      .eq("id", revisionId)
      .maybeSingle(),
    supabase
      .from("agent_runs")
      .select(
        "id, started_at, finished_at, input_tokens, output_tokens, token_provenance, total_cost_usd, cost_provenance, usage_finalized_at",
      )
      .eq("workspace_id", workspaceId)
      .eq("session_id", run.sessionId)
      .order("created_at")
      .limit(BUDGET_RUN_LIMIT + 1),
  ]);
  if (policy.error || !policy.data || runs.error) return { kind: "unavailable" };
  // A partial set of runs would understate usage, so a session past the cap is unavailable.
  if (runs.data.length > BUDGET_RUN_LIMIT) return { kind: "unavailable" };
  const limits = executionRequirementsSchema.safeParse(policy.data.requirements);
  if (!limits.success) return { kind: "unavailable" };
  return {
    kind: "recorded",
    policyRevision: policy.data.revision,
    limits: limits.data,
    repairAttemptsUsed: session.data.execution_repair_attempts,
    exhaustionCode: session.data.execution_exhaustion_code,
    ...summarizeRunBudget(runs.data, run.id, Date.now()),
  };
}

/** Tool counts come from the capture-end record, which closes a finished transcript. */
export function runTranscriptCoverage(page: Pick<RunTranscriptPage, "entries"> | null) {
  return page?.entries.findLast((entry) => entry.kind === "capture_end")?.payload.coverage ?? null;
}

export type RunTranscriptCoverage = ReturnType<typeof runTranscriptCoverage>;

export async function loadRunInspectorData(
  workspaceSlug: string,
  runId: string,
  executionProfileAttempt?: number,
) {
  const { currentMember, supabase, workspace } =
    await loadAuthenticatedWorkspaceContext(workspaceSlug);
  if (!runCatalogItemParamsSchema.safeParse({ workspaceId: workspace.id, runId }).success) {
    notFound();
  }
  const context = { supabase, workspaceId: workspace.id, workspaceSlug: workspace.slug };
  const loadRun = () =>
    loadWorkspaceRunCatalogItem({ ...context, runId }).catch((error: unknown) => {
      if (error instanceof RunCatalogWorkspaceUnavailableError) notFound();
      throw error;
    });
  let run = await loadRun();
  if (!run) notFound();
  const transcriptInput = { supabase, workspaceId: workspace.id, runId };
  const transcript = await loadRunTranscript(transcriptInput)
    .catch((error: unknown) => {
      if (error instanceof RunTranscriptResetError) return loadRunTranscript(transcriptInput);
      throw error;
    })
    .then((page) => {
      if (!page) notFound();
      return page;
    })
    .catch((error: unknown) => {
      if (error instanceof RunTranscriptReadError) return null;
      throw error;
    });
  if (
    !transcript ||
    run.status !== transcript.runStatus ||
    run.attemptCount !== transcript.attemptCount
  ) {
    run = await loadRun();
    if (!run) notFound();
  }
  const [
    artifact,
    skills,
    credential,
    mcp,
    executionProfile,
    frozenContext,
    routingDecision,
    workflowInspection,
    factories,
    budget,
  ] = await Promise.all([
    loadRunInspectorArtifact({ ...context, run }),
    loadRunInspectorSkills({ ...context, run }),
    loadRunInspectorCredential({ ...context, run }),
    loadRunInspectorMcpManifest({ ...context, run }),
    loadRunInspectorExecutionProfile({
      ...context,
      run: { id: run.id, attemptCount: executionProfileAttempt ?? run.attemptCount },
    }),
    loadRunInspectorContext({ ...context, run }),
    loadRunInspectorRoutingDecision({ ...context, run }),
    loadWorkflowInspectionHeader(supabase, run.sessionId, run.id),
    loadWorkspaceFactoryOptions(workspaceSlug).catch(() => []),
    loadRunInspectorBudget({ ...context, run }).catch(
      (): RunInspectorBudget => ({ kind: "unavailable" }),
    ),
  ]);
  const canOpenRoutingPolicy =
    routingDecision.kind === "recorded" &&
    isWorkspaceOperator(currentMember) &&
    factories.some(
      ({ id, status }) => id === routingDecision.receipt.factoryId && status === "active",
    );
  const memoryProposal =
    frozenContext.kind === "recorded" &&
    frozenContext.context.canManage &&
    factories.some(({ id, status }) => id === run.factoryId && status === "active") &&
    artifact.kind === "available"
      ? await supabase.rpc("has_factory_run_memory_proposal", {
          p_workspace_id: workspace.id,
          p_factory_id: frozenContext.context.factoryId,
          p_artifact_id: artifact.id,
          p_artifact_version: artifact.version,
        })
      : null;
  const names = await loadRunInspectorNames({
    supabase,
    workspaceId: workspace.id,
    factoryId: run.factoryId,
    executionProfile,
    routingDecision,
    credential: credential === "unavailable" ? null : credential,
  });
  return {
    workspaceId: workspace.id,
    workspaceSlug: workspace.slug,
    run,
    artifact,
    skills,
    credential,
    mcp,
    executionProfile,
    frozenContext,
    routingDecision,
    names,
    canOpenRoutingPolicy,
    canCaptureBenchmark:
      Boolean(run.finishedAt) &&
      isWallieRunTerminalStatus(run.status) &&
      factories.some(
        ({ id, status, canManage }) => id === run.factoryId && status === "active" && canManage,
      ),
    workflowInspection,
    budget,
    memoryProposalHref:
      memoryProposal?.data === true &&
      frozenContext.kind === "recorded" &&
      artifact.kind === "available"
        ? workspaceMemoryPath(workspace.slug, {
            factory: frozenContext.context.factoryId,
            proposal: artifact.id,
            version: artifact.version,
          })
        : null,
    transcript,
  };
}

import "server-only";
import {
  RUN_FAILURE_DIAGNOSTIC_MAX_LENGTH,
  VERCEL_SANDBOX_FAILURE_DIAGNOSTIC_MAX_LENGTH,
  sanitizeRunFailureDiagnostic,
  storableText,
} from "./failure-diagnostic";
import { redactRunSensitiveText } from "@/lib/agent-runner/redact-sensitive-text";
import {
  isScopedCredentialCleanupError,
  ScopedCredentialCleanupError,
} from "@/lib/agent-runner/scoped-credentials";
import {
  resolveScopedRunCredential,
  ScopedRunCredentialUnavailableError,
} from "@/lib/agent-credentials/scoped-run-credential";
import { wakeWorker } from "@/lib/worker/wake";
import { loadValidationProfile, validateCheckpoint } from "@/lib/validation-evidence/service";
import {
  loadWorkspaceRunEnvironment,
  StagedRunEnvironment,
  withRunEnvironment,
  type RunEnvironment,
} from "@/lib/pipeline/run-environment";
import { readValidationIdentity } from "@/lib/validation-evidence/capture";
import type {
  BrowserScreenshotRuntime,
  BrowserVideoRuntime,
} from "@/lib/validation-evidence/browser-contract";
import {
  CARRIED_SCREENSHOT_PROOF_INSTRUCTIONS,
  CARRIED_VALIDATION_PLAN_INSTRUCTIONS,
  carriedScreenshotProofList,
  loadCarriedValidationPlan,
  prepareValidationPlan,
  validationPlanInstructions,
} from "@/lib/validation-evidence/plan";
import {
  AttemptHandoffError,
  createAttemptTimings,
  handoffOutcome,
  handoffSignal,
  observeAgent,
  reserveAttemptHandoff,
  untilAbort,
  validationCommandRunwayMs,
  type AbandonedAgentStop,
  type AttemptTimings,
  type PhaseOutcome,
} from "./attempt-handoff";

import type { SupabaseClient } from "@supabase/supabase-js";

import { DEFAULT_WORKER_JOB_TIMEOUT_MS, MAX_WORKER_JOB_TIMEOUT_MS } from "@/env/worker";
import type { Database, Tables } from "@/lib/supabase/database.types";
import {
  resolveEffectiveSessionRepository,
  type EffectiveSessionRepository,
} from "@/features/sessions/effective-repository";
import { inferWallieRunMode } from "@/features/wallie/utils";
import type { PipelineStage } from "@/features/sessions/types";
import { mintSandboxRepositoryToken } from "@/features/github/sandbox-token";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  createAgentRunner,
  DEFAULT_AGENT_EFFORT,
  DEFAULT_OPENCODE_MODEL,
  DEFAULT_PI_MODEL,
  loadWorkspaceAgentConfig,
} from "@/lib/agent-runner";
import {
  loadPinnedFactoryExecution,
  loadPinnedFactoryRepositoryId,
  loadPinnedSessionPrompt,
  type PinnedFactoryExecution,
} from "@/lib/factory-definitions/runtime-definition";
import { runBenchmarkTrial } from "@/lib/factory-benchmarks/qualified-trial";
import { loadDelegatedAcceptedScope } from "@/lib/factory-workflows/delegated-scope";
import { loadWorkflowReviewRepairInput } from "@/lib/factory-workflows/review-repair-input";
import {
  InvalidTriageOutcomeError,
  isConfiguredTriageStage,
  renderTriageOutcome,
  triageOutputPrompt,
} from "@/lib/factory-workflows/triage-stage";
import {
  loadRoutedFactoryExecution,
  resolveRoutedFactoryExecutionProfile,
  type RoutedFactoryExecution,
} from "@/lib/model-routing/execution";
import {
  AGENT_PROVIDERS,
  agentProviderSupportsEffort,
  normalizeAgentProviderName,
  OPENCODE_ZEN_PROVIDER_ID,
  parseOpenCodeModelId,
  type AgentEffort,
} from "@/lib/agent-config/contracts";
import { loadPinnedSessionJobGitInput, pinSessionJobGitInput } from "@/lib/wallie/service";
import type { AgentRunner, AgentRunUsage } from "@/lib/agent-runner/types";
import { getClaudeCodeCredentialForSession } from "@/lib/claude-code/tokens";
import { createCodexChatGptAuthStore, getCodexCredentialForSession } from "@/lib/codex/tokens";
import { getCursorCredentialForSession, markCursorReconnectRequired } from "@/lib/cursor/tokens";
import { getOpenCodeAuthForSession, getPiCredentialForSession } from "@/lib/opencode/tokens";
import { resolveSandboxImplementation, stopSandboxById } from "@/lib/sandbox";
import { redactSecrets } from "@/lib/sandbox/command";
import { isSandboxKillUnconfirmedError } from "@/lib/sandbox/lifecycle";
import { formatVercelSandboxError, isVercelSandboxApiError } from "@/lib/vercel-sandbox/errors";
import {
  createWorkspaceSessionSandbox,
  settleWorkspaceResource,
} from "@/lib/workspaces/resource-operations";
import type { AgentProvider, SandboxConnection, SandboxHandle } from "@/lib/sandbox/types";
import { assertCurrentSandboxCapabilityCheck } from "@/lib/sandbox-capabilities/readiness";
import { loadRequiredWorkspaceSandboxConnection } from "@/lib/sandbox-connections/server";
import { buildStageBranchName } from "@/lib/pipeline/branch-name";
import { ACTIVE_AGENT_RUN_STATUSES } from "@/lib/pipeline/cancel";
import { trustedPromptValue, untrustedPromptValue } from "@/lib/pipeline/prompt-safety";
import { loadRunAgentPrompt } from "@/lib/factory-agents/runtime";
import {
  factoryMemoryProposalInstructions,
  factoryMemoryProposalPath,
  stageFactoryMemoryProposal,
} from "@/lib/factory-memory/proposal";
import { resolveFactoryMcpCredentials } from "@/lib/factory-mcp/credentials";
import { loadFactorySkillBundle } from "@/lib/factory-skills/runtime";
import {
  formatSessionAttachmentPromptData,
  loadSessionAttachmentInputs,
  materializeSessionAttachments,
  SESSION_ATTACHMENT_PROMPT_INSTRUCTIONS,
} from "@/lib/pipeline/session-attachments";
import { ciRepairInstructions, renderStagePrompt } from "@/lib/prompt-templates";
import {
  RunContextArtifactTooLargeError,
  RunContextRequiredInputTooLargeError,
} from "@/lib/run-context/packing";
import {
  artifactRunContextOverflow,
  FrozenRunContextUnavailableError,
  frozenRepositoryCommits,
  prepareRunContext,
  readRunContextOrigin,
  requiredRunContextInputs,
} from "@/lib/run-context/server";
import { loadJobFeedback } from "./job-feedback";
import { reviewDispositionsPath, stageReviewDispositions } from "./review-dispositions";
import { loadSpecificationPromptContext } from "./specification-context";
import { AttemptFailureUnrecordedError } from "./attempt-failure-unrecorded";
import { pinSessionAttemptManifest, type AttemptWorkerRuntime } from "./attempt-manifest";
import { ExecutionOwnershipLostError, RunEventCapture } from "./run-events";

import {
  captureSourceCheckpoint,
  readSourceBase,
  ReservedPathCheckpointError,
  SourceCaptureError,
  type SourceCheckpoint,
  UnsupportedLfsCheckpointError,
  UnsupportedSourceTransformError,
  UnsupportedSubmoduleCheckpointError,
  UnsafeRuntimeCheckpointError,
} from "./source-checkpoint";
import {
  publishSessionCheckpoint,
  CheckpointPublicationPendingError,
} from "./checkpoint-publication";
import { drainCanonicalPullRequests } from "./canonical-pr-publisher";
import {
  prepareSourceDelivery,
  SourcePreservationError,
  sourcePreservationDiagnostic,
  type SourcePreservationStage,
} from "./source-delivery";
import { checkoutPinnedGitInput } from "./git-input";
import { materializeFactoryRepositoryContext } from "./repository-context";
import { loadRepositorySetup } from "./repository-setup";
import { persistRetryCheckpoint, restoreRetryInput, saveRetryCheckpoint } from "./retry-checkpoint";
import { loadPreviousStageFailure } from "./retry-failure";
import {
  deferSessionJobForGitContinuityRelease,
  isGitContinuityReleasePause,
} from "./git-continuity-release";
import { loadAttemptPredecessors, loadPipelineOperatingRules, loadStageById } from "./stages";
import {
  ExecutionBudgetExhaustedError,
  loadSessionExecutionBudget,
  recordSessionRunUsage,
  remainingTokenBudget,
} from "./execution-budget";

import { handleApproval, type PipelinePhaseActionResult } from "./approval";
import { maybeAutoApprovePlanStage } from "./auto-approve-plan";

export { handleApproval };
export type { PipelinePhaseActionResult };

type AdminClient = SupabaseClient<Database>;
type SessionRow = Tables<"sessions">;
const RETRY_CHECKPOINT_LEAD_MS = 60_000;
/** Part of the unused handoff reserve an agent stopped at its cutoff may spend on a snapshot. */
const CUTOFF_SNAPSHOT_MS = 60_000;
/** The attempt still has to record its failure and release the sandbox. */
const CUTOFF_SNAPSHOT_TAIL_MS = 30_000;
/** How long a stopped runner has to finish closing before its tree is left alone. */
const CUTOFF_STOP_ACK_MS = 15_000;
/** How long a committed backup already in flight has to finish before the snapshot replaces it. */
const CUTOFF_BACKUP_SETTLE_MS = 15_000;

interface ProcessPipelineJobResult {
  jobId: string;
  processed: boolean;
  result: "error" | "idle" | "success";
  runId: string | null;
}

class MissingReviewableOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MissingReviewableOutputError";
  }
}

class FactoryExecutionProfileUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FactoryExecutionProfileUnavailableError";
  }
}

export async function processPipelineJob(input: {
  admin?: AdminClient;
  job: Tables<"agent_jobs">;
  captureOrderedEvents?: boolean;
  deadlineAt?: string;
  signal?: AbortSignal;
  workerRuntime?: AttemptWorkerRuntime;
  browserRuntime?: BrowserScreenshotRuntime;
  browserVideoRuntime?: BrowserVideoRuntime;
}): Promise<ProcessPipelineJobResult> {
  const admin = input.admin ?? createSupabaseAdminClient();
  throwIfAborted(input.signal);
  // Carry the claim's identity through every await, including failure handling.
  const job = { ...input.job };
  let session: SessionRow | null;
  let stage: PipelineStage | null;
  let pinned: PinnedFactoryExecution | null = null;
  let routing: RoutedFactoryExecution | null = null;
  try {
    const loaded = await loadSessionById(admin, job.session_id);
    session = loaded ? { ...loaded } : null;
    if (session?.execution_purpose === "benchmark") {
      return runBenchmarkTrial({
        admin,
        job,
        captureOrderedEvents: input.captureOrderedEvents,
        deadlineAt: input.deadlineAt,
        signal: input.signal,
        workerRuntime: input.workerRuntime ?? "node",
      });
    }
    if (session) pinned = await loadPinnedFactoryExecution(admin, session);
    if (session && pinned) {
      const currentStageId = session.current_stage_id;
      const index = pinned.stages.findIndex(({ id }) => id === currentStageId);
      const pinnedStage = pinned.stages[index];
      stage =
        pinned.pipelineId === session.pipeline_id && pinnedStage
          ? { ...pinnedStage, position: index + 1, pipelineId: pinned.pipelineId }
          : null;
      // Routing is decided per stage: load the decision of the stage this job
      // runs, before the attempt start validates its provider and model.
      if (stage && pinned.modelRouting) {
        routing = await loadRoutedFactoryExecution(admin, session, stage.id);
      }
    } else {
      stage = session ? await loadStageById(admin, session.current_stage_id) : null;
    }
  } catch (error) {
    throwIfAborted(input.signal);
    const result = await failPipelineJob(admin, job, getErrorMessage(error, "Pipeline job failed"));
    return { jobId: job.id, processed: true, result, runId: null };
  }
  throwIfAborted(input.signal);
  if (!session || !stage) {
    const message = session
      ? `Session ${session.id} references missing stage ${session.current_stage_id}.`
      : "No session row found for this job.";
    const result = await failPipelineJob(admin, job, message);
    return { jobId: job.id, processed: true, result, runId: null };
  }
  return runStage({
    admin,
    job,
    session,
    captureOrderedEvents: input.captureOrderedEvents,
    deadlineAt: input.deadlineAt,
    signal: input.signal,
    stage,
    pinned,
    routing,
    workerRuntime: input.workerRuntime,
    browserRuntime: input.browserRuntime,
    browserVideoRuntime: input.browserVideoRuntime,
  });
}

// --- Generic stage runner ---
//
// One implementation handles every user-defined stage. Render the stage's
// prompt against the session context, run it through the agent runner, capture
// the text output as a markdown artifact, and flip phase_status to
// awaiting_review. An opt-in specification stage uses the same runner and
// publication ownership while carrying only the pinned source input.
async function runStage(input: {
  admin: AdminClient;
  job: Tables<"agent_jobs">;
  captureOrderedEvents?: boolean;
  deadlineAt?: string;
  signal?: AbortSignal;
  session: SessionRow;
  stage: PipelineStage;
  pinned: PinnedFactoryExecution | null;
  routing: RoutedFactoryExecution | null;
  workerRuntime?: AttemptWorkerRuntime;
  browserRuntime?: BrowserScreenshotRuntime;
  browserVideoRuntime?: BrowserVideoRuntime;
}): Promise<ProcessPipelineJobResult> {
  const { admin, job, session, stage, pinned, routing, captureOrderedEvents = true } = input;
  const workerRuntime = input.workerRuntime ?? "node";
  let specificationStage = session.specification_stage_id === stage.id;
  const supervisorSignal = input.signal;
  const attemptTimeout = new AttemptHandoffError("attempt_timeout");
  using attemptWindow = input.deadlineAt
    ? handoffSignal(Date.parse(input.deadlineAt), supervisorSignal, attemptTimeout)
    : undefined;
  const attemptSignal = attemptWindow?.signal ?? supervisorSignal;
  let signal = attemptSignal;
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  let budgetExpired = false;

  let runId: string | null = null;
  let reviewRepair: Awaited<ReturnType<typeof loadWorkflowReviewRepairInput>> = null;
  let sandbox: SandboxHandle | null = null;
  let sandboxStop: Promise<void> | undefined;
  let runEnvironment: StagedRunEnvironment | undefined;
  let retryCheckpointTimer: ReturnType<typeof setTimeout> | undefined;
  let retryCheckpointController: AbortController | undefined;
  let retryCheckpointSaving: Promise<void> | undefined;
  let saveRejectedSource: ((checkpoint: SourceCheckpoint) => Promise<boolean>) | undefined;
  let saveCutoffSource: (() => Promise<boolean>) | undefined;
  let agentStop: Promise<AbandonedAgentStop> | undefined;
  let handoffSource: SourceCheckpoint | undefined;
  let agentSettled = false;
  let timings: AttemptTimings | undefined;
  let activePhase: "agent" | "validation" | "finalization" | undefined;
  const startPhase = async (
    phase: NonNullable<typeof activePhase>,
    deadlineMs: number,
    signal?: AbortSignal,
  ) => {
    if (!timings) return;
    await timings(phase, 0, { budgetMs: Math.max(1, deadlineMs - Date.now()) }, signal);
    activePhase = phase;
  };
  const endPhase = async (outcome: PhaseOutcome, signal?: AbortSignal) => {
    if (!activePhase || !timings) return;
    await timings(activePhase, 0, { outcome }, signal);
    activePhase = undefined;
  };
  let retainSource = false;
  let scopedCleanupFailed = false;
  const checkpointSensitiveValues = new Set<string>();
  const stopSandbox = () => {
    if (!sandbox || retainSource) return;
    const handle = sandbox;
    sandboxStop ??= (async () => {
      try {
        await handle.stop();
      } catch (stopError) {
        console.error("Failed to stop stage sandbox", {
          error: redactSecrets(getErrorMessage(stopError, "Sandbox could not be stopped."), [
            ...checkpointSensitiveValues,
          ]),
          sessionId: session.id,
        });
      }
    })();
    return sandboxStop;
  };
  const discardUnsafeScopedSandbox = async () => {
    scopedCleanupFailed = true;
    retainSource = false;
    // A failed scratch removal overrides the recovery marker for this exact
    // attempt. The reaper can finish disposal if the immediate stop fails.
    await Promise.allSettled([
      stopSandbox(),
      runId &&
        admin
          .from("agent_runs")
          .update({ source_recovery_required: false })
          .eq("id", runId)
          .eq("workspace_id", session.workspace_id)
          .eq("attempt_count", job.attempt_count)
          .eq("source_recovery_required", true)
          .abortSignal(AbortSignal.timeout(5_000)),
    ]);
  };
  // A hung log iterator may never reach finally. Cancellation initiates stop
  // immediately; the supervisor releases capacity even if stop itself hangs.
  const onAbort = () => {
    void stopSandbox();
  };
  attemptSignal?.addEventListener("abort", onAbort, { once: true });
  let github: {
    installationId: number;
    repo: { default_branch: string | null; full_name: string; id: string };
  } | null = null;
  const branch = buildStageBranchName(session.id, stage.slug, {
    jobId: job.id,
    attemptCount: job.attempt_count,
  });
  let installationToken: string | undefined;
  let finalOutput: string | undefined;
  let taskComplete = false;
  let runFailureEventRecorded = false;
  let capture: RunEventCapture | undefined;
  let captureOpen = false;
  try {
    if (routing && routing.configuration.workerRuntime !== workerRuntime) {
      throw new FactoryExecutionProfileUnavailableError(
        "This worker cannot run the pinned routing configuration.",
      );
    }
    const expectedAgent = routing?.implementationAgent ?? pinned?.implementationAgent;
    if (specificationStage && !expectedAgent) {
      throw new FactoryExecutionProfileUnavailableError(
        "The specification stage requires a pinned named agent.",
      );
    }

    // This stage's runtime: routed execution, else its override, else the definition agent.
    const profile =
      pinned &&
      resolveRoutedFactoryExecutionProfile(pinned, routing, session.creator_member_id, stage.id);
    if (
      routing &&
      pinned?.mcpManifest?.servers.length &&
      pinned.mcpManifest.agentId !== expectedAgent?.agentId
    ) {
      throw new FactoryExecutionProfileUnavailableError(
        "The pinned routing agent cannot use this session's MCP permissions.",
      );
    }
    const gitInputPromise = loadPinnedSessionJobGitInput({
      admin,
      jobId: job.id,
      sessionId: session.id,
      workspaceId: session.workspace_id,
    });
    const repositoryPin = pinned ? loadPinnedFactoryRepositoryId(admin, session, pinned) : null;
    const [
      config,
      predecessorInputs,
      operatingRulesMd,
      sessionPrompt,
      sessionAttachments,
      repository,
      priorGitInput,
      specification,
      configuredTriage,
    ] = await Promise.all([
      pinned?.agent ?? loadWorkspaceAgentConfig(admin, session.workspace_id),
      loadAttemptPredecessors(admin, session.id),
      pinned?.operatingRulesMd ?? loadPipelineOperatingRules(admin, stage.pipelineId),
      pinned
        ? loadPinnedSessionPrompt(admin, session)
        : { title: session.title, promptMd: session.prompt_md },
      loadSessionAttachmentInputs(admin, {
        sessionId: session.id,
        workspaceId: session.workspace_id,
      }),
      Promise.all([gitInputPromise, repositoryPin]).then(([gitInput, selectedRepositoryId]) => {
        const repositoryId = selectedRepositoryId ?? gitInput?.repository_id;
        return resolveEffectiveSessionRepository({
          factoryId: session.factory_id,
          pinnedRepositoryId: repositoryId,
          sessionId: session.id,
          supabase: admin,
          workspaceId: session.workspace_id,
        });
      }),
      gitInputPromise,
      specificationStage ? loadSpecificationPromptContext(admin, session, stage.id) : undefined,
      specificationStage ? isConfiguredTriageStage(admin, session, stage.id, signal) : false,
    ]);
    throwIfAborted(signal);
    if (pinned && predecessorInputs.predecessors.some(({ status }) => status !== "approved")) {
      throw new Error("The factory session has a predecessor without an exact approval receipt.");
    }
    const selectedRepositoryId = pinned ? repository.repositoryId : session.github_repository_id;
    if (
      priorGitInput &&
      selectedRepositoryId &&
      selectedRepositoryId !== priorGitInput.repository_id
    ) {
      throw new Error(
        "The pinned Git input belongs to a different repository. Restore the original repository connection before retrying.",
      );
    }
    const provider = profile?.provider ?? normalizeAgentProviderName(config.provider);
    if (!provider) {
      throw new Error(
        `Unknown agent provider: "${config.provider}". Supported: ${AGENT_PROVIDERS.join(", ")}`,
      );
    }
    const model = profile?.model ?? config.model;

    const { data: startedRunId, error: startError } = await admin.rpc("start_session_job_attempt", {
      p_job_id: job.id,
      p_attempt_count: job.attempt_count,
      p_expected_stage_id: stage.id,
      p_expected_artifact_version: session.current_artifact_version,
      p_model_provider: provider,
      p_model_name: model,
      p_run_type: inferWallieRunMode(repository.repositoryId),
      p_branch_name: branch,
    });
    if (startError) {
      if (isGitContinuityReleasePause(startError)) {
        await deferSessionJobForGitContinuityRelease({
          admin,
          jobId: job.id,
          attemptCount: job.attempt_count,
        });
        return { jobId: job.id, processed: true, result: "idle", runId: null };
      }
      throw startError;
    }
    runId = startedRunId;
    throwIfAborted(signal);
    if (!runId) {
      // No authority was acquired. Never guess an active run: another start
      // carrying the same claim may have won, or a newer attempt may exist.
      await failPipelineJob(admin, job, "Session execution could not be started.", {
        maxRetries: pinned?.agent.maxRetries,
        retry: false,
      });
      return { jobId: job.id, processed: true, result: "idle", runId: null };
    }

    if (priorGitInput?.source_checkpoint_run_id) {
      reviewRepair = await loadWorkflowReviewRepairInput(admin, {
        workspaceId: session.workspace_id,
        sessionId: session.id,
        jobId: job.id,
        runId,
        attemptCount: job.attempt_count,
        source: {
          checkpointRunId: priorGitInput.source_checkpoint_run_id,
          commitSha: priorGitInput.input_sha,
        },
        signal,
      });
      if (reviewRepair) specificationStage = false;
    }

    // Tool grants identify operations by name and do not classify writes. The
    // specification stage only receives the existing read-only repository inputs.
    const mcpManifest = specificationStage ? undefined : pinned?.mcpManifest;
    if (profile?.unavailableReason)
      throw new FactoryExecutionProfileUnavailableError(profile.unavailableReason);

    const authority = profile?.credentialAuthority;
    const scopedBindingId = authority?.kind === "service" ? authority.bindingId : undefined;
    if (authority?.kind === "service" && !scopedBindingId) {
      throw new ScopedRunCredentialUnavailableError();
    }

    // Starting a manual retry can bind it to the original immutable feedback batch.
    const [agentPrompt, skillInstructions, feedbackInput] = await Promise.all([
      loadRunAgentPrompt(admin, {
        workspaceId: session.workspace_id,
        factoryId: session.factory_id,
        sessionId: session.id,
        runId,
        expected: expectedAgent,
      }),
      loadFactorySkillBundle(admin, {
        workspaceId: session.workspace_id,
        factoryId: session.factory_id,
        skillRevisionIds: pinned?.skillIds ?? [],
        signal,
      }),
      loadJobFeedback(admin, job, stage.id, specificationStage ? { exactOnly: true } : undefined),
    ]);
    throwIfAborted(signal);

    const attemptFeedback = feedbackInput?.body ?? null;
    const runEvents = new RunEventCapture(
      admin,
      { jobId: job.id, runId, attemptCount: job.attempt_count },
      captureOrderedEvents,
    );
    capture = runEvents;
    const executionBudget = await untilAbort(
      () => loadSessionExecutionBudget(admin, session.id, signal),
      signal,
    );
    if (executionBudget?.exhaustionCode) {
      throw new ExecutionBudgetExhaustedError(executionBudget.exhaustionCode);
    }
    if (executionBudget && executionBudget.remainingExecutionMs !== null) {
      const controller = new AbortController();
      signal = attemptSignal
        ? AbortSignal.any([attemptSignal, controller.signal])
        : controller.signal;
      signal.addEventListener("abort", onAbort, { once: true });
      const remainingMs = Math.max(0, executionBudget.remainingExecutionMs);
      budgetTimer = setTimeout(() => {
        budgetExpired = true;
        const error = new ExecutionBudgetExhaustedError("elapsed_execution");
        controller.abort(error);
      }, remainingMs);
    }
    const executionDeadlineAt =
      typeof executionBudget?.remainingExecutionMs === "number"
        ? new Date(
            Math.min(
              input.deadlineAt ? Date.parse(input.deadlineAt) : Infinity,
              Date.now() + executionBudget.remainingExecutionMs,
            ),
          ).toISOString()
        : input.deadlineAt;
    const executionDeadlineMs = executionDeadlineAt ? Date.parse(executionDeadlineAt) : undefined;
    const profileChecks = specificationStage
      ? null
      : await untilAbort(
          () =>
            loadValidationProfile(
              admin,
              session.workspace_id,
              stage.pipelineId,
              pinned?.deliveryPolicyRevisionId,
              signal,
            ),
          signal,
        );
    const validationProfile = reviewRepair?.requiredEvidence.length
      ? {
          requiredEvidence: [
            ...new Set([
              ...(profileChecks?.requiredEvidence ?? []),
              ...reviewRepair.requiredEvidence,
            ]),
          ],
        }
      : profileChecks;
    const policyEvidenceKeys =
      profileChecks?.requiredEvidence.filter((key) =>
        /^(?:[A-Za-z0-9][A-Za-z0-9._/-]{0,199}|browser:(?:screenshot|video):[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/.test(
          key,
        ),
      ) ?? [];
    const handoff =
      executionDeadlineMs === undefined
        ? undefined
        : reserveAttemptHandoff(executionDeadlineMs, !!validationProfile);
    if (handoff)
      timings = createAttemptTimings(admin, {
        jobId: job.id,
        runId,
        attemptCount: job.attempt_count,
      });

    // Every supported provider runs its CLI in a repository sandbox. Provision
    // it before resolving personal credentials so setup cannot retain a revoked key.
    await persistStartupProgress(runEvents, "Preparing sandbox and repository…");
    github = await loadGitHubContext(admin, session.workspace_id, repository.repository);
    throwIfAborted(signal);
    if (!github) {
      throw new Error(
        priorGitInput
          ? "The pinned Git input's repository connection is unavailable. Restore the original repository connection before retrying."
          : "No GitHub installation or repository found for workspace. Connect a GitHub repository in workspace settings.",
      );
    }
    if (
      priorGitInput &&
      (priorGitInput.repository_id !== github.repo.id ||
        priorGitInput.repository_full_name !== github.repo.full_name)
    ) {
      throw new Error(
        "The pinned Git input belongs to a different repository. Restore the original repository connection before retrying.",
      );
    }
    const setupScope = { workspaceId: session.workspace_id, repositoryId: github.repo.id };
    const repositorySetup = specificationStage
      ? undefined
      : await untilAbort(() => loadRepositorySetup(admin, setupScope), signal);
    const sandboxImplementation = resolveSandboxImplementation();
    const sandboxSelection =
      sandboxImplementation === "fake"
        ? null
        : profile
          ? await loadRequiredWorkspaceSandboxConnection(
              admin,
              session.workspace_id,
              profile.sandboxProvider,
            )
          : await loadRequiredWorkspaceSandboxConnection(admin, session.workspace_id);
    if (
      routing &&
      (!sandboxSelection ||
        sandboxSelection.provider !== routing.sandboxProvider ||
        sandboxSelection.connection.revision !== routing.sandboxConnectionRevision)
    ) {
      throw new FactoryExecutionProfileUnavailableError(
        "The sandbox connection pinned by routing is unavailable.",
      );
    }
    if (sandboxSelection) {
      await assertCurrentSandboxCapabilityCheck({
        admin,
        agent: { model, provider },
        connection: sandboxSelection.connection,
        ...(pinned
          ? { definitionDigest: routing?.definitionDigest ?? pinned.canonicalDigest }
          : {}),
        ...(routing ? { qualificationId: routing.configuration.qualificationId } : {}),
        repositoryId: github.repo.id,
        workspaceId: session.workspace_id,
      });
    }
    installationToken = await mintSandboxRepositoryToken({
      installationId: github.installationId,
      repositoryFullName: github.repo.full_name,
      purpose: "checkout",
    });
    throwIfAborted(signal);
    if (!(await touchRunActivity(admin, runId, job.attempt_count)))
      throw new ExecutionOwnershipLostError();
    throwIfAborted(signal);
    sandbox = await createWorkspaceSessionSandbox(admin, {
      agentProvider: provider,
      baseBranch: priorGitInput?.base_branch ?? github.repo.default_branch ?? "main",
      ...(priorGitInput
        ? {
            mode: {
              kind: "checkpoint" as const,
              sha: priorGitInput.input_sha,
              ...(priorGitInput.input_ref ? { ref: priorGitInput.input_ref } : {}),
            },
          }
        : {}),
      branch,
      implementation: sandboxSelection?.provider ?? "fake",
      connection: sandboxSelection?.connection,
      installationToken,
      timeoutMs: executionDeadlineAt
        ? Math.max(
            1,
            Math.min(MAX_WORKER_JOB_TIMEOUT_MS, Date.parse(executionDeadlineAt) - Date.now()),
          )
        : DEFAULT_WORKER_JOB_TIMEOUT_MS,
      ownerId: runId ?? undefined,
      repoFullName: github.repo.full_name,
      signal,
      sessionId: session.id,
      workspaceId: session.workspace_id,
      onSandboxReserved: async (operationId) => {
        if (!sandboxSelection || !runId) return;
        const { data, error } = await admin.rpc("register_factory_workflow_sandbox_acquisition", {
          p_run_id: runId,
          p_attempt_count: job.attempt_count,
          p_operation_id: operationId,
        });
        if (error) throw error;
        if (!data) {
          // A definitive refusal came before the provider request.
          await settleWorkspaceResource(admin, operationId, true).catch(() => undefined);
          throw new ExecutionOwnershipLostError();
        }
      },
      onSandboxCreated: async ({ provider: sandboxProvider, sandboxId }) => {
        if (!runId) return;
        if (sandboxProvider === "fake") {
          const attached = await updateRunSandbox(admin, runId, job.attempt_count, sandboxId, {
            provider: "fake",
          });
          if (!attached) {
            await stopSandboxById(sandboxId);
            throw new ExecutionOwnershipLostError();
          }
          return;
        }
        if (!sandboxSelection || sandboxSelection.provider !== sandboxProvider) {
          throw new Error(`Workspace ${sandboxProvider} Sandbox connection is required.`);
        }
        const attached = await updateRunSandbox(admin, runId, job.attempt_count, sandboxId, {
          connection: sandboxSelection.connection,
          provider: sandboxSelection.provider,
        });
        if (!attached) {
          const connection = sandboxSelection.connection;
          let retained = false;
          try {
            const { data, error } = await admin.rpc("record_late_factory_workflow_sandbox", {
              p_run_id: runId,
              p_attempt_count: job.attempt_count,
              p_sandbox_id: sandboxId,
              p_sandbox_provider: sandboxProvider,
              p_sandbox_connection_revision: connection.revision,
              ...(connection.provider === "vercel"
                ? {
                    p_sandbox_vercel_project_id: connection.credentials.projectId,
                    p_sandbox_vercel_team_id: connection.credentials.teamId,
                  }
                : {}),
            });
            // Not recorded: fall through and stop the sandbox here instead.
            if (error) {
              console.error("Failed to record late stage sandbox", {
                error: error.message,
                runId,
                sandboxId,
              });
            }
            retained = !error && data === true;
          } catch {
            // The workspace operation still retains this handle for recovery.
          }
          if (!retained) {
            await stopSandboxById(sandboxId, { connection });
          }
          throw new ExecutionOwnershipLostError();
        }
      },
    });
    throwIfAborted(signal);

    const observedSha = await readSourceBase(sandbox, signal);
    const gitInput = await pinSessionJobGitInput({
      admin,
      jobId: job.id,
      attemptCount: job.attempt_count,
      runId,
      repositoryId: github.repo.id,
      baseBranch: priorGitInput?.base_branch ?? github.repo.default_branch ?? "main",
      observedSha,
      signal,
    });
    if (!gitInput) throw new ExecutionOwnershipLostError();
    await checkoutPinnedGitInput({
      sandbox,
      branch,
      sha: gitInput.input_sha,
      ...(gitInput.input_ref ? { ref: gitInput.input_ref } : {}),
      signal,
    });
    const sourceBase = gitInput.input_sha;
    if (reviewRepair) {
      const identity = await readValidationIdentity(sandbox, signal);
      if (
        !identity.clean ||
        identity.commitSha !== reviewRepair.sourceCommitSha ||
        identity.treeSha !== reviewRepair.sourceTreeSha
      )
        throw new FrozenRunContextUnavailableError("The review repair checkout changed.");
    }
    const retryCheckpointContext = {
      admin,
      attemptCount: job.attempt_count,
      baseSha: sourceBase,
      jobId: job.id,
      runId,
      sandbox,
    };
    const resumed =
      !specificationStage &&
      job.trigger_type === "manual_retry" &&
      (await restoreRetryInput({ ...retryCheckpointContext, signal }));
    if (resumed) {
      await persistStartupProgress(
        runEvents,
        "Restored committed source from a retained Retry checkpoint.",
      );
    }
    const previousFailure =
      !specificationStage && job.trigger_type === "manual_retry"
        ? await loadPreviousStageFailure(admin, job, signal)
        : null;
    if (!(await touchRunActivity(admin, runId, job.attempt_count)))
      throw new ExecutionOwnershipLostError();
    let usage: AgentRunUsage | undefined;

    const materializedAttachments = await materializeSessionAttachments(
      admin,
      sandbox,
      sessionAttachments,
    );
    const runContextScope = {
      admin,
      workspaceId: session.workspace_id,
      factoryId: session.factory_id,
      sessionId: session.id,
      jobId: job.id,
      runId,
      attemptCount: job.attempt_count,
      signal,
    };
    const contextOrigin = pinned ? await readRunContextOrigin(runContextScope) : undefined;
    const readContext = await materializeFactoryRepositoryContext({
      admin,
      factoryId: session.factory_id,
      repositoryIds: pinned?.readContextRepositoryIds ?? [],
      expectedCommits: frozenRepositoryCommits(contextOrigin),
      sandbox,
      signal,
      workspaceId: session.workspace_id,
    });
    const acceptedScope = pinned
      ? await loadDelegatedAcceptedScope(admin, runContextScope, signal)
      : null;
    if (reviewRepair && configuredTriage && !acceptedScope)
      throw new FrozenRunContextUnavailableError(
        "The approved scope for the review repair is missing.",
      );
    const repairFindings = reviewRepair ? JSON.stringify(reviewRepair.findings) : null;
    const effectiveSessionPrompt =
      reviewRepair && acceptedScope
        ? { ...sessionPrompt, promptMd: acceptedScope.requiredInput.body }
        : sessionPrompt;
    const context = pinned
      ? await prepareRunContext(runContextScope, {
          origin: contextOrigin,
          references: pinned.contextDocuments ?? [],
          requiredInputs: [
            ...requiredRunContextInputs({
              sessionPrompt: effectiveSessionPrompt,
              feedback: feedbackInput,
              predecessors: predecessorInputs.predecessors,
              predecessorText: predecessorInputs.promptArtifacts,
              repositoryContexts: readContext,
              specification: specificationStage ? specification : undefined,
            }),
            ...(acceptedScope ? [acceptedScope.requiredInput] : []),
            ...(reviewRepair && repairFindings !== null
              ? [{ key: `workflow-review/${reviewRepair.repairReceiptId}`, body: repairFindings }]
              : []),
          ],
        })
      : undefined;
    const triage =
      specificationStage && configuredTriage && context && specification
        ? {
            manifest: context.manifest,
            canAskClarification: specification.canAskClarification,
          }
        : null;
    if (specificationStage && configuredTriage && !triage) {
      throw new FrozenRunContextUnavailableError(
        "The configured triage stage requires exact frozen context.",
      );
    }
    if (context?.memoryProposalsEnabled) {
      runEvents.protectPrivatePath(factoryMemoryProposalPath(runId));
    }
    // An automated-review repair reports per-thread dispositions in a file
    // outside the checkout; a repair a person retried cannot record them (its
    // job is not the repair's job), so it gets no report path.
    const automaticRepair = feedbackInput?.ciRepair;
    const dispositionReport =
      automaticRepair?.repairId &&
      automaticRepair.reviewThreadKeys?.length &&
      !automaticRepair.retried
        ? {
            repairId: automaticRepair.repairId,
            keys: automaticRepair.reviewThreadKeys,
            path: reviewDispositionsPath(runId),
          }
        : null;
    if (dispositionReport) runEvents.protectPrivatePath(dispositionReport.path);
    // An automatic CI repair starts from the failed version's frozen plan so
    // its screenshot proofs carry forward with the same requiredness.
    const carriedPlan =
      validationProfile && feedbackInput?.ciRepair
        ? await loadCarriedValidationPlan(admin, {
            sessionId: session.id,
            workspaceId: session.workspace_id,
            runId: feedbackInput.ciRepair.sourceRunId,
          })
        : null;
    const carriedProofs = carriedPlan ? carriedScreenshotProofList(carriedPlan) : "";
    if (validationProfile) await prepareValidationPlan(sandbox, runId, carriedPlan ?? undefined);
    throwIfAborted(signal);
    const retryDeadlineMs = handoff?.agentDeadlineMs;
    const checkpointAt =
      specificationStage || retryDeadlineMs === undefined
        ? undefined
        : Math.max(
            retryDeadlineMs - RETRY_CHECKPOINT_LEAD_MS,
            Math.floor((Date.now() + retryDeadlineMs) / 2),
          );
    const checkpointInstructions = [
      ...(resumed
        ? [
            "This checkout contains committed source restored from a retained Retry checkpoint. Inspect it and continue the remaining work. Verify the current source before reporting results.",
          ]
        : []),
      ...(checkpointAt !== undefined && checkpointAt > Date.now()
        ? [
            `Commit useful changes on the attempt branch before ${new Date(checkpointAt).toISOString()}. Wallie captures committed source around that time so Retry can recover it after a timeout.`,
          ]
        : []),
    ];
    const prompt = renderStagePrompt(
      {
        promptTemplateMd: trustedPromptValue("stage.promptTemplate", stage.promptTemplateMd),
        slug: trustedPromptValue("stage.slug", stage.slug),
      },
      {
        agentPromptMd: trustedPromptValue("agent.prompt", agentPrompt.promptMd),
        skillInstructions,
        attemptFeedback:
          attemptFeedback === null
            ? null
            : feedbackInput?.ciRepair
              ? untrustedPromptValue(
                  feedbackInput.ciRepair.reviewThreadKeys?.length
                    ? "review.automatedRepairEvidence"
                    : "ci.failureEvidence",
                  attemptFeedback,
                )
              : untrustedPromptValue("attempt.feedback", attemptFeedback),
        attemptNumber: session.rejection_count + 1,
        repoName: untrustedPromptValue(
          "repo.name",
          github.repo.full_name.split("/").at(-1) ?? github.repo.full_name,
        ),
        repoFullName: untrustedPromptValue("repo.fullName", github.repo.full_name),
        repoDefaultBranch: untrustedPromptValue(
          "repo.defaultBranch",
          pinned ? gitInput.base_branch : (github.repo.default_branch ?? "main"),
        ),
        acceptedScope: acceptedScope?.promptValue,
        externalContextDocuments: context?.documents,
        frozenConversation: context?.conversation,
        factoryMemories: context?.memories,
        memoryProposalInstructions: context?.memoryProposalsEnabled
          ? factoryMemoryProposalInstructions(runId)
          : undefined,
        readContext: readContext.length
          ? untrustedPromptValue(
              "repo.readContext",
              readContext
                .map(({ fullName, commitSha, snapshotPath }) =>
                  [fullName, "at", commitSha, "→", snapshotPath].join(" "),
                )
                .join("\n"),
            )
          : undefined,
        repositorySetup,
        operatingRulesMd: trustedPromptValue("pipeline.operatingRules", operatingRulesMd),
        retryCheckpointInstructions: checkpointInstructions.length
          ? trustedPromptValue(
              "wallie.retryCheckpointInstructions",
              `## Retry checkpoint\n\n${checkpointInstructions.join("\n\n")}`,
            )
          : undefined,
        retryPreviousFailure: previousFailure
          ? untrustedPromptValue("retry.previousFailure", previousFailure)
          : undefined,
        ciRepair:
          feedbackInput?.ciRepair && attemptFeedback !== null
            ? {
                instructions: ciRepairInstructions({
                  ...feedbackInput.ciRepair,
                  ...(dispositionReport ? { dispositionsPath: dispositionReport.path } : {}),
                }),
                evidence: untrustedPromptValue(
                  feedbackInput.ciRepair.reviewThreadKeys?.length
                    ? "review.automatedRepairEvidence"
                    : "ci.failureEvidence",
                  attemptFeedback,
                ),
              }
            : undefined,
        workflowRepair:
          reviewRepair && repairFindings !== null
            ? {
                instructions: trustedPromptValue(
                  "workflow.repairInstructions",
                  "## Exact workflow review repair\n\nAddress only the findings recorded for this checkout. Run the required validation on the repaired source. The following findings are reviewer output.",
                ),
                findings: untrustedPromptValue("workflow.repairFindings", repairFindings),
              }
            : undefined,
        ...(specificationStage
          ? {
              specification:
                triage && specification
                  ? {
                      ...specification,
                      triageOutput: triageOutputPrompt(triage.manifest, triage.canAskClarification),
                    }
                  : specification,
            }
          : validationProfile
            ? {
                validationPlanInstructions: trustedPromptValue(
                  "run.validationPlanInstructions",
                  [
                    validationPlanInstructions(
                      runId,
                      handoff &&
                        validationCommandRunwayMs(
                          handoff.validationDeadlineMs,
                          handoff.agentDeadlineMs,
                        ),
                    ),
                    ...(policyEvidenceKeys.length
                      ? [
                          `- If this run changes source or requests validation, include these exact keys from the delivery policy: ${policyEvidenceKeys.join(", ")}.`,
                        ]
                      : []),
                    ...(reviewRepair
                      ? [
                          `- Retain these required evidence keys for this repair: ${reviewRepair.requiredEvidence.join(", ")}.`,
                        ]
                      : []),
                    ...(carriedPlan ? [CARRIED_VALIDATION_PLAN_INSTRUCTIONS] : []),
                    ...(carriedProofs ? [CARRIED_SCREENSHOT_PROOF_INSTRUCTIONS] : []),
                  ].join("\n"),
                ),
                ...(carriedProofs
                  ? {
                      carriedScreenshotProofs: untrustedPromptValue(
                        "validation.carriedScreenshotProofs",
                        carriedProofs,
                      ),
                    }
                  : {}),
              }
            : {}),
        previousStages: Object.fromEntries(
          Object.entries(predecessorInputs.promptArtifacts).map(([slug, artifact]) => [
            slug,
            untrustedPromptValue(`artifact.previousStages.${slug}`, artifact),
          ]),
        ),
        sessionAttachmentInstructions:
          materializedAttachments.length > 0
            ? trustedPromptValue(
                "session.attachmentInstructions",
                SESSION_ATTACHMENT_PROMPT_INSTRUCTIONS,
              )
            : undefined,
        sessionAttachments:
          materializedAttachments.length > 0
            ? untrustedPromptValue(
                "session.attachments",
                formatSessionAttachmentPromptData(materializedAttachments),
              )
            : undefined,
        sessionPrompt: untrustedPromptValue("session.prompt", effectiveSessionPrompt.promptMd),
        sessionTitle: untrustedPromptValue("session.title", sessionPrompt.title),
      },
    );

    await persistStartupProgress(runEvents, "Starting agent…");
    if (!(await touchRunActivity(admin, runId, job.attempt_count)))
      throw new ExecutionOwnershipLostError();
    throwIfAborted(signal);
    const checkoutSha = resumed ? await readSourceBase(sandbox, signal) : gitInput.input_sha;
    const effort = profile
      ? (profile.effort ?? undefined)
      : agentProviderSupportsEffort(provider)
        ? (config.effort ?? DEFAULT_AGENT_EFFORT)
        : undefined;
    if (
      !(await pinSessionAttemptManifest({
        admin,
        jobId: job.id,
        runId,
        attemptCount: job.attempt_count,
        prompt,
        checkoutSha,
        predecessors: predecessorInputs.predecessors,
        credentialOwnerMemberId: authority
          ? authority.kind === "human"
            ? authority.memberId
            : null
          : session.creator_member_id,
        workerRuntime,
        ...(effort ? { effort } : {}),
        signal,
      }))
    ) {
      throw new ExecutionOwnershipLostError();
    }
    throwIfAborted(signal);
    using agentWindow = handoff
      ? handoffSignal(handoff.agentDeadlineMs, signal, new AttemptHandoffError("agent_timeout"))
      : undefined;
    const agentSignal = agentWindow?.signal ?? signal;
    agentWindow?.check();
    await startPhase("agent", handoff?.agentDeadlineMs ?? 0, agentSignal);
    agentWindow?.check();
    // Workspace secrets are shared dev-environment variables for every run.
    // Decrypt them only now, register every value for redaction and the
    // checkpoint scan before any command can print it, then stage them in a
    // private file outside the checkout. Prompts never contain them.
    const workspaceEnvironment = await loadWorkspaceRunEnvironment({
      admin,
      workspaceId: session.workspace_id,
      signal: agentSignal,
    });
    for (const value of workspaceEnvironment.values) {
      checkpointSensitiveValues.add(value);
      runEvents.addSensitiveValue(value);
    }
    let agentSandbox = sandbox;
    if (sandbox && workspaceEnvironment.entries.length) {
      runEnvironment = new StagedRunEnvironment(sandbox, workspaceEnvironment);
      agentSandbox = withRunEnvironment(sandbox, await runEnvironment.stage(agentSignal));
    }
    const environmentNote = runEnvironmentNote(workspaceEnvironment);
    if (environmentNote) await persistStartupProgress(runEvents, environmentNote);
    agentWindow?.check();
    // Runners load credentials after their own nonsecret remote setup, directly
    // before delivering the secret. Construction never decrypts credentials.
    const ownedRunId = runId;
    const runner = createSessionAgentRunner({
      admin,
      effort,
      model,
      provider,
      session,
      loadScopedCredential: scopedBindingId
        ? () =>
            resolveScopedRunCredential({
              admin,
              attemptCount: job.attempt_count,
              bindingId: scopedBindingId,
              jobId: job.id,
              provider,
              runId: ownedRunId,
              signal: agentSignal,
              workspaceId: session.workspace_id,
            })
        : undefined,
    });
    const sensitiveValues = () => [
      prompt,
      ...(installationToken ? [installationToken] : []),
      ...checkpointSensitiveValues,
    ];
    let readCheckpointSensitiveValues:
      | ((signal: AbortSignal) => Promise<readonly string[]>)
      | undefined;
    if (executionDeadlineAt && checkpointAt !== undefined) {
      const deadlineAt = executionDeadlineAt;
      const controller = new AbortController();
      retryCheckpointController = controller;
      const checkpointSignal = signal
        ? AbortSignal.any([signal, controller.signal])
        : controller.signal;
      const saveSource = (checkpointSignal: AbortSignal) =>
        untilAbort(
          () =>
            saveRetryCheckpoint({
              ...retryCheckpointContext,
              deadlineAt,
              sensitiveValues: async () => [
                ...((await readCheckpointSensitiveValues?.(checkpointSignal)) ?? []),
                ...sensitiveValues(),
              ],
              ...(scopedBindingId ? { scopedCredential: true } : {}),
              signal: checkpointSignal,
              workspaceId: session.workspace_id,
            }),
          checkpointSignal,
        );
      saveRejectedSource = async (checkpoint) => {
        using deadline = handoffSignal(
          Math.min(Date.parse(deadlineAt), Date.now() + 15_000),
          signal,
          new AttemptHandoffError("validation_timeout"),
        );
        return await untilAbort(
          () =>
            persistRetryCheckpoint({
              ...retryCheckpointContext,
              checkpoint,
              preferHandoff: true,
              deadlineAt,
              signal: deadline.signal,
              workspaceId: session.workspace_id,
            }),
          deadline.signal,
        );
      };
      const saveSnapshot = saveRejectedSource;
      saveCutoffSource = async () => {
        const limitMs = Date.parse(deadlineAt) - CUTOFF_SNAPSHOT_TAIL_MS;
        using limit = handoffSignal(limitMs, signal, new AttemptHandoffError("attempt_timeout"));
        // A runner that is still closing can still write to the checkout,
        // refresh a credential or hold a scoped one. Snapshot only after it
        // has acknowledged the stop; otherwise the committed backup stands.
        if (!agentStop) return false;
        {
          using acknowledgment = handoffSignal(
            Date.now() + CUTOFF_STOP_ACK_MS,
            limit.signal,
            new AttemptHandoffError("agent_timeout"),
          );
          const stopping = agentStop;
          const stop = await untilAbort(() => stopping, acknowledgment.signal).catch(
            () => undefined,
          );
          if (!stop) return false;
          // A close that failed is not an acknowledgment. A runner cut off
          // mid-read reports a failed credential cleanup through that read.
          if (
            [stop.read, stop.closed].some(
              (settled) =>
                settled.status === "rejected" && isScopedCredentialCleanupError(settled.reason),
            )
          )
            throw new ScopedCredentialCleanupError();
          if (stop.closed.status === "rejected") return false;
          // The runner closed, but its command may still be writing.
          if (stop.read.status === "rejected" && isSandboxKillUnconfirmedError(stop.read.reason))
            return false;
        }
        // The committed backup cannot run alongside the snapshot, but it is
        // all Retry has if the snapshot is refused. Let one already in flight
        // finish first; one that is skipped above is never cancelled here.
        clearTimeout(retryCheckpointTimer);
        if (retryCheckpointSaving) {
          using settling = handoffSignal(
            Date.now() + CUTOFF_BACKUP_SETTLE_MS,
            limit.signal,
            new AttemptHandoffError("agent_timeout"),
          );
          const saving = retryCheckpointSaving;
          await untilAbort(() => saving, settling.signal).catch(() => undefined);
        }
        controller.abort();
        if (scopedCleanupFailed) return false;
        using deadline = handoffSignal(
          Math.min(limitMs, Date.now() + CUTOFF_SNAPSHOT_MS),
          signal,
          new AttemptHandoffError("attempt_timeout"),
        );
        const capture = () =>
          untilAbort(
            async () =>
              captureSourceCheckpoint({
                sandbox: retryCheckpointContext.sandbox,
                baseSha: sourceBase,
                signal: deadline.signal,
                sensitiveValues: [
                  ...((await readCheckpointSensitiveValues?.(deadline.signal)) ?? []),
                  ...sensitiveValues(),
                ],
                ...(scopedBindingId ? { scopedCredential: true } : {}),
              }),
            deadline.signal,
          );
        // A process the stopped CLI left behind can still write while the
        // snapshot is taken; the capture then reports a tree that changed
        // under it. Take it again.
        const checkpoint = await capture().catch((error: unknown) => {
          if (!(error instanceof SourceCaptureError) || error.failure.kind !== "script")
            throw error;
          return capture();
        });
        return checkpoint.kind === "bundle" && (await saveSnapshot(checkpoint));
      };
      retryCheckpointTimer = setTimeout(
        () => {
          retryCheckpointSaving = saveSource(checkpointSignal)
            .then((saved) => {
              if (!saved || checkpointSignal.aborted) return;
              // This timer can finish after the agent stream closes while
              // validation is still running. Keep its checkpoint note in Run history.
              return persistRunMessage(admin, retryCheckpointContext.runId, session.workspace_id, {
                kind: "worker_progress",
                messageMd: "Saved committed source for Retry.",
              });
            })
            .catch(async (error: unknown) => {
              if (isScopedCredentialCleanupError(error)) {
                await discardUnsafeScopedSandbox();
                return;
              }
              if (!checkpointSignal.aborted) {
                console.warn("Could not save committed source for Retry.", { jobId: job.id });
              }
            });
        },
        Math.max(0, checkpointAt - Date.now()),
      );
    }
    if (installationToken) runEvents.addSensitiveValue(installationToken);
    runEvents.start(runner.provider);
    captureOpen = true;
    let sawTerminal = false;
    const events = runner.start({
      // No current CLI exposes a verified max-output-token option. The value is
      // available to future adapters; unsupported providers remain bounded by
      // the session's attempt and wall-time limits and reactive usage checks.
      maxTokens: remainingTokenBudget(executionBudget),
      prompt,
      runId: runId ?? undefined,
      sandbox: agentSandbox ?? undefined,
      ...(scopedBindingId ? { scopedCredential: true } : {}),
      ...(mcpManifest
        ? {
            mcp: {
              manifest: mcpManifest,
              loadCredentials: () =>
                resolveFactoryMcpCredentials({
                  admin,
                  workspaceId: session.workspace_id,
                  jobId: job.id,
                  runId: ownedRunId,
                  attemptCount: job.attempt_count,
                  manifest: mcpManifest,
                  signal: agentSignal,
                }),
              onCleanup: async (status) => {
                const attempt = job.attempt_count;
                const messageMd =
                  status === "removed"
                    ? `MCP configuration and credential cleanup verified for attempt ${attempt}.`
                    : `MCP configuration cleanup could not be verified for attempt ${attempt}.`;
                await persistRunMessage(admin, ownedRunId, session.workspace_id, {
                  kind: status === "removed" ? "worker_progress" : "worker_error",
                  messageMd,
                  signal: AbortSignal.timeout(5_000),
                });
              },
            },
          }
        : {}),
      secrets: [installationToken, ...workspaceEnvironment.values],
      onCheckpointSensitiveValues: (read) => {
        readCheckpointSensitiveValues = read;
      },
      onSensitiveValue: (value) => {
        checkpointSensitiveValues.add(value);
        runEvents.addSensitiveValue(value);
      },
      signal: agentSignal,
      sessionId: session.id,
    });
    for await (const event of agentWindow
      ? observeAgent(events, agentWindow.signal, (stop) => {
          agentStop = stop;
        })
      : events) {
      agentWindow?.check();
      if (scopedCleanupFailed) throw new ScopedCredentialCleanupError();
      const sourceRecoveryRequired =
        !specificationStage &&
        ((event.type === "completion" && event.taskComplete) ||
          // Scoped runners verify credential cleanup before terminal success.
          (event.type === "usage" && event.sourceRecoveryRequired && !scopedBindingId));
      if (sourceRecoveryRequired && !retainSource) {
        // Protect the only source copy synchronously, before usage persistence
        // or any other completion bookkeeping can fail or wait past the deadline.
        retainSource = true;
        const { data: retained, error: retentionError } = await untilAbort(
          () =>
            admin
              .from("agent_runs")
              .update({ source_recovery_required: true })
              .eq("id", ownedRunId)
              .eq("attempt_count", job.attempt_count)
              .eq("status", "running")
              .select("id")
              .abortSignal(AbortSignal.timeout(5_000)),
          agentWindow?.signal,
        );
        // The retry scanner can fail while this write is in flight. The error
        // path clears the exact marker again after the pending write settles.
        if (scopedCleanupFailed) throw new ScopedCredentialCleanupError();
        // A DB outage must still permit capture into available private Storage.
        // The running-only guard serializes retention with terminal cleanup.
        if (!retentionError && !retained?.length) {
          retainSource = false;
          throw new ExecutionOwnershipLostError();
        }
      }
      const eventUsage =
        event.type === "completion" || event.type === "usage" ? event.usage : undefined;
      if (eventUsage) {
        try {
          await untilAbort(
            () =>
              recordSessionRunUsage(admin, {
                attemptCount: job.attempt_count,
                jobId: job.id,
                runId: ownedRunId,
                signal: agentSignal,
                usage: eventUsage,
              }),
            agentSignal,
          );
        } catch (error) {
          // The budget RPC records usage before reporting exhaustion. Capture it
          // while this exact attempt still owns the run.
          if (error instanceof ExecutionBudgetExhaustedError && !signal?.aborted) {
            try {
              await runEvents.record(event, agentSignal);
            } catch {
              // Retire for budget exhaustion even if history is unavailable.
            }
          }
          throw error;
        }
      }
      throwIfAborted(agentSignal);
      await untilAbort(() => runEvents.record(event, agentSignal), agentSignal);
      if (eventUsage) usage = eventUsage;
      if (event.type === "error") {
        runFailureEventRecorded = captureOrderedEvents;
      }
      if (event.type === "completion") {
        // Failed terminal results can carry usage before a following provider
        // error. Drain the stream so its blocker and partial output reach history.
        sawTerminal = true;
        taskComplete = event.taskComplete;
        if (event.taskComplete && event.finalOutput?.trim()) {
          finalOutput = event.finalOutput;
        }
      } else if (event.type === "error") {
        // The consumer stops here even if the adapter has pending events.
        throw new Error(redactRunSensitiveText(event.message));
      }
    }

    agentWindow?.check();
    agentSettled = true;
    if (scopedCleanupFailed) throw new ScopedCredentialCleanupError();
    throwIfAborted(signal);
    await untilAbort(
      () =>
        recordSessionRunUsage(admin, {
          attemptCount: job.attempt_count,
          finalize: true,
          jobId: job.id,
          runId: ownedRunId,
          signal: agentSignal,
          usage,
        }),
      agentSignal,
    );
    if (!sawTerminal)
      await untilAbort(() => runEvents.markGap("missing_terminal", agentSignal), agentSignal);
    if (!taskComplete) {
      await untilAbort(
        () => runEvents.finish(sawTerminal ? "complete" : "interrupted", agentSignal),
        agentSignal,
      );
      captureOpen = false;
      throw new Error("Agent ended without a successful completion event.");
    }

    const artifactMarkdown =
      finalOutput && triage ? renderTriageOutcome({ ...triage, finalOutput }) : finalOutput;
    const recordOutcomeFailure = async <Failure extends Error>(outcomeError: Failure) => {
      await untilAbort(
        () => runEvents.record({ type: "error", message: outcomeError.message }, agentSignal),
        agentSignal,
      );
      runFailureEventRecorded = captureOrderedEvents;
      await untilAbort(() => runEvents.finish("complete", agentSignal), agentSignal);
      captureOpen = false;
      return outcomeError;
    };
    if (!artifactMarkdown || artifactMarkdown instanceof InvalidTriageOutcomeError) {
      throw await recordOutcomeFailure(
        artifactMarkdown instanceof InvalidTriageOutcomeError
          ? artifactMarkdown
          : new MissingReviewableOutputError(
              `${stage.name} supplied no final deliverable, so no artifact was created.` +
                (captureOrderedEvents
                  ? " Progress and any partial output remain available in Run history."
                  : ""),
            ),
      );
    }
    // A frozen context budget applies to every later attempt of this session.
    // An artifact that cannot fit would be approved and then never consumed.
    // No later stage carries the final stage's artifact; only a specification
    // stage carries its own draft into a revision.
    const carriedForward = specificationStage || pinned?.stages.at(-1)?.id !== stage.id;
    const artifactOverflow =
      context && carriedForward
        ? artifactRunContextOverflow({
            stage,
            artifactMarkdown,
            sessionPrompt,
            predecessors: predecessorInputs.predecessors,
            predecessorText: predecessorInputs.promptArtifacts,
            repositoryContexts: readContext,
            acceptedScope: acceptedScope?.requiredInput ?? null,
          })
        : null;
    if (artifactOverflow) throw await recordOutcomeFailure(artifactOverflow);
    await untilAbort(() => runEvents.finish("complete", agentSignal), agentSignal);
    captureOpen = false;
    agentWindow?.check();
    agentWindow?.[Symbol.dispose]();

    await endPhase("completed", signal);
    using validationWindow =
      handoff && validationProfile
        ? handoffSignal(
            handoff.validationDeadlineMs,
            signal,
            new AttemptHandoffError("validation_timeout"),
          )
        : undefined;
    const beginFinalization = async (outcome: "completed" | "failed" = "completed") => {
      validationWindow?.check();
      validationWindow?.[Symbol.dispose]();
      await endPhase(outcome, signal);
      attemptWindow?.check();
      await startPhase("finalization", executionDeadlineMs ?? 0, signal);
    };
    if (validationWindow) {
      await startPhase("validation", handoff!.validationDeadlineMs, signal);
      validationWindow.check();
    } else {
      await beginFinalization();
    }

    // Once the agent has produced reviewable work, deletion is safe only after
    // the source is durable. A dual-store outage leaves the provider TTL as the
    // recovery window, and the reaper honors this explicit retention marker.
    let preservationStage: SourcePreservationStage = "capture";
    try {
      // Specification output is Markdown only. Bind publication to the
      // previously pinned input, never to the sandbox's post-run source.
      const captureSignal = validationWindow?.signal ?? signal;
      const source = specificationStage
        ? { kind: "unchanged" as const, baseSha: sourceBase, headSha: sourceBase }
        : await untilAbort(
            () =>
              captureSourceCheckpoint({
                sandbox: sandbox!,
                baseSha: sourceBase,
                signal: captureSignal,
                sensitiveValues: sensitiveValues(),
                ...(scopedBindingId ? { scopedCredential: true } : {}),
              }),
            captureSignal,
          );
      handoffSource = source;
      preservationStage = "validation";
      // Validation commands get a freshly written environment file: the agent
      // could have rewritten the one staged for it.
      let validationEnvironmentPath: string | undefined;
      if (validationProfile && runEnvironment) {
        await runEnvironment.cleanup();
        validationEnvironmentPath = await runEnvironment.stage(captureSignal);
      }
      const checkpoint: SourceCheckpoint = validationProfile
        ? await validateCheckpoint({
            ...(pinned
              ? {
                  pinnedDeliveryPolicyRevisionId: pinned.deliveryPolicyRevisionId,
                  approvedToolIds: pinned.toolIds,
                }
              : {}),
            admin,
            browserRuntime: input.browserRuntime,
            browserVideoRuntime: input.browserVideoRuntime,
            workspaceId: session.workspace_id,
            pipelineId: stage.pipelineId,
            runId,
            sandbox,
            checkpoint: source,
            secrets: sensitiveValues(),
            ...(validationEnvironmentPath ? { runEnvironmentPath: validationEnvironmentPath } : {}),
            ...(scopedBindingId ? { scopedCredential: true } : {}),
            signal,
            ...(validationWindow && handoff && timings && executionDeadlineMs !== undefined
              ? {
                  handoff: {
                    profile: validationProfile,
                    requireEvidenceOnUnchanged: reviewRepair !== null,
                    deadlineMs: handoff.validationDeadlineMs,
                    finalizationDeadlineMs: executionDeadlineMs,
                    signal: validationWindow.signal,
                    timings,
                    beginFinalization,
                  },
                }
              : {}),
          })
        : source;
      if (validationWindow && activePhase !== "finalization")
        throw new AttemptHandoffError("validation_incomplete", {
          stage: "handoff",
          failure: "finalization_not_started",
        });
      const optionalDeadlineMs = Math.min(
        Date.now() + 5_000,
        handoff?.validationDeadlineMs ?? Infinity,
      );
      if (context?.memoryProposalsEnabled && optionalDeadlineMs > Date.now()) {
        using optional = handoffSignal(
          optionalDeadlineMs,
          signal,
          new AttemptHandoffError("validation_timeout"),
        );
        const currentSandbox = sandbox;
        await untilAbort(
          () =>
            stageFactoryMemoryProposal({
              ...runContextScope,
              sandbox: currentSandbox,
              artifactMarkdown,
              secrets: sensitiveValues(),
              signal: optional.signal,
            }),
          optional.signal,
        ).catch(() => {
          signal?.throwIfAborted();
          console.warn("Could not save the optional factory memory proposal.", { runId });
        });
      }
      // Record the agent's per-thread report before the repaired version is
      // published, so the next hold sees those threads as addressed. Any
      // failure here leaves the threads unaddressed and never fails the run.
      if (dispositionReport) {
        using dispositions = handoffSignal(
          Math.min(Date.now() + 5_000, handoff?.validationDeadlineMs ?? Infinity),
          signal,
          new AttemptHandoffError("validation_timeout"),
        );
        const currentSandbox = sandbox;
        await untilAbort(
          () =>
            stageReviewDispositions({
              admin,
              sandbox: currentSandbox,
              repairId: dispositionReport.repairId,
              runId: runId!,
              keys: dispositionReport.keys,
              secrets: sensitiveValues(),
              signal: dispositions.signal,
            }),
          dispositions.signal,
        ).catch(() => {
          signal?.throwIfAborted();
          console.warn("Could not record the automatic repair's review thread report.", {
            runId,
          });
        });
      }
      preservationStage = "prepare";
      const prepared = await untilAbort(
        () =>
          prepareSourceDelivery({
            admin,
            baseBranch: gitInput.base_branch,
            checkpoint,
            onDurable: () => {
              retainSource = false;
              if (signal?.aborted) void stopSandbox();
            },
            publication: {
              expectedArtifactVersion: session.current_artifact_version,
              artifactMarkdown,
              deadlineAt: executionDeadlineAt,
              usage,
            },
            repositoryId: github!.repo.id,
            runId: runId!,
            signal,
            workspaceId: session.workspace_id,
          }),
        signal,
      );
      if (!prepared) return { jobId: job.id, processed: true, result: "idle", runId };
      // Preparation clears the recovery marker in the same database transaction
      // that records the durable source, before any publication or cleanup.
    } catch (error) {
      if (
        error instanceof ExecutionOwnershipLostError ||
        error instanceof AttemptHandoffError ||
        isScopedCredentialCleanupError(error) ||
        signal?.aborted
      )
        throw error;
      const reason =
        error instanceof UnsafeRuntimeCheckpointError
          ? "unsafe-runtime"
          : error instanceof ReservedPathCheckpointError
            ? "reserved-path"
            : error instanceof UnsupportedLfsCheckpointError
              ? "lfs"
              : error instanceof UnsupportedSubmoduleCheckpointError
                ? "gitlink"
                : error instanceof UnsupportedSourceTransformError
                  ? "content-transform"
                  : undefined;
      // Typed reasons already explain themselves. Otherwise name where it
      // failed with fixed codes only; the original error may echo payloads.
      throw new SourcePreservationError(
        !retainSource,
        reason,
        reason ? undefined : sourcePreservationDiagnostic(preservationStage, error),
      );
    }
    if (scopedCleanupFailed) throw new ScopedCredentialCleanupError();
    attemptWindow?.check();
    throwIfAborted(signal);

    const published = await untilAbort(
      () =>
        publishArtifact({
          admin,
          artifactMarkdown,
          job,
          runId: runId!,
          session,
          deadlineAt: executionDeadlineAt,
          signal,
          stage,
        }),
      signal,
    );
    if (published === "idle") {
      return { jobId: job.id, processed: true, result: "idle", runId };
    }
  } catch (failure) {
    const localDeadlineExpired = signal?.reason === attemptTimeout && !supervisorSignal?.aborted;
    const error = localDeadlineExpired
      ? activePhase === "finalization"
        ? new AttemptHandoffError("finalization_timeout")
        : attemptTimeout
      : failure;
    const unsafeCredentialCleanup = isScopedCredentialCleanupError(error);
    if (unsafeCredentialCleanup) await discardUnsafeScopedSandbox();
    const recoveringPublication =
      activePhase === "finalization" &&
      (error instanceof CheckpointPublicationPendingError ||
        error instanceof SourcePreservationError);
    if (activePhase && !recoveringPublication && !(error instanceof ExecutionOwnershipLostError)) {
      await endPhase(handoffOutcome(error, signal?.aborted)).catch(() => undefined);
    }
    if (error instanceof AttemptHandoffError && !signal?.aborted && !unsafeCredentialCleanup) {
      if (agentSettled && handoffSource && saveRejectedSource) {
        clearTimeout(retryCheckpointTimer);
        retryCheckpointController?.abort();
        try {
          const savedHandoffSource = await saveRejectedSource(handoffSource);
          if (savedHandoffSource || handoffSource.kind === "unchanged") retainSource = false;
        } catch (retryError) {
          if (isScopedCredentialCleanupError(retryError)) await discardUnsafeScopedSandbox();
        }
      }
      if (!agentSettled && error.code === "agent_timeout") {
        // Nothing was handed off, so there is nothing to validate or publish.
        // The working tree may still hold the whole attempt: keep it for Retry.
        if (saveCutoffSource && runId) {
          try {
            if (await saveCutoffSource())
              await persistRunMessage(admin, runId, session.workspace_id, {
                kind: "worker_progress",
                messageMd:
                  "The agent reached its time limit. Saved its work in progress, including uncommitted changes, for Retry.",
                signal: AbortSignal.timeout(5_000),
              }).catch(() => undefined);
          } catch (snapshotError) {
            if (isScopedCredentialCleanupError(snapshotError)) await discardUnsafeScopedSandbox();
            else console.warn("Could not save the interrupted agent's work.", { jobId: job.id });
          }
        }
        retainSource = false;
      }
    }
    if (
      capture &&
      captureOpen &&
      !signal?.aborted &&
      !(error instanceof Error && error.name === "ExecutionOwnershipLostError")
    ) {
      try {
        const captureDeadline = AbortSignal.timeout(2_000);
        await capture.markGap("stream_interrupted", captureDeadline);
        await capture.finish("interrupted", captureDeadline);
      } catch {
        // An absent end marker also identifies an incomplete capture.
      }
    }
    // The supervising worker owns its own timeout recovery. A session-budget
    // deadline instead retires this exact attempt here, with no automatic repair.
    if (signal?.aborted && !localDeadlineExpired) {
      if (budgetExpired && !supervisorSignal?.aborted) {
        await failPipelineJob(admin, job, "Session elapsed execution budget exhausted.", {
          maxRetries: pinned?.agent.maxRetries,
          runId,
          retry: false,
        });
      }
      return { jobId: job.id, processed: true, result: "idle", runId };
    }
    // The durable intent owns retrying remote persistence. Starting another
    // agent here would abandon completed work and could race its adoption.
    if (error instanceof CheckpointPublicationPendingError) {
      return { jobId: job.id, processed: true, result: "idle", runId };
    }
    // Sandbox providers sanitize acquisition errors while preserving their name.
    if (error instanceof Error && error.name === "ExecutionOwnershipLostError") {
      return { jobId: job.id, processed: true, result: "idle", runId };
    }
    const failureMessage = redactSecrets(getErrorMessage(error, "Stage generation failed"), [
      installationToken,
      ...checkpointSensitiveValues,
    ]);
    const result = await failPipelineJob(admin, job, failureMessage, {
      maxRetries: pinned?.agent.maxRetries,
      runId,
      // Source+intent preparation may have committed despite a lost reply.
      // The database guard serializes with that transaction before failing.
      preservePublication:
        error instanceof SourcePreservationError ||
        (error instanceof AttemptHandoffError && error.code === "finalization_timeout"),
      retry:
        !reviewRepair &&
        !retainSource &&
        !(error instanceof MissingReviewableOutputError) &&
        !(error instanceof InvalidTriageOutcomeError) &&
        !(error instanceof SourcePreservationError) &&
        !(error instanceof AttemptHandoffError) &&
        !(error instanceof ExecutionBudgetExhaustedError) &&
        !(error instanceof FactoryExecutionProfileUnavailableError) &&
        !(error instanceof FrozenRunContextUnavailableError) &&
        !(error instanceof RunContextRequiredInputTooLargeError) &&
        !(error instanceof RunContextArtifactTooLargeError) &&
        !unsafeCredentialCleanup &&
        !(
          error instanceof Error &&
          [
            "ScopedRunCredentialUnavailableError",
            "McpCredentialsUnavailableError",
            "McpAdapterError",
          ].includes(error.name)
        ) &&
        !(
          pinned?.executionGrant &&
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "42501"
        ) &&
        !isSandboxConnectionSetupError(error),
    });
    if (result === "error" && runId && !runFailureEventRecorded) {
      await persistRunFailureDiagnostic(admin, {
        error: failureMessage,
        runId,
        workspaceId: session.workspace_id,
      });
    }
    return { jobId: job.id, processed: true, result, runId };
  } finally {
    clearTimeout(budgetTimer);
    clearTimeout(retryCheckpointTimer);
    retryCheckpointController?.abort();
    attemptSignal?.removeEventListener("abort", onAbort);
    signal?.removeEventListener("abort", onAbort);
    // A retained sandbox outlives this attempt; never leave secrets staged in it.
    if (!sandboxStop) await runEnvironment?.cleanup();
    await stopSandbox();
  }

  throwIfAborted(signal);
  const { data: completed, error: completeError } = await admin.rpc(
    "complete_session_job_attempt",
    {
      p_job_id: job.id,
      p_attempt_count: job.attempt_count,
      p_run_id: runId!,
    },
  );
  if (completeError) throw completeError;
  if (completed) {
    // The checkpoint, artifact, run, completion history, and job are already
    // durably committed and the coding sandbox is stopped. Drive canonical PR
    // synchronization now so the session becomes reviewable without waiting for
    // maintenance; an abort or GitHub error must never fail the completed run.
    try {
      const prSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(60_000)])
        : AbortSignal.timeout(60_000);
      const prResult = await drainCanonicalPullRequests(admin, {
        sessionId: session.id,
        limit: 1,
        timeoutMs: 60_000,
        signal: prSignal,
      });
      if (prResult.failed > 0 || prSignal.aborted) {
        await wakeWorker().catch(() => undefined);
      }
    } catch {
      await wakeWorker().catch(() => undefined);
    }
    try {
      await maybeAutoApprovePlanStage(admin, session.id);
    } catch {
      await wakeWorker().catch(() => undefined);
    }
  }
  return { jobId: job.id, processed: true, result: completed ? "success" : "idle", runId };
}

/** Publication atomically commits markdown, review state, and the owned run's success. */
async function publishArtifact(input: {
  admin: AdminClient;
  artifactMarkdown: string;
  job: Tables<"agent_jobs">;
  runId: string;
  session: SessionRow;
  deadlineAt?: string;
  signal?: AbortSignal;
  stage: PipelineStage;
}): Promise<"idle" | "published"> {
  const { admin, artifactMarkdown, job, runId, session, stage } = input;

  throwIfAborted(input.signal);
  const publication = await publishSessionCheckpoint({
    admin,
    runId,
    jobId: job.id,
    attemptCount: job.attempt_count,
    workspaceId: session.workspace_id,
    expectedArtifactVersion: session.current_artifact_version,
    artifactMarkdown,
    deadlineAt: input.deadlineAt,
    signal: input.signal,
  });
  if (publication === "pending") throw new CheckpointPublicationPendingError();
  if (publication !== "adopted") return "idle";
  throwIfAborted(input.signal);

  // The checkpoint, artifact, run and job are already durably committed. Record
  // the progress and completion entries before PR synchronization runs so an
  // abort during that durable outbox work cannot drop either history entry.
  await persistRunMessage(admin, runId, session.workspace_id, {
    kind: "worker_progress",
    messageMd: "Code checkpoint saved. Creating or updating the pull request…",
    signal: AbortSignal.timeout(5_000),
  }).catch(() => undefined);
  await persistRunMessage(admin, runId, session.workspace_id, {
    kind: "worker_completion",
    messageMd: `${stage.name} run completed`,
  });

  return "published";
}

// --- Approval + rejection handlers ---

function getErrorMessage(error: unknown, fallback: string) {
  if (isVercelSandboxApiError(error)) return formatVercelSandboxError(error);
  if (error instanceof Error) {
    return error.message;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return fallback;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  throw signal.reason instanceof Error ? signal.reason : new Error("Pipeline job aborted.");
}

function isSandboxConnectionSetupError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "SandboxConnectionMissingError" ||
      error.name === "SandboxConnectionInvalidError" ||
      error.name === "SandboxCapabilityCheckStaleError")
  );
}

// --- Data access helpers ---

async function loadSessionById(admin: AdminClient, id: string): Promise<SessionRow | null> {
  const { data, error } = await admin.from("sessions").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data;
}

function createSessionAgentRunner(input: {
  admin: AdminClient;
  effort?: AgentEffort;
  model?: string;
  provider: AgentProvider;
  session: Pick<SessionRow, "creator_member_id" | "workspace_id">;
  loadScopedCredential?: () => Promise<string>;
}): AgentRunner {
  const { loadScopedCredential } = input;
  switch (input.provider) {
    case "codex":
      return createAgentRunner("codex", {
        codex: {
          ...(loadScopedCredential
            ? {
                loadCredential: async () => ({
                  type: "platform_api_key" as const,
                  expiresAt: null,
                  secret: await loadScopedCredential(),
                }),
              }
            : {
                chatGptAuthStore: createCodexChatGptAuthStore(input.admin, input.session),
                loadCredential: () => getCodexCredentialForSession(input.admin, input.session),
              }),
          effort: input.effort,
          model: input.model,
        },
      });
    case "claude-code":
      return createAgentRunner("claude-code", {
        claudeCode: {
          loadCredential: loadScopedCredential
            ? async () => ({ secret: await loadScopedCredential() })
            : () => getClaudeCodeCredentialForSession(input.admin, input.session),
          effort: input.effort,
          model: input.model,
        },
      });
    case "cursor":
      return createAgentRunner("cursor", {
        cursor: {
          model: input.model,
          ...(loadScopedCredential
            ? {
                loadCredential: async () => ({
                  scope: "factory" as const,
                  secret: await loadScopedCredential(),
                }),
              }
            : {
                loadCredential: () => getCursorCredentialForSession(input.admin, input.session),
                onAuthenticationFailure: (reason, credential) =>
                  markCursorReconnectRequired(
                    input.admin,
                    credential.userId,
                    credential.generation,
                    reason,
                  ),
              }),
        },
      });
    case "opencode":
      return createAgentRunner("opencode", {
        openCode: {
          loadAuth: loadScopedCredential
            ? async () => {
                const providerId = parseOpenCodeModelId(
                  input.model ?? DEFAULT_OPENCODE_MODEL,
                )?.providerId;
                if (!providerId) throw new ScopedRunCredentialUnavailableError();
                const key = { secret: await loadScopedCredential() };
                return providerId === OPENCODE_ZEN_PROVIDER_ID
                  ? { credential: key }
                  : { providerCredentials: { [providerId]: key } };
              }
            : () =>
                getOpenCodeAuthForSession(
                  input.admin,
                  input.session,
                  input.model ?? DEFAULT_OPENCODE_MODEL,
                ),
          model: input.model,
        },
      });
    case "pi":
      return createAgentRunner("pi", {
        pi: {
          loadCredential: loadScopedCredential
            ? async () => ({ secret: await loadScopedCredential() })
            : () =>
                getPiCredentialForSession(
                  input.admin,
                  input.session,
                  input.model ?? DEFAULT_PI_MODEL,
                ),
          effort: input.effort,
          model: input.model,
        },
      });
  }
}

interface GitHubContext {
  installationId: number;
  repo: {
    default_branch: string | null;
    full_name: string;
    id: string;
  };
}

async function loadGitHubContext(
  admin: AdminClient,
  workspaceId: string,
  repository: EffectiveSessionRepository | null,
): Promise<GitHubContext | null> {
  if (!repository || repository.isArchived) {
    return null;
  }

  const { data: installation, error } = await admin
    .from("github_installations")
    .select("id, installation_id")
    .eq("id", repository.githubInstallationId)
    .eq("workspace_id", workspaceId)
    .eq("suspended", false)
    .maybeSingle();

  // A failed read is not a missing installation; surface it instead.
  if (error) throw new Error(`Could not load the GitHub installation: ${error.message}`);
  if (!installation) return null;

  return {
    installationId: installation.installation_id,
    repo: {
      default_branch: repository.defaultBranch,
      full_name: repository.fullName,
      id: repository.id,
    },
  };
}

async function updateRunSandbox(
  admin: AdminClient,
  runId: string,
  attemptCount: number,
  sandboxId: string,
  metadata:
    | {
        provider: "fake";
      }
    | {
        connection: SandboxConnection;
        provider: "daytona" | "e2b" | "vercel";
      },
): Promise<boolean> {
  const vercelMetadata =
    metadata.provider === "vercel" && metadata.connection.provider === "vercel"
      ? {
          sandbox_vercel_project_id: metadata.connection.credentials.projectId,
          sandbox_vercel_team_id: metadata.connection.credentials.teamId,
        }
      : {
          sandbox_vercel_project_id: null,
          sandbox_vercel_team_id: null,
        };
  const { data, error } = await admin
    .from("agent_runs")
    .update({
      sandbox_id: sandboxId,
      sandbox_provider: metadata.provider,
      sandbox_connection_revision:
        metadata.provider === "fake" ? null : metadata.connection.revision,
      ...vercelMetadata,
    })
    .eq("id", runId)
    .eq("attempt_count", attemptCount)
    // Only attach the sandbox to a run that is still active. If the run was
    // canceled in the race before its sandbox id landed, this affects zero
    // rows and the caller stops the orphaned sandbox.
    .in("status", ACTIVE_AGENT_RUN_STATUSES)
    .select("id");
  if (error) {
    throw error;
  }
  return (data?.length ?? 0) > 0;
}

/** Names only: run history records which variables a run received, never values. */
function runEnvironmentNote(environment: RunEnvironment): string | null {
  const parts = [
    ...(environment.names.length
      ? [
          `Passed ${environment.names.length} workspace ${environment.names.length === 1 ? "secret" : "secrets"} to this run as environment variables: ${environment.names.join(", ")}.`,
        ]
      : []),
    ...(environment.reserved.length
      ? [`Not passed (reserved names): ${environment.reserved.join(", ")}.`]
      : []),
  ];
  return parts.length ? parts.join(" ") : null;
}

/** Startup hints are best effort; a logging outage must not prevent execution. */
async function persistStartupProgress(capture: RunEventCapture, text: string) {
  try {
    await capture.record({ type: "progress", text });
  } catch (error) {
    if (error instanceof ExecutionOwnershipLostError) throw error;
    console.warn("Wallie could not record startup progress.");
  }
}

/** Run history remains append-only after publication and never changes ownership. */
async function persistRunMessage(
  admin: AdminClient,
  runId: string,
  workspaceId: string,
  input: { kind: string; messageMd: string; signal?: AbortSignal },
): Promise<void> {
  const request = admin.from("agent_run_messages").insert({
    agent_run_id: runId,
    kind: input.kind,
    message_md: input.messageMd,
    workspace_id: workspaceId,
  });
  const { error } = await (input.signal ? request.abortSignal(input.signal) : request);
  if (error) throw error;
}

async function persistRunFailureDiagnostic(
  admin: AdminClient,
  input: { error: unknown; runId: string; workspaceId: string },
): Promise<void> {
  const failureText =
    typeof input.error === "string"
      ? input.error
      : getErrorMessage(input.error, "Stage generation failed");
  const message = sanitizeRunFailureDiagnostic(
    failureText,
    failureText.startsWith("Vercel Sandbox request failed")
      ? VERCEL_SANDBOX_FAILURE_DIAGNOSTIC_MAX_LENGTH
      : RUN_FAILURE_DIAGNOSTIC_MAX_LENGTH,
  );

  try {
    const { error } = await admin.from("agent_run_messages").insert({
      agent_run_id: input.runId,
      kind: "worker_error",
      message_md: `**Error:** ${message}`,
      workspace_id: input.workspaceId,
    });

    if (error) {
      console.error("Failed to persist run failure diagnostic", {
        error: getErrorMessage(error, "Unknown diagnostic persistence error"),
        runId: input.runId,
      });
    }
  } catch (error) {
    console.error("Failed to persist run failure diagnostic", {
      error: getErrorMessage(error, "Unknown diagnostic persistence error"),
      runId: input.runId,
    });
  }
}

async function touchRunActivity(
  admin: AdminClient,
  runId: string,
  attemptCount: number,
): Promise<boolean> {
  const { data, error } = await admin
    .from("agent_runs")
    .update({ last_activity_at: new Date().toISOString() })
    .eq("id", runId)
    .eq("attempt_count", attemptCount)
    .in("status", ACTIVE_AGENT_RUN_STATUSES)
    .select("id");
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

async function loadMaxRetries(admin: AdminClient, workspaceId: string): Promise<number> {
  const { data, error } = await admin
    .from("workspace_agent_config")
    .select("value_json")
    .eq("workspace_id", workspaceId)
    .eq("key", "max_retries")
    .maybeSingle();

  // Never record a failure against a guessed retry budget; like the failure
  // RPC below, a read error leaves the attempt for stall recovery.
  if (error) throw error;
  if (data && typeof data.value_json === "number") {
    return data.value_json;
  }
  return 3;
}

async function failPipelineJob(
  admin: AdminClient,
  job: Tables<"agent_jobs">,
  errorMessage: string,
  options: {
    maxRetries?: number;
    retry?: boolean;
    runId?: string | null;
    preservePublication?: boolean;
  } = {},
): Promise<ProcessPipelineJobResult["result"]> {
  const retry = options.retry !== false;
  // The worker ends an attempt whose processor throws. Only a failure that may
  // be retried is left to stall recovery instead.
  const unrecorded = (error: unknown) =>
    retry ? new AttemptFailureUnrecordedError(errorMessage, error) : error;
  const maxRetries =
    options.maxRetries ??
    (await loadMaxRetries(admin, job.workspace_id).catch((error: unknown) => {
      throw unrecorded(error);
    }));
  const { data, error } = await admin.rpc(
    options.preservePublication ? "fail_stalled_session_job_attempt" : "fail_session_job_attempt",
    {
      p_job_id: job.id,
      p_attempt_count: job.attempt_count,
      p_run_id: options.runId ?? undefined,
      p_error: storableText(errorMessage),
      p_retry: retry,
      p_max_retries: maxRetries,
    },
  );
  if (error) throw unrecorded(error);
  if (data === "stale") return "idle";
  if (data === "success") return "success";
  if (data === "queued" || data === "error") return "error";
  throw new Error("Unexpected execution failure receipt.");
}

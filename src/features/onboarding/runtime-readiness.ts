import {
  type AgentConfigKey,
  type AgentProvider,
  ALLOWED_AGENT_CONFIG_KEYS,
  OPENCODE_ZEN_PROVIDER_ID,
  UNSET_AGENT_PROVIDER_FALLBACK,
  getRecommendedAgentConfigDefault,
  isAgentConfigKey,
  modelMatchesProvider,
  normalizeAgentProviderName,
  parseAgentConfigValue,
  parseOpenCodeModelId,
} from "@/lib/agent-config/contracts";
import { isMissingOrEmptyAgentProvider } from "@/lib/agent-config/drafts";
import { canSkipOnboardingStep } from "@/features/onboarding/flow";
import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import { sandboxCheckCredentialExpired } from "@/features/onboarding/check-presentation";
import { sandboxConnectionDetail } from "@/features/onboarding/sandbox-connection-health";
import type {
  OnboardingSetupHealth,
  WorkspaceOnboardingState,
  WorkspaceOnboardingStep,
} from "@/lib/onboarding/contracts";

export type AgentConfigMap = Partial<Record<AgentConfigKey, unknown>>;

export type RuntimeRequirement = {
  detail: string;
  id: string;
  label: string;
  passed: boolean;
  step: WorkspaceOnboardingStep;
};

export type RuntimeReadiness = {
  canComplete: boolean;
  invalidConfig: Array<{
    error: string;
    key: AgentConfigKey;
  }>;
  missingDefaultKeys: AgentConfigKey[];
  model: string;
  provider: AgentProvider;
  requirements: RuntimeRequirement[];
};

export type VerifyChecklistStatusTone = "accent" | "danger" | "neutral" | "success" | "warning";

export type VerifyChecklistItem = {
  detail: string;
  id:
    | "github"
    | "linear"
    | "pipeline"
    | "provider-credentials"
    | "repository-profile"
    | "repository-setup"
    | "runtime"
    | "sandbox"
    | "sandbox-connection";
  label: string;
  passed: boolean;
  statusLabel?: string;
  statusTone?: VerifyChecklistStatusTone;
  step: WorkspaceOnboardingStep;
};

export type VerifyBlocker = Omit<VerifyChecklistItem, "passed">;
export type VerifyChecklistMode = "onboarding" | "settings";

export function agentConfigEntriesToMap(
  entries: Array<{ key: string; value: unknown }>,
): AgentConfigMap {
  const result: AgentConfigMap = {};
  for (const entry of entries) {
    if (isAgentConfigKey(entry.key)) {
      result[entry.key] = entry.value;
    }
  }
  return result;
}

/**
 * The agent-config keys a person saved. Seeded rows (the provider a new
 * workspace starts with and migration backfills) are Wallie's defaults, so a
 * workspace with only those still reads as "not configured".
 */
export function savedAgentConfigKeys(
  rows: ReadonlyArray<{ key: string; seeded: boolean }>,
): AgentConfigKey[] {
  const saved = new Set(rows.filter((row) => !row.seeded).map((row) => row.key));
  return ALLOWED_AGENT_CONFIG_KEYS.filter((key) => saved.has(key));
}

/** Saved keys after a save: every key the save wrote is now a person's choice. */
export function withSavedAgentConfigKeys(
  savedKeys: readonly string[],
  justSaved: ReadonlyArray<{ key: string }>,
): AgentConfigKey[] {
  const saved = new Set([...savedKeys, ...justSaved.map((entry) => entry.key)]);
  return ALLOWED_AGENT_CONFIG_KEYS.filter((key) => saved.has(key));
}

export function resolveAgentConfigValue(key: AgentConfigKey, config: AgentConfigMap) {
  const value = config[key];
  if (key === "agent_provider" && isMissingOrEmptyAgentProvider(value)) {
    return getRecommendedAgentConfigDefault(key, resolveProvider(config));
  }
  return value ?? getRecommendedAgentConfigDefault(key, resolveProvider(config));
}

function resolveProvider(config: AgentConfigMap): AgentProvider {
  const rawProvider = config.agent_provider ?? UNSET_AGENT_PROVIDER_FALLBACK;
  return typeof rawProvider === "string"
    ? (normalizeAgentProviderName(rawProvider) ?? UNSET_AGENT_PROVIDER_FALLBACK)
    : UNSET_AGENT_PROVIDER_FALLBACK;
}

function resolveModel(config: AgentConfigMap): string {
  const rawModel = resolveAgentConfigValue("agent_model", config);
  return typeof rawModel === "string"
    ? rawModel
    : getRecommendedAgentConfigDefault("agent_model", resolveProvider(config)).toString();
}

export function buildRuntimeReadiness(input: {
  agentConfig: AgentConfigMap;
  claudeCodeConnection: OnboardingSetupHealth["claudeCodeConnection"];
  codexConnection: OnboardingSetupHealth["codexConnection"];
  cursorConnection?: OnboardingSetupHealth["cursorConnection"];
  openCodeConnection: OnboardingSetupHealth["openCodeConnection"];
  primaryRepositoryId: string | null;
  repositorySetup: OnboardingSetupHealth["repositorySetup"];
}): RuntimeReadiness {
  const provider = resolveProvider(input.agentConfig);
  const model = resolveModel(input.agentConfig);
  const missingDefaultKeys = ALLOWED_AGENT_CONFIG_KEYS.filter(
    (key) => input.agentConfig[key] === undefined,
  );
  const invalidConfig = ALLOWED_AGENT_CONFIG_KEYS.flatMap((key) => {
    const value = resolveAgentConfigValue(key, input.agentConfig);
    const parsed = parseAgentConfigValue(key, value);
    return parsed.ok ? [] : [{ key, error: parsed.error }];
  });
  const providerModelValid = modelMatchesProvider(provider, model);
  if (!providerModelValid) {
    invalidConfig.push({
      key: "agent_model",
      error:
        provider === "codex"
          ? 'Model must start with "gpt-", "o1", "o3", or "o4" for Codex.'
          : provider === "claude-code"
            ? 'Model must start with "claude-" for Claude Code.'
            : provider === "cursor"
              ? "Select a model returned by your Cursor account."
              : 'Model must use a lowercase "<provider-id>/<model-id>" identifier.',
    });
  }

  const requirements: RuntimeRequirement[] = [
    {
      detail: invalidConfig.length
        ? "Review the highlighted agent settings."
        : "The agent settings meet the setup requirements.",
      id: "agent-config",
      label: "Agent settings",
      passed: invalidConfig.length === 0,
      step: "runtime",
    },
  ];

  switch (provider) {
    case "codex":
      requirements.push({
        detail: input.codexConnection.connected
          ? "Your account has a Codex credential."
          : input.codexConnection.status === "expired" || input.codexConnection.reconnectRequired
            ? "Reconnect your Codex credential, then verify again."
            : "Connect Codex for your account.",
        id: "codex-connection",
        label: "Codex credential",
        passed: input.codexConnection.connected,
        step: "runtime",
      });
      break;
    case "claude-code":
      requirements.push(
        {
          detail: input.claudeCodeConnection.connected
            ? "Your account has an Anthropic API key saved."
            : "Save an Anthropic API key for your account.",
          id: "claude-code-connection",
          label: "Anthropic API key",
          passed: input.claudeCodeConnection.connected,
          step: "runtime",
        },
        {
          detail: providerModelValid
            ? "Claude Code model uses a claude-* id."
            : "Claude Code requires a claude-* model id.",
          id: "claude-model",
          label: "Claude model",
          passed: providerModelValid,
          step: "runtime",
        },
        {
          detail:
            input.repositorySetup.status === "ready" && input.repositorySetup.repositoryId
              ? "Selected repository setup is ready for sandboxed CLI runs."
              : "Selected repository Wallie setup must be ready before Claude Code can run.",
          id: "claude-repository",
          label: "Sandbox repository",
          passed:
            input.repositorySetup.status === "ready" &&
            Boolean(input.primaryRepositoryId) &&
            input.repositorySetup.repositoryId === input.primaryRepositoryId,
          step: "repository",
        },
      );
      break;
    case "cursor":
      requirements.push({
        detail: input.cursorConnection?.connected
          ? "Your account has a Cursor connection."
          : input.cursorConnection?.status === "expired" ||
              input.cursorConnection?.reconnectRequired
            ? "Reconnect Cursor, then verify again."
            : "Sign in with Cursor to use the models available on your plan.",
        id: "cursor-connection",
        label: "Cursor account",
        passed: input.cursorConnection?.connected === true,
        step: "runtime",
      });
      break;
    // Pi uses the same provider-keyed API keys that OpenCode saves.
    case "opencode":
    case "pi": {
      const parsedModel = parseOpenCodeModelId(model);
      const providerId = parsedModel?.providerId ?? OPENCODE_ZEN_PROVIDER_ID;
      const isZen = providerId === OPENCODE_ZEN_PROVIDER_ID;
      const hasProviderKey = isZen
        ? input.openCodeConnection.connected
        : (input.openCodeConnection.providers ?? []).some((item) => item.providerId === providerId);
      // The recommended `openrouter/…` models ask for the OpenRouter key by
      // name; the Zen key never satisfies them. A literal rather than the
      // provider-key-check labels keeps that module out of the workspace bundle.
      const serviceLabel = providerId === "openrouter" ? "OpenRouter" : null;
      requirements.push({
        detail: hasProviderKey
          ? isZen
            ? "Your account has an OpenCode Zen API key saved."
            : serviceLabel
              ? `Your ${serviceLabel} API key is saved.`
              : `Your account has a key saved for OpenCode provider “${providerId}”.`
          : isZen
            ? "Save an OpenCode Zen API key for your account."
            : serviceLabel
              ? `Save your ${serviceLabel} API key under provider ID “${providerId}”.`
              : `Save an API key for OpenCode provider “${providerId}”.`,
        id: isZen ? "opencode-connection" : "opencode-provider-connection",
        label: isZen
          ? "OpenCode Zen API key"
          : serviceLabel
            ? `${serviceLabel} API key`
            : `OpenCode ${providerId} API key`,
        passed: hasProviderKey,
        step: "runtime",
      });
      break;
    }
  }

  return {
    canComplete: requirements.every((requirement) => requirement.passed),
    invalidConfig,
    missingDefaultKeys,
    model,
    provider,
    requirements,
  };
}

function capabilityCheckMatchesSandboxConnection(
  check: NonNullable<OnboardingSetupHealth["latestSandboxCapabilityCheck"]>,
  connection: OnboardingSetupHealth["sandboxConnection"],
) {
  return (
    connection.connected &&
    connection.connectionRevision !== null &&
    check.sandboxProvider === connection.provider &&
    check.sandboxConnectionRevision === connection.connectionRevision
  );
}

function capabilityCheckMatchesAgent(
  check: NonNullable<OnboardingSetupHealth["latestSandboxCapabilityCheck"]>,
  runtime: Pick<RuntimeReadiness, "model" | "provider">,
) {
  return (
    (check.status === "running" && check.agentProvider == null && check.agentModel == null) ||
    (check.agentProvider === runtime.provider && check.agentModel === runtime.model)
  );
}

export function capabilityCheckMatchesCurrentSetup(health: OnboardingSetupHealth): boolean {
  const latestCheck = health.latestSandboxCapabilityCheck;
  if (!latestCheck) return false;
  const runtime = buildRuntimeReadiness({
    agentConfig: health.agentConfig.values,
    claudeCodeConnection: health.claudeCodeConnection,
    codexConnection: health.codexConnection,
    cursorConnection: health.cursorConnection,
    openCodeConnection: health.openCodeConnection,
    primaryRepositoryId: health.primaryRepositoryProfile.repositoryId,
    repositorySetup: health.repositorySetup,
  });
  const primaryRepositoryId = health.primaryRepositoryProfile.repositoryId;
  return (
    Boolean(primaryRepositoryId) &&
    latestCheck.githubRepositoryId === primaryRepositoryId &&
    capabilityCheckMatchesAgent(latestCheck, runtime) &&
    capabilityCheckMatchesSandboxConnection(latestCheck, health.sandboxConnection)
  );
}

function capabilityCheckIsPendingSandboxMetadata(
  check: NonNullable<OnboardingSetupHealth["latestSandboxCapabilityCheck"]>,
) {
  return (
    check.status === "running" &&
    check.sandboxProvider === null &&
    check.sandboxVercelTeamId === null &&
    check.sandboxVercelProjectId === null
  );
}

/**
 * Whether Linear is connected: a saved API key. Every workspace gets a default routing row when it
 * is created, and routing is edited in Workspace → Integrations and Factory → Connectors, so the
 * key is the only thing a workspace has to add. Onboarding's Verify step and Settings → Verify
 * setup both read Linear readiness from here.
 */
export function linearConnected(health: Pick<OnboardingSetupHealth, "linearKey">) {
  return health.linearKey.configured;
}

export function buildVerifyChecklist(input: {
  agentConfig: AgentConfigMap;
  health: OnboardingSetupHealth;
  mode?: VerifyChecklistMode;
  onboarding: WorkspaceOnboardingState;
}): VerifyChecklistItem[] {
  const runtimeReadiness = buildRuntimeReadiness({
    agentConfig: input.agentConfig,
    claudeCodeConnection: input.health.claudeCodeConnection,
    codexConnection: input.health.codexConnection,
    cursorConnection: input.health.cursorConnection,
    openCodeConnection: input.health.openCodeConnection,
    primaryRepositoryId: input.health.primaryRepositoryProfile.repositoryId,
    repositorySetup: input.health.repositorySetup,
  });
  const completedSteps = new Set(input.onboarding.completedSteps);
  const skippedSteps = new Set(input.onboarding.skippedSteps);
  const primaryRepositoryId = input.health.primaryRepositoryProfile.repositoryId;
  const { latestSandboxCapabilityCheck: latestCheck, sandboxConnection } = input.health;
  const latestCheckMatchesPrimaryRepository =
    Boolean(primaryRepositoryId) && latestCheck?.githubRepositoryId === primaryRepositoryId;
  const latestCheckMatchesSandboxConnection =
    latestCheckMatchesPrimaryRepository &&
    latestCheck !== null &&
    capabilityCheckMatchesAgent(latestCheck, runtimeReadiness) &&
    (capabilityCheckMatchesSandboxConnection(latestCheck, sandboxConnection) ||
      capabilityCheckIsPendingSandboxMetadata(latestCheck));
  const latestSelectedRepositoryCheckStatus = latestCheckMatchesPrimaryRepository
    ? latestCheckMatchesSandboxConnection
      ? latestCheck?.status
      : "stale"
    : null;
  const sandboxStatus = !sandboxConnection.connected
    ? ({ label: "Blocked", tone: "warning" } as const)
    : latestSelectedRepositoryCheckStatus === "success"
      ? ({ label: "Ready", tone: "success" } as const)
      : latestSelectedRepositoryCheckStatus === "running"
        ? ({ label: "Running", tone: "accent" } as const)
        : latestSelectedRepositoryCheckStatus === "error"
          ? ({ label: "Failed", tone: "danger" } as const)
          : latestSelectedRepositoryCheckStatus === "stale"
            ? ({ label: "Stale", tone: "warning" } as const)
            : primaryRepositoryId
              ? ({ label: "Not started", tone: "neutral" } as const)
              : ({ label: "Unavailable", tone: "neutral" } as const);
  const stepSatisfied = (step: WorkspaceOnboardingStep) =>
    completedSteps.has(step) || (canSkipOnboardingStep(step) && skippedSteps.has(step));
  const useSetupHealth = input.mode === "settings";
  const pipelinePassed = useSetupHealth
    ? input.health.defaultPipeline.configured
    : completedSteps.has("pipeline");
  // Linear is optional, as in onboarding: a saved key connects it, and skipping the Linear step
  // is a decision to start from prompts. A completed step whose key was later removed is not.
  const linearPassed = useSetupHealth
    ? linearConnected(input.health) || skippedSteps.has("linear")
    : stepSatisfied("linear");
  const runtimePassed = useSetupHealth
    ? input.health.agentConfig.configured || stepSatisfied("runtime")
    : stepSatisfied("runtime");

  // In onboarding mode these three items track *step completion*, not readiness —
  // a seeded pipeline can be "Ready" in Health while its step is still unfinished.
  // Label that state as "Not finished" (neutral) instead of "Blocked" (warning) so
  // the checklist never contradicts the Health panel for the same noun. Settings
  // mode already tracks readiness, so its default Ready/Blocked vocabulary stands.
  const stepCompletionStatus = (
    passed: boolean,
  ): Pick<VerifyChecklistItem, "statusLabel" | "statusTone"> | undefined =>
    useSetupHealth
      ? undefined
      : passed
        ? { statusLabel: "Done", statusTone: "success" }
        : { statusLabel: "Not finished", statusTone: "neutral" };

  return [
    {
      detail: input.health.githubInstallation.connected
        ? `Connected to ${input.health.githubInstallation.targetName ?? "GitHub"}.`
        : "Connect an active GitHub installation.",
      id: "github",
      label: "GitHub connected",
      passed: input.health.githubInstallation.connected,
      step: "github",
    },
    {
      detail: input.health.primaryRepositoryProfile.configured
        ? (input.health.primaryRepositoryProfile.fullName ?? "Repository profile saved.")
        : input.health.selectedRepository.fullName
          ? `Analyze and save a repository profile for ${input.health.selectedRepository.fullName}.`
          : "Select a repository before saving a repository profile.",
      id: "repository-profile",
      label: "Repository profile",
      passed: input.health.primaryRepositoryProfile.configured,
      step: "repository",
    },
    {
      detail: input.health.selectedRepository.configured
        ? input.health.repositorySetup.status === "ready"
          ? "Selected repository setup is ready."
          : input.health.repositorySetup.status === "pr_open"
            ? "Merge the repository’s setup pull request before verifying."
            : input.health.repositorySetup.status === "conflict"
              ? "Review the conflicting skill files in repository setup."
              : "Prepare the repository before verifying setup."
        : "Select a repository before running Wallie setup.",
      id: "repository-setup",
      label: "Repository setup",
      passed:
        input.health.repositorySetup.status === "ready" &&
        input.health.repositorySetup.repositoryId === primaryRepositoryId,
      step: "repository",
    },
    {
      detail: useSetupHealth
        ? input.health.defaultPipeline.configured
          ? input.health.defaultPipeline.stageCount === 1
            ? "1 pipeline stage is configured."
            : `${input.health.defaultPipeline.stageCount} pipeline stages are configured.`
          : "Configure a default pipeline."
        : completedSteps.has("pipeline")
          ? "Pipeline step completed."
          : "Complete the pipeline step.",
      id: "pipeline",
      label: useSetupHealth ? "Pipeline configured" : "Pipeline review",
      passed: pipelinePassed,
      step: "pipeline",
      ...stepCompletionStatus(pipelinePassed),
    },
    {
      detail: useSetupHealth
        ? linearConnected(input.health)
          ? "The Linear API key is saved. Issues route with the workspace’s Linear settings."
          : linearPassed
            ? "Linear was skipped. Sessions start from prompts until a Linear API key is saved."
            : "Save a Linear API key, or skip Linear in setup to start from prompts."
        : stepSatisfied("linear")
          ? "Linear step completed or skipped."
          : "Complete the Linear step.",
      id: "linear",
      label: useSetupHealth ? "Linear configured" : "Linear completed",
      passed: linearPassed,
      step: "linear",
      ...stepCompletionStatus(linearPassed),
    },
    {
      detail: useSetupHealth
        ? runtimePassed
          ? input.health.agentConfig.configured
            ? "Agent runtime configuration is saved."
            : "Runtime setup was skipped."
          : "Configure agent runtime settings."
        : stepSatisfied("runtime")
          ? "Runtime step completed or skipped."
          : "Complete the Runtime step.",
      id: "runtime",
      label: "Agent settings",
      passed: runtimePassed,
      step: "runtime",
      ...stepCompletionStatus(runtimePassed),
    },
    {
      detail: runtimeReadiness.canComplete
        ? `Your account meets the setup requirements for ${AGENT_PROVIDER_LABELS[runtimeReadiness.provider]}.`
        : runtimeReadiness.requirements
            .filter((requirement) => !requirement.passed)
            .map((requirement) => requirement.detail)
            .join(" "),
      id: "provider-credentials",
      label: useSetupHealth ? "Your provider access" : "Agent access",
      passed: runtimeReadiness.canComplete,
      step: "runtime",
    },
    {
      detail: sandboxConnectionDetail(sandboxConnection),
      id: "sandbox-connection",
      label: "Sandbox connected",
      passed: sandboxConnection.connected,
      statusLabel: sandboxConnection.connected ? "Ready" : "Blocked",
      statusTone: sandboxConnection.connected ? "success" : "warning",
      step: "sandbox",
    },
    {
      detail: !sandboxConnection.connected
        ? "Connect a sandbox provider before running a capability check."
        : latestSelectedRepositoryCheckStatus === "success"
          ? "Latest selected-repository sandbox capability check succeeded."
          : latestSelectedRepositoryCheckStatus === "running"
            ? "Sandbox capability check is still running."
            : latestSelectedRepositoryCheckStatus === "error"
              ? sandboxCheckCredentialExpired(latestCheck)
                ? "Reconnect your agent, then run the sandbox check again."
                : "The last sandbox check didn’t pass. Review its result before trying again."
              : latestSelectedRepositoryCheckStatus === "stale"
                ? `Run a sandbox capability check for the connected ${sandboxConnection.providerLabel} account.`
                : primaryRepositoryId
                  ? "Run a sandbox capability check for the selected repository."
                  : "Save a repository profile before running a sandbox capability check.",
      id: "sandbox",
      label: "Sandbox capability check",
      passed: sandboxConnection.connected && latestSelectedRepositoryCheckStatus === "success",
      statusLabel: sandboxStatus.label,
      statusTone: sandboxStatus.tone,
      step: "verify",
    },
  ];
}

export function verifyBlockersFromChecklist(checklist: VerifyChecklistItem[]): VerifyBlocker[] {
  return checklist
    .filter((item) => !item.passed)
    .map((item) => ({
      detail: item.detail,
      id: item.id,
      label: item.label,
      step: item.step,
    }));
}

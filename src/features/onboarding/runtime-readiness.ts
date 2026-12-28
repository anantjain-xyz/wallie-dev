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
import { sandboxCheckCredentialExpired } from "@/features/onboarding/check-presentation";
import { sandboxConnectionDetail } from "@/features/onboarding/sandbox-connection-health";
import type {
  OnboardingSetupHealth,
  WorkspaceOnboardingState,
  WorkspaceOnboardingStep,
} from "@/lib/onboarding/contracts";
import { AGENT_PROVIDER_LABELS } from "@/lib/sandbox/types";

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
  model: string;
  provider: AgentProvider;
  requirements: RuntimeRequirement[];
};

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
  /** Needs attention, but no other check waits on it. */
  standalone?: boolean;
  statusLabel?: string;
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
  const providerModelValid = modelMatchesProvider(provider, model);
  const configValid =
    providerModelValid &&
    ALLOWED_AGENT_CONFIG_KEYS.every(
      (key) => parseAgentConfigValue(key, resolveAgentConfigValue(key, input.agentConfig)).ok,
    );

  const requirements: RuntimeRequirement[] = [
    {
      detail: configValid
        ? "The agent settings meet the setup requirements."
        : providerModelValid
          ? "Review the highlighted agent settings."
          : `Choose a model that ${AGENT_PROVIDER_LABELS[provider]} supports.`,
      id: "agent-config",
      label: "Agent settings",
      passed: configValid,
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
              ? input.repositorySetup.repositoryId === input.primaryRepositoryId
                ? "Selected repository setup is ready for sandboxed CLI runs."
                : "Save the selected repository’s profile before Claude Code can run."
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
    ...health,
    agentConfig: health.agentConfig.values,
    primaryRepositoryId: health.primaryRepositoryProfile.repositoryId,
  });
  const primaryRepositoryId = health.primaryRepositoryProfile.repositoryId;
  return (
    Boolean(primaryRepositoryId) &&
    latestCheck.githubRepositoryId === primaryRepositoryId &&
    capabilityCheckMatchesAgent(latestCheck, runtime) &&
    capabilityCheckMatchesSandboxConnection(latestCheck, health.sandboxConnection)
  );
}

/**
 * Whether Linear is connected: a saved API key (`linearNeedsReconnect` covers a connector left on
 * an older one). Every workspace gets a default routing row when it
 * is created, and routing is edited in Workspace → Integrations and Factory → Connectors, so the
 * key is the only thing a workspace has to add. Onboarding's Verify step and Settings → Verify
 * setup both read Linear readiness from here.
 */
export function linearConnected(health: Pick<OnboardingSetupHealth, "linearKey">) {
  return health.linearKey.configured;
}

/**
 * Whether the Linear connector was set up with a key that has since been replaced. It does nothing
 * until someone reconnects it in Factory → Connectors, so Linear must not read as done.
 */
export function linearNeedsReconnect(
  health: Pick<OnboardingSetupHealth, "linearConnector" | "linearKey">,
) {
  return linearConnected(health) && health.linearConnector === "needs_reconnect";
}

export const LINEAR_RECONNECT_DETAIL =
  "The Linear API key changed, so mapped teams and projects stopped syncing. Reconnect Linear in Factory → Connectors.";

export function buildVerifyChecklist(input: {
  agentConfig: AgentConfigMap;
  health: OnboardingSetupHealth;
  mode?: VerifyChecklistMode;
  onboarding: WorkspaceOnboardingState;
}): VerifyChecklistItem[] {
  const runtimeReadiness = buildRuntimeReadiness({
    ...input.health,
    agentConfig: input.agentConfig,
    primaryRepositoryId: input.health.primaryRepositoryProfile.repositoryId,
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
    capabilityCheckMatchesSandboxConnection(latestCheck, sandboxConnection);
  const latestSelectedRepositoryCheckStatus = latestCheckMatchesPrimaryRepository
    ? latestCheckMatchesSandboxConnection
      ? latestCheck?.status
      : "stale"
    : null;
  const sandboxStatusLabel = !sandboxConnection.connected
    ? "Blocked"
    : latestSelectedRepositoryCheckStatus === "success"
      ? "Ready"
      : latestSelectedRepositoryCheckStatus === "running"
        ? "Running"
        : latestSelectedRepositoryCheckStatus === "error"
          ? "Failed"
          : latestSelectedRepositoryCheckStatus === "stale"
            ? "Stale"
            : primaryRepositoryId
              ? "Not started"
              : "Unavailable";
  const stepSatisfied = (step: WorkspaceOnboardingStep) =>
    completedSteps.has(step) || (canSkipOnboardingStep(step) && skippedSteps.has(step));
  const useSetupHealth = input.mode === "settings";
  const pipelinePassed = useSetupHealth
    ? input.health.defaultPipeline.configured
    : completedSteps.has("pipeline");
  // Linear is optional, as in onboarding: a saved key connects it, and skipping the Linear step
  // is a decision to start from prompts. A completed step whose key was later removed is not.
  // Settings also fails it while the connector must be reconnected; onboarding only shows that,
  // because the fix is outside setup.
  const needsReconnect = linearNeedsReconnect(input.health);
  const linearPassed = useSetupHealth
    ? !needsReconnect && (linearConnected(input.health) || skippedSteps.has("linear"))
    : stepSatisfied("linear");
  const runtimePassed = useSetupHealth
    ? input.health.agentConfig.configured || stepSatisfied("runtime")
    : stepSatisfied("runtime");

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
          ? input.health.repositorySetup.repositoryId === primaryRepositoryId
            ? "Selected repository setup is ready."
            : "Save the selected repository’s profile to finish setup."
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
    },
    {
      detail: useSetupHealth
        ? needsReconnect
          ? LINEAR_RECONNECT_DETAIL
          : linearConnected(input.health)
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
      // Sessions and the sandbox check run without the connector.
      ...(useSetupHealth && needsReconnect ? { standalone: true } : {}),
      step: "linear",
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
      statusLabel: sandboxStatusLabel,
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

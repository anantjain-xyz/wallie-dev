import { describe, expect, it } from "vitest";

import {
  buildRuntimeReadiness,
  buildVerifyChecklist,
  capabilityCheckMatchesCurrentSetup,
  linearConnected,
  resolveAgentConfigValue,
  savedAgentConfigKeys,
  verifyBlockersFromChecklist,
  withSavedAgentConfigKeys,
} from "@/features/onboarding/runtime-readiness";
import type { OnboardingSetupHealth, WorkspaceOnboardingState } from "@/lib/onboarding/contracts";

const repositoryId = "11111111-1111-4111-8111-111111111111";
const currentCheck = {
  agentModel: "gpt-5.5",
  agentProvider: "codex",
  capabilities: {},
  checkedAt: "2026-05-16T18:00:00.000Z",
  errorText: null,
  githubRepositoryId: repositoryId,
  id: "check-1",
  sandboxConnectionRevision: "revision-vercel-2",
  sandboxProvider: "vercel",
  sandboxVercelProjectId: "prj_123",
  sandboxVercelTeamId: "team_123",
  status: "success",
} satisfies NonNullable<OnboardingSetupHealth["latestSandboxCapabilityCheck"]>;

function health(overrides: Partial<OnboardingSetupHealth> = {}): OnboardingSetupHealth {
  return {
    agentConfig: {
      configured: true,
      configuredKeys: ["agent_model", "agent_provider"],
      status: "present",
      values: {
        agent_model: "gpt-5.5",
        agent_provider: "codex",
      },
    },
    codexConnection: {
      accountEmail: null,
      checkedAt: "2026-05-16T18:00:01.000Z",
      connected: true,
      credentialType: "codex_access_token",
      expiresAt: "2026-05-16T20:00:00.000Z",
      reconnectReason: null,
      reconnectRequired: false,
      status: "connected",
      updatedAt: "2026-05-16T18:00:00.000Z",
    },
    claudeCodeConnection: {
      checkedAt: "2026-05-16T18:00:01.000Z",
      connected: true,
      status: "connected",
      updatedAt: "2026-05-16T18:00:00.000Z",
    },
    openCodeConnection: {
      checkedAt: "2026-05-16T18:00:01.000Z",
      connected: true,
      providers: [],
      status: "connected",
      updatedAt: "2026-05-16T18:00:00.000Z",
    },
    defaultPipeline: {
      configured: true,
      pipelineId: "pipeline-1",
      stageCount: 6,
      status: "ready",
    },
    githubInstallation: {
      connected: true,
      installationId: 123,
      status: "present",
      suspended: false,
      targetName: "wallie",
      updatedAt: "2026-05-16T18:00:00.000Z",
    },
    latestSandboxCapabilityCheck: { ...currentCheck },
    sandboxConnection: {
      anyConnected: true,
      connected: true,
      connectedProviders: ["vercel"],
      connectionRevision: "revision-vercel-2",
      displayName: "wallie-sandboxes",
      lastValidationError: null,
      provider: "vercel",
      providerLabel: "Vercel Sandbox",
      status: "connected",
      updatedAt: "2026-05-16T18:00:00.000Z",
    },
    selectedRepository: {
      configured: true,
      fullName: "acme/app",
      repositoryId,
      status: "ready",
    },
    linearKey: { configured: true, status: "present", updatedAt: "2026-05-16T18:00:00.000Z" },
    linearRouting: { configured: true, status: "present", updatedAt: "2026-05-16T18:00:00.000Z" },
    primaryRepositoryProfile: {
      configured: true,
      fullName: "acme/app",
      repositoryId,
      status: "ready",
    },
    repositorySetup: {
      configured: true,
      repositoryId,
      status: "ready",
    },
    workspaceSecrets: {
      configuredKeys: ["LINEAR_API_KEY"],
    },
    ...overrides,
  };
}

function onboarding(overrides: Partial<WorkspaceOnboardingState> = {}): WorkspaceOnboardingState {
  return {
    completedAt: null,
    completedSteps: ["github", "repository", "pipeline", "linear", "runtime"],
    createdAt: "2026-05-16T18:00:00.000Z",
    currentStep: "verify",
    dismissedAt: null,
    id: "onboarding-1",
    selectedGithubRepositoryId: repositoryId,
    skippedSteps: [],
    status: "in_progress",
    updatedAt: "2026-05-16T18:00:00.000Z",
    workspaceId: "workspace-1",
    ...overrides,
  };
}

describe("buildRuntimeReadiness", () => {
  it("resolves missing and legacy-empty agent_provider values to Codex", () => {
    expect(resolveAgentConfigValue("agent_provider", {})).toBe("codex");
    expect(resolveAgentConfigValue("agent_provider", { agent_provider: "" })).toBe("codex");
    expect(resolveAgentConfigValue("agent_provider", { agent_provider: "   " })).toBe("   ");
    expect(resolveAgentConfigValue("agent_provider", { agent_provider: "claude-code" })).toBe(
      "claude-code",
    );
  });
  it("requires Codex connection for the codex provider", () => {
    expect(
      buildRuntimeReadiness({
        agentConfig: { agent_model: "gpt-5.5", agent_provider: "codex" },
        claudeCodeConnection: health().claudeCodeConnection,
        codexConnection: health().codexConnection,
        openCodeConnection: health().openCodeConnection,
        primaryRepositoryId: repositoryId,
        repositorySetup: health().repositorySetup,
      }).canComplete,
    ).toBe(true);

    expect(
      buildRuntimeReadiness({
        agentConfig: { agent_model: "gpt-5.5", agent_provider: "codex" },
        claudeCodeConnection: health().claudeCodeConnection,
        codexConnection: {
          accountEmail: null,
          checkedAt: "2026-05-16T18:00:01.000Z",
          connected: false,
          credentialType: null,
          expiresAt: null,
          reconnectReason: null,
          reconnectRequired: false,
          status: "missing",
          updatedAt: null,
        },
        openCodeConnection: health().openCodeConnection,
        primaryRepositoryId: repositoryId,
        repositorySetup: health().repositorySetup,
      }).canComplete,
    ).toBe(false);
  });

  it("requires claude-* models and ready repository setup for claude-code", () => {
    expect(
      buildRuntimeReadiness({
        agentConfig: { agent_model: "gpt-5-codex", agent_provider: "claude-code" },
        claudeCodeConnection: health().claudeCodeConnection,
        codexConnection: health().codexConnection,
        openCodeConnection: health().openCodeConnection,
        primaryRepositoryId: repositoryId,
        repositorySetup: health().repositorySetup,
      }).canComplete,
    ).toBe(false);

    expect(
      buildRuntimeReadiness({
        agentConfig: { agent_model: "claude-opus-4-7[1m]", agent_provider: "claude-code" },
        claudeCodeConnection: health().claudeCodeConnection,
        codexConnection: health().codexConnection,
        openCodeConnection: health().openCodeConnection,
        primaryRepositoryId: repositoryId,
        repositorySetup: { configured: false, repositoryId, status: "not_set_up" },
      }).canComplete,
    ).toBe(false);
  });

  it("requires an Anthropic API key for claude-code", () => {
    expect(
      buildRuntimeReadiness({
        agentConfig: { agent_model: "claude-opus-4-7[1m]", agent_provider: "claude-code" },
        claudeCodeConnection: {
          checkedAt: "2026-05-16T18:00:01.000Z",
          connected: false,
          status: "missing",
          updatedAt: null,
        },
        codexConnection: health().codexConnection,
        openCodeConnection: health().openCodeConnection,
        primaryRepositoryId: repositoryId,
        repositorySetup: health().repositorySetup,
      }).canComplete,
    ).toBe(false);
  });

  it("resolves an unset model from the selected provider", () => {
    expect(
      buildRuntimeReadiness({
        agentConfig: { agent_provider: "claude-code" },
        claudeCodeConnection: health().claudeCodeConnection,
        codexConnection: health().codexConnection,
        openCodeConnection: health().openCodeConnection,
        primaryRepositoryId: repositoryId,
        repositorySetup: health().repositorySetup,
      }).model,
    ).toBe("claude-opus-5-5");
  });

  it("asks a new OpenCode workspace for an OpenRouter key, not an OpenCode Zen key", () => {
    const zenOnly = buildRuntimeReadiness({
      agentConfig: { agent_provider: "opencode" },
      claudeCodeConnection: health().claudeCodeConnection,
      codexConnection: health().codexConnection,
      openCodeConnection: { ...health().openCodeConnection, connected: true, providers: [] },
      primaryRepositoryId: repositoryId,
      repositorySetup: health().repositorySetup,
    });
    expect(zenOnly.model).toBe("openrouter/anthropic/claude-opus-5.5");
    expect(zenOnly.canComplete).toBe(false);
    expect(zenOnly.requirements.find((item) => item.id === "opencode-connection")).toBeUndefined();
    expect(
      zenOnly.requirements.find((item) => item.id === "opencode-provider-connection"),
    ).toMatchObject({
      detail: "Save your OpenRouter API key under provider ID “openrouter”.",
      label: "OpenRouter API key",
      passed: false,
    });

    const ready = buildRuntimeReadiness({
      agentConfig: { agent_provider: "opencode" },
      claudeCodeConnection: health().claudeCodeConnection,
      codexConnection: health().codexConnection,
      openCodeConnection: {
        ...health().openCodeConnection,
        connected: false,
        providers: [{ providerId: "openrouter", updatedAt: "2026-12-12T00:00:00.000Z" }],
      },
      primaryRepositoryId: repositoryId,
      repositorySetup: health().repositorySetup,
    });
    expect(ready.canComplete).toBe(true);
    expect(
      ready.requirements.find((item) => item.id === "opencode-provider-connection"),
    ).toMatchObject({ detail: "Your OpenRouter API key is saved.", passed: true });
  });

  it("does not fail the agent-config requirement for Cursor Auto catalog ids", () => {
    const readiness = buildRuntimeReadiness({
      agentConfig: { agent_model: "auto-smart", agent_provider: "cursor" },
      claudeCodeConnection: health().claudeCodeConnection,
      codexConnection: health().codexConnection,
      cursorConnection: {
        accountEmail: null,
        checkedAt: "2026-05-16T18:00:01.000Z",
        connected: true,
        expiresAt: null,
        reconnectReason: null,
        reconnectRequired: false,
        status: "connected",
        updatedAt: "2026-05-16T18:00:00.000Z",
      },
      openCodeConnection: health().openCodeConnection,
      primaryRepositoryId: repositoryId,
      repositorySetup: health().repositorySetup,
    });

    expect(readiness.requirements.find((item) => item.id === "agent-config")?.passed).toBe(true);
  });

  it("requires an OpenCode Zen key, opencode/* model, and ready repository", () => {
    const ready = buildRuntimeReadiness({
      agentConfig: { agent_model: "opencode/gpt-5.6-sol", agent_provider: "opencode" },
      claudeCodeConnection: health().claudeCodeConnection,
      codexConnection: health().codexConnection,
      openCodeConnection: health().openCodeConnection,
      primaryRepositoryId: repositoryId,
      repositorySetup: health().repositorySetup,
    });
    expect(ready.canComplete).toBe(true);
    expect(ready.model).toBe("opencode/gpt-5.6-sol");

    expect(
      buildRuntimeReadiness({
        agentConfig: { agent_model: "gpt-5.6-sol", agent_provider: "opencode" },
        claudeCodeConnection: health().claudeCodeConnection,
        codexConnection: health().codexConnection,
        openCodeConnection: health().openCodeConnection,
        primaryRepositoryId: repositoryId,
        repositorySetup: health().repositorySetup,
      }).canComplete,
    ).toBe(false);

    expect(
      buildRuntimeReadiness({
        agentConfig: { agent_model: "opencode/gpt-5.6-sol", agent_provider: "opencode" },
        claudeCodeConnection: health().claudeCodeConnection,
        codexConnection: health().codexConnection,
        openCodeConnection: {
          checkedAt: "2026-05-16T18:00:01.000Z",
          connected: false,
          providers: [],
          status: "missing",
          updatedAt: null,
        },
        primaryRepositoryId: repositoryId,
        repositorySetup: health().repositorySetup,
      }).canComplete,
    ).toBe(false);
  });

  it("requires a matching per-provider key for custom OpenCode model ids", () => {
    const missing = buildRuntimeReadiness({
      agentConfig: { agent_model: "opencode-go/glm-5.3", agent_provider: "opencode" },
      claudeCodeConnection: health().claudeCodeConnection,
      codexConnection: health().codexConnection,
      openCodeConnection: {
        ...health().openCodeConnection,
        connected: true,
        providers: [],
      },
      primaryRepositoryId: repositoryId,
      repositorySetup: health().repositorySetup,
    });
    expect(missing.canComplete).toBe(false);
    expect(
      missing.requirements.find((item) => item.id === "opencode-provider-connection"),
    ).toMatchObject({
      passed: false,
      label: "OpenCode opencode-go API key",
    });

    const ready = buildRuntimeReadiness({
      agentConfig: { agent_model: "opencode-go/glm-5.3", agent_provider: "opencode" },
      claudeCodeConnection: health().claudeCodeConnection,
      codexConnection: health().codexConnection,
      openCodeConnection: {
        checkedAt: "2026-05-16T18:00:01.000Z",
        connected: false,
        providers: [{ providerId: "opencode-go", updatedAt: "2026-09-01T00:00:00.000Z" }],
        status: "missing",
        updatedAt: null,
      },
      primaryRepositoryId: repositoryId,
      repositorySetup: health().repositorySetup,
    });
    expect(ready.canComplete).toBe(true);
    expect(ready.requirements.find((item) => item.id === "opencode-connection")).toBeUndefined();
  });
});

describe("buildVerifyChecklist", () => {
  it("returns no blockers when all verification requirements pass", () => {
    const current = health({
      latestSandboxCapabilityCheck: {
        ...currentCheck,
        sandboxVercelProjectId: null,
        sandboxVercelTeamId: null,
      },
    });
    const checklist = buildVerifyChecklist({
      agentConfig: current.agentConfig.values,
      health: current,
      onboarding: onboarding(),
    });

    expect(capabilityCheckMatchesCurrentSetup(current)).toBe(true);
    expect(verifyBlockersFromChecklist(checklist)).toEqual([]);
  });

  it("uses sandbox-neutral capability guidance when the active provider is disconnected", () => {
    const checklist = buildVerifyChecklist({
      agentConfig: health().agentConfig.values,
      health: health({
        sandboxConnection: {
          anyConnected: false,
          connected: false,
          connectedProviders: [],
          connectionRevision: null,
          displayName: null,
          lastValidationError: null,
          provider: "vercel",
          providerLabel: "Vercel Sandbox",
          status: "missing",
          updatedAt: null,
        },
      }),
      onboarding: onboarding(),
    });

    expect(checklist.find((item) => item.id === "sandbox")).toMatchObject({
      detail: "Connect a sandbox provider before running a capability check.",
      passed: false,
      statusLabel: "Blocked",
    });
  });

  it("blocks an exact receipt when the active provider is disabled", () => {
    const current = health();
    current.sandboxConnection = {
      ...current.sandboxConnection,
      connected: false,
      lastValidationError: "Vercel Sandbox is disabled in this Wallie deployment.",
      status: "error",
    };
    const checklist = buildVerifyChecklist({
      agentConfig: current.agentConfig.values,
      health: current,
      onboarding: onboarding(),
    });

    expect(capabilityCheckMatchesCurrentSetup(current)).toBe(false);
    expect(checklist.find((item) => item.id === "sandbox")).toMatchObject({
      passed: false,
      statusLabel: "Blocked",
    });
  });

  it("links blockers to their owning onboarding steps", () => {
    const checklist = buildVerifyChecklist({
      agentConfig: { agent_model: "gpt-5.5", agent_provider: "codex" },
      health: health({
        latestSandboxCapabilityCheck: null,
        repositorySetup: { configured: false, repositoryId, status: "conflict" },
      }),
      onboarding: onboarding({ completedSteps: ["github", "repository", "pipeline"] }),
    });

    expect(verifyBlockersFromChecklist(checklist)).toMatchObject([
      { id: "repository-setup", step: "repository" },
      { id: "linear", step: "linear" },
      { id: "runtime", step: "runtime" },
      { id: "sandbox", step: "verify" },
    ]);
  });

  it("labels sandbox checklist state without treating every non-success as blocked", () => {
    const sandboxItem = (checkHealth: Partial<OnboardingSetupHealth>) =>
      buildVerifyChecklist({
        agentConfig: health().agentConfig.values,
        health: health(checkHealth),
        onboarding: onboarding(),
      }).find((item) => item.id === "sandbox");

    expect(sandboxItem({ latestSandboxCapabilityCheck: null })).toMatchObject({
      passed: false,
      statusLabel: "Not started",
      statusTone: "neutral",
    });
    const legacyPending = {
      ...currentCheck,
      agentModel: null,
      agentProvider: null,
      sandboxConnectionRevision: null,
      sandboxProvider: null,
      sandboxVercelProjectId: null,
      sandboxVercelTeamId: null,
      status: "running" as const,
    };
    expect(
      capabilityCheckMatchesCurrentSetup(health({ latestSandboxCapabilityCheck: legacyPending })),
    ).toBe(false);
    expect(sandboxItem({ latestSandboxCapabilityCheck: legacyPending })).toMatchObject({
      passed: false,
      statusLabel: "Running",
      statusTone: "accent",
    });
    expect(
      sandboxItem({
        latestSandboxCapabilityCheck: {
          ...currentCheck,
          errorText: "sandbox failed",
          status: "error",
        },
      }),
    ).toMatchObject({ passed: false, statusLabel: "Failed", statusTone: "danger" });
    expect(
      sandboxItem({
        latestSandboxCapabilityCheck: null,
        primaryRepositoryProfile: {
          configured: false,
          fullName: null,
          repositoryId: null,
          status: "missing",
        },
      }),
    ).toMatchObject({ passed: false, statusLabel: "Unavailable", statusTone: "neutral" });
  });

  it("shows a current reservation without agent metadata as running, not ready", () => {
    const current = health({
      latestSandboxCapabilityCheck: {
        ...currentCheck,
        agentProvider: null,
        agentModel: null,
        sandboxVercelProjectId: null,
        sandboxVercelTeamId: null,
        status: "running",
      },
    });
    const checklist = buildVerifyChecklist({
      agentConfig: current.agentConfig.values,
      health: current,
      onboarding: onboarding(),
    });

    expect(capabilityCheckMatchesCurrentSetup(current)).toBe(true);
    expect(checklist.find((item) => item.id === "sandbox")).toMatchObject({
      passed: false,
      statusLabel: "Running",
      statusTone: "accent",
    });
  });

  it("labels unfinished onboarding steps as 'Not finished', never 'Blocked', so Health and Verify never contradict", () => {
    const checklist = buildVerifyChecklist({
      agentConfig: health().agentConfig.values,
      // Pipeline is objectively ready in Health, but its step is not yet completed.
      health: health(),
      onboarding: onboarding({ completedSteps: ["github", "repository"] }),
    });
    const item = (id: string) => checklist.find((entry) => entry.id === id);

    expect(item("pipeline")).toMatchObject({
      passed: false,
      statusLabel: "Not finished",
      statusTone: "neutral",
    });
    expect(item("linear")).toMatchObject({
      passed: false,
      statusLabel: "Not finished",
      statusTone: "neutral",
    });
    expect(item("runtime")).toMatchObject({
      passed: false,
      statusLabel: "Not finished",
      statusTone: "neutral",
    });
    // No onboarding step-completion item may render the warning "Blocked" vocabulary.
    for (const id of ["pipeline", "linear", "runtime"]) {
      expect(item(id)?.statusTone).not.toBe("warning");
    }
  });

  it("marks finished onboarding steps as 'Done'", () => {
    const checklist = buildVerifyChecklist({
      agentConfig: health().agentConfig.values,
      health: health(),
      onboarding: onboarding(),
    });
    const item = (id: string) => checklist.find((entry) => entry.id === id);

    expect(item("pipeline")).toMatchObject({ passed: true, statusLabel: "Done" });
    expect(item("linear")).toMatchObject({ passed: true, statusLabel: "Done" });
    expect(item("runtime")).toMatchObject({ passed: true, statusLabel: "Done" });
  });

  it("keeps Settings-mode readiness vocabulary (no step-completion override)", () => {
    const checklist = buildVerifyChecklist({
      agentConfig: health().agentConfig.values,
      health: health({
        defaultPipeline: { configured: false, pipelineId: null, stageCount: 0, status: "missing" },
      }),
      mode: "settings",
      onboarding: onboarding({ completedSteps: [], skippedSteps: [] }),
    });
    const pipeline = checklist.find((entry) => entry.id === "pipeline");

    // Settings mode tracks readiness, so an unconfigured pipeline keeps the default
    // Ready/Blocked vocabulary (no statusLabel override) consistent with Health.
    expect(pipeline?.passed).toBe(false);
    expect(pipeline?.statusLabel).toBeUndefined();
    expect(pipeline?.statusTone).toBeUndefined();
  });

  it("treats skipped optional steps as satisfied", () => {
    const checklist = buildVerifyChecklist({
      agentConfig: health().agentConfig.values,
      health: health(),
      onboarding: onboarding({
        completedSteps: ["github", "repository", "pipeline"],
        skippedSteps: ["linear", "runtime"],
      }),
    });

    expect(verifyBlockersFromChecklist(checklist)).toEqual([]);
  });

  it("can verify Settings from setup health instead of onboarding step flags", () => {
    const checklist = buildVerifyChecklist({
      agentConfig: health().agentConfig.values,
      health: health(),
      mode: "settings",
      onboarding: onboarding({
        completedSteps: [],
        skippedSteps: [],
      }),
    });

    expect(verifyBlockersFromChecklist(checklist)).toEqual([]);
  });

  it("does not let stale onboarding Linear completion override Settings health", () => {
    const checklist = buildVerifyChecklist({
      agentConfig: health().agentConfig.values,
      health: health({
        linearKey: { configured: false, status: "missing", updatedAt: null },
      }),
      mode: "settings",
      onboarding: onboarding({
        completedSteps: ["github", "repository", "pipeline", "linear", "runtime"],
      }),
    });

    expect(verifyBlockersFromChecklist(checklist)).toEqual([
      {
        detail: "Save a Linear API key, or skip Linear in setup to start from prompts.",
        id: "linear",
        label: "Linear configured",
        step: "linear",
      },
    ]);
  });

  it("counts a saved Linear key as configured in Settings without saved routing", () => {
    // Every workspace has default routing; onboarding no longer saves any.
    const current = health({
      linearKey: { configured: true, status: "present", updatedAt: "2026-05-16T18:00:00.000Z" },
      linearRouting: { configured: false, status: "missing", updatedAt: null },
    });
    const checklist = buildVerifyChecklist({
      agentConfig: current.agentConfig.values,
      health: current,
      mode: "settings",
      onboarding: onboarding({ completedSteps: [], skippedSteps: [] }),
    });

    expect(linearConnected(current)).toBe(true);
    expect(checklist.find((item) => item.id === "linear")).toMatchObject({
      detail: "The Linear API key is saved. Issues route with the workspace’s Linear settings.",
      passed: true,
    });
  });

  it("accepts a skipped Linear step in Settings, as onboarding Verify does", () => {
    const current = health({
      linearKey: { configured: false, status: "missing", updatedAt: null },
    });
    const checklist = buildVerifyChecklist({
      agentConfig: current.agentConfig.values,
      health: current,
      mode: "settings",
      onboarding: onboarding({ completedSteps: [], skippedSteps: ["linear"] }),
    });

    expect(linearConnected(current)).toBe(false);
    expect(checklist.find((item) => item.id === "linear")).toMatchObject({
      detail: "Linear was skipped. Sessions start from prompts until a Linear API key is saved.",
      passed: true,
    });
  });

  it("blocks sandbox checks that belong to a different repository", () => {
    const current = health({
      latestSandboxCapabilityCheck: {
        ...currentCheck,
        githubRepositoryId: "22222222-2222-4222-8222-222222222222",
      },
    });
    const checklist = buildVerifyChecklist({
      agentConfig: current.agentConfig.values,
      health: current,
      onboarding: onboarding(),
    });
    const sandboxItem = checklist.find((item) => item.id === "sandbox");

    expect(capabilityCheckMatchesCurrentSetup(current)).toBe(false);
    expect(sandboxItem).toMatchObject({
      detail: "Run a sandbox capability check for the selected repository.",
      passed: false,
    });
  });

  it("blocks successful sandbox checks from a previous Vercel project", () => {
    const checklist = buildVerifyChecklist({
      agentConfig: health().agentConfig.values,
      health: health({
        latestSandboxCapabilityCheck: {
          ...currentCheck,
          sandboxConnectionRevision: "revision-old-project",
          sandboxVercelProjectId: "prj_old",
        },
      }),
      onboarding: onboarding(),
    });
    const sandboxItem = checklist.find((item) => item.id === "sandbox");

    expect(sandboxItem).toMatchObject({
      detail: "Run a sandbox capability check for the connected Vercel Sandbox account.",
      passed: false,
      statusLabel: "Stale",
      statusTone: "warning",
    });
  });

  it("marks a successful check from the previous provider as stale", () => {
    const checklist = buildVerifyChecklist({
      agentConfig: health().agentConfig.values,
      health: health({
        sandboxConnection: {
          anyConnected: true,
          connected: true,
          connectedProviders: ["e2b"],
          connectionRevision: currentCheck.sandboxConnectionRevision,
          displayName: "E2B",
          lastValidationError: null,
          provider: "e2b",
          providerLabel: "E2B",
          status: "connected",
          updatedAt: "2026-05-16T18:00:00.000Z",
        },
      }),
      onboarding: onboarding(),
    });

    expect(checklist.find((item) => item.id === "sandbox")).toMatchObject({
      passed: false,
      statusLabel: "Stale",
      statusTone: "warning",
    });
  });

  it.each([
    ["a pre-revision receipt for the same project", { sandboxConnectionRevision: null }],
    [
      "a receipt before rotation of the same connection",
      { sandboxConnectionRevision: "revision-vercel-1" },
    ],
    ["a receipt for a different agent provider", { agentProvider: "claude-code" }],
    ["a receipt for a different agent model", { agentModel: "gpt-old" }],
    ["a successful receipt without agent metadata", { agentProvider: null, agentModel: null }],
    [
      "a running receipt for the previous revision",
      {
        agentProvider: null,
        agentModel: null,
        sandboxConnectionRevision: "revision-vercel-1",
        status: "running" as const,
      },
    ],
  ])("marks %s as stale", (_label, receipt) => {
    const current = health({ latestSandboxCapabilityCheck: { ...currentCheck, ...receipt } });
    const checklist = buildVerifyChecklist({
      agentConfig: current.agentConfig.values,
      health: current,
      onboarding: onboarding(),
    });

    expect(capabilityCheckMatchesCurrentSetup(current)).toBe(false);
    expect(checklist.find((item) => item.id === "sandbox")).toMatchObject({
      passed: false,
      statusLabel: "Stale",
    });
  });

  it("does not match an unversioned receipt to an unversioned connection", () => {
    const current = health({
      latestSandboxCapabilityCheck: { ...currentCheck, sandboxConnectionRevision: null },
      sandboxConnection: { ...health().sandboxConnection, connectionRevision: null },
    });

    expect(capabilityCheckMatchesCurrentSetup(current)).toBe(false);
    expect(
      buildVerifyChecklist({
        agentConfig: current.agentConfig.values,
        health: current,
        onboarding: onboarding(),
      }).find((item) => item.id === "sandbox"),
    ).toMatchObject({ passed: false, statusLabel: "Stale" });
  });
});

describe("saved agent config keys", () => {
  const seededWorkspaceRows = [{ key: "agent_provider", seeded: true }];
  const explicitlySavedRows = [
    { key: "max_retries", seeded: false },
    { key: "agent_provider", seeded: false },
    { key: "agent_model", seeded: true },
  ];

  it("ignores rows Wallie seeded and keeps rows a person saved", () => {
    expect(savedAgentConfigKeys(seededWorkspaceRows)).toEqual([]);
    expect(savedAgentConfigKeys(explicitlySavedRows)).toEqual(["max_retries", "agent_provider"]);
  });

  it("counts every key a save wrote, including the seeded provider", () => {
    expect(withSavedAgentConfigKeys([], [{ key: "agent_provider" }])).toEqual(["agent_provider"]);
    expect(withSavedAgentConfigKeys(["max_retries"], [{ key: "agent_effort" }])).toEqual([
      "max_retries",
      "agent_effort",
    ]);
  });

  it.each([
    {
      configuredKeys: savedAgentConfigKeys(seededWorkspaceRows),
      detail: "Runtime setup was skipped.",
      name: "a fresh workspace with only the seeded provider",
    },
    {
      configuredKeys: savedAgentConfigKeys(explicitlySavedRows),
      detail: "Agent runtime configuration is saved.",
      name: "a workspace whose settings were saved",
    },
  ])("reports $name in Settings", ({ configuredKeys, detail }) => {
    const base = health();
    const current = health({
      agentConfig: {
        ...base.agentConfig,
        configured: configuredKeys.length > 0,
        configuredKeys,
        status: configuredKeys.length > 0 ? "present" : "missing",
      },
    });
    const checklist = buildVerifyChecklist({
      agentConfig: current.agentConfig.values,
      health: current,
      mode: "settings",
      onboarding: onboarding({ completedSteps: [], skippedSteps: ["runtime"] }),
    });

    expect(checklist.find((item) => item.id === "runtime")).toMatchObject({ detail, passed: true });
  });
});

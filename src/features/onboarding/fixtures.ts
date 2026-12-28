import type { WorkspaceGitHubRepository } from "@/features/github/data";
import type { LinkableGitHubInstallation } from "@/features/github/linkable-installations";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import type { DraftPipelineStage } from "@/features/onboarding/pipeline-draft";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import { deriveActiveSandboxConnectionHealth } from "@/features/onboarding/sandbox-connection-health";
import type { RepositoryProfileState } from "@/lib/repo-inference/contracts";
import type { SandboxCapabilityCheckState } from "@/lib/sandbox-capabilities/contracts";
import type { SandboxSettingsResponse } from "@/lib/sandbox-connections/contracts";
import { DEFAULT_LINEAR_ROUTING_CONFIG } from "@/lib/linear-routing/contracts";

export const configuredPipeline = {
  id: "pipeline-1",
  isDefault: true,
  name: "Default",
  operatingRulesMd: "",
  stages: [
    {
      anyoneCanApprove: false,
      approverMemberIds: [],
      description: "Product",
      id: "stage-product",
      name: "Product",
      pipelineId: "pipeline-1",
      position: 1,
      promptTemplateMd: "Product prompt",
      slug: "product",
    },
  ],
};

export function draftStage(overrides: Partial<DraftPipelineStage> = {}): DraftPipelineStage {
  return {
    anyoneCanApprove: false,
    approverMemberIds: ["member-1"],
    description: "Product requirements",
    id: "stage-product",
    key: "stage-product",
    name: "Product",
    promptTemplateMd: "Write a spec.",
    slug: "product",
    ...overrides,
  };
}

/** A connected organization installation. */
export const githubInstallationPreview = {
  appId: 123,
  id: "installation-preview",
  installationId: 123,
  installationUrl: "https://github.com/settings/installations/123",
  permissions: {},
  suspended: false,
  targetName: "northwind",
  targetType: "Organization",
  updatedAt: "2026-09-06T19:15:00.000Z",
};

/** Installations the fixture user already uses in other workspaces, for the "Link it" picker. */
export const linkableGitHubInstallations: LinkableGitHubInstallation[] = [
  {
    installationId: 123,
    targetName: "acme",
    targetType: "Organization",
    workspaceNames: ["Acme Production", "Acme Staging"],
  },
  {
    installationId: 456,
    targetName: "riley-park",
    targetType: "User",
    workspaceNames: ["Riley’s sandbox"],
  },
];

/**
 * Installations GitHub listed after Find on GitHub: one the fixture user's other
 * workspaces already use, and one no workspace uses.
 */
export const githubInstallationChoices: LinkableGitHubInstallation[] = [
  { installationId: 123, targetName: "acme", targetType: "Organization", workspaceNames: [] },
  {
    installationId: 789,
    targetName: "northwind-labs",
    targetType: "Organization",
    workspaceNames: [],
  },
];

export function repository(id: string, overrides: Partial<WorkspaceGitHubRepository> = {}) {
  return {
    defaultBranch: "main",
    defaultProgrammingLanguage: "TypeScript",
    description: null,
    fullName: `acme/${id}`,
    htmlUrl: `https://github.com/acme/${id}`,
    id,
    isArchived: false,
    isPrivate: false,
    name: id,
    onboarding: {
      conflictReport: [],
      githubRepositoryId: id,
      installedSkillVersion: null,
      setupPrNumber: null,
      setupPrUrl: null,
      status: "not_set_up",
      updatedAt: null,
    },
    profile: null,
    ...overrides,
  } satisfies WorkspaceGitHubRepository;
}

export function profile(
  githubRepositoryId: string,
  overrides: Partial<RepositoryProfileState> = {},
) {
  return {
    buildCommand: "pnpm build",
    createdAt: "2026-05-16T18:00:00.000Z",
    envKeySuggestions: [],
    frameworkHints: ["next"],
    githubRepositoryId,
    id: `profile-${githubRepositoryId}`,
    inferenceConfidence: "manual",
    inferenceSources: [{ path: "package.json", reason: "Read package metadata" }],
    installCommand: "pnpm install",
    isPrimary: true,
    languageHints: ["typescript"],
    packageManager: "pnpm",
    setupNotes: "",
    testCommand: "pnpm test",
    updatedAt: "2026-05-16T18:00:00.000Z",
    workspaceId: "workspace-1",
    ...overrides,
  } satisfies RepositoryProfileState;
}

export function workspaceSecret(
  key: string,
  overrides: Partial<WorkspaceOnboardingData["workspaceSecrets"][number]> = {},
) {
  return {
    id: `secret-${key.toLowerCase()}`,
    key,
    updatedAt: "2026-05-16T18:00:00.000Z",
    valuePreview: "...value",
    ...overrides,
  } satisfies WorkspaceOnboardingData["workspaceSecrets"][number];
}

type OnboardingDataOverrides = Omit<
  Partial<WorkspaceOnboardingData>,
  "onboarding" | "setupHealth" | "workspace"
> & {
  onboarding?: Partial<WorkspaceOnboardingData["onboarding"]>;
  setupHealth?: Partial<WorkspaceOnboardingData["setupHealth"]>;
  workspace?: Partial<WorkspaceOnboardingData["workspace"]>;
};

const vercelConnectionRevision = "revision-vercel-1";

export function onboardingData(overrides: OnboardingDataOverrides = {}): WorkspaceOnboardingData {
  const pipeline = overrides.pipeline === undefined ? configuredPipeline : overrides.pipeline;
  const {
    onboarding: onboardingOverride,
    sandboxSettings: sandboxSettingsOverride,
    setupHealth: setupHealthOverride,
    workspace: workspaceOverride,
    ...topLevelOverrides
  } = overrides;
  const sandboxSettings: SandboxSettingsResponse = sandboxSettingsOverride ?? {
    activeProvider: "vercel",
    connections: {
      daytona: null,
      e2b: null,
      vercel: {
        connectionRevision: vercelConnectionRevision,
        lastValidationError: null,
        projectId: "prj_123",
        projectName: "wallie-sandboxes",
        status: "connected",
        teamId: "team_123",
        tokenPreview: "vca_...123",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: workspaceOverride?.id ?? "workspace-1",
      },
    },
    enabledProviders: ["vercel", "e2b", "daytona"],
    revision: 1,
    updatedAt: null,
  };

  return {
    agentConfig: {
      agent_model: "gpt-5.6-sol",
      agent_provider: "codex",
    },
    canManage: true,
    currentMember: { id: "member-1", role: "owner" },
    github: {
      installation: null,
      missingAppKeys: [],
      missingWebhookKeys: [],
      primaryProfile: null,
      repositories: [],
    },
    linearRouting: DEFAULT_LINEAR_ROUTING_CONFIG,
    linearSecret: null,
    onboarding: {
      completedAt: null,
      completedSteps: ["github", "repository"],
      currentStep: "pipeline",
      id: "onboarding-1",
      selectedGithubRepositoryId: null,
      skippedSteps: [],
      status: "in_progress",
      updatedAt: "2026-05-16T18:00:00.000Z",
      workspaceId: "workspace-1",
      ...onboardingOverride,
    },
    pipeline,
    setupHealth: {
      agentConfig: {
        configured: true,
        configuredKeys: ["agent_model", "agent_provider"],
        status: "present",
        values: {
          agent_model: "gpt-5.6-sol",
          agent_provider: "codex",
        },
      },
      codexConnection: {
        accountEmail: null,
        checkedAt: "2026-05-16T18:00:01.000Z",
        connected: false,
        credentialType: null,
        expiresAt: null,
        reconnectRequired: false,
        status: "missing",
        updatedAt: null,
      },
      claudeCodeConnection: {
        checkedAt: "2026-05-16T18:00:01.000Z",
        connected: false,
        status: "missing",
        updatedAt: null,
      },
      openCodeConnection: {
        checkedAt: "2026-05-16T18:00:01.000Z",
        connected: false,
        providers: [],
        status: "missing",
        updatedAt: null,
      },
      defaultPipeline: pipeline
        ? {
            configured: true,
            pipelineId: pipeline.id,
            stageCount: pipeline.stages.length,
            status: "ready",
          }
        : {
            configured: false,
            pipelineId: null,
            stageCount: 0,
            status: "missing",
          },
      githubInstallation: {
        connected: true,
        installationId: 123,
        status: "present",
        suspended: false,
        targetName: "wallie",
        updatedAt: "2026-05-16T18:00:00.000Z",
      },
      latestSandboxCapabilityCheck: null,
      sandboxConnection: deriveActiveSandboxConnectionHealth(sandboxSettings),
      selectedRepository: {
        configured: false,
        fullName: null,
        repositoryId: null,
        status: "missing",
      },
      linearConnector: null,
      linearKey: { configured: false, status: "missing", updatedAt: null },
      workspaceSecrets: { configuredKeys: [] },
      primaryRepositoryProfile: {
        configured: false,
        fullName: null,
        repositoryId: null,
        status: "missing",
      },
      repositorySetup: {
        configured: false,
        repositoryId: null,
        status: "placeholder",
      },
      ...setupHealthOverride,
    },
    sandboxSettings,
    workspace: { id: "workspace-1", name: "Northwind", slug: "northwind", ...workspaceOverride },
    workspaceMembers: [],
    workspaceSecrets: [],
    ...topLevelOverrides,
  };
}

/** `data` with the repository health its GitHub repositories and selection imply. */
export function withRepositoryHealth(data: WorkspaceOnboardingData): WorkspaceOnboardingData {
  const health = buildRepositorySetupHealth(
    data.github,
    data.onboarding.selectedGithubRepositoryId,
  );
  return { ...data, setupHealth: { ...data.setupHealth, ...health } };
}

export function verificationData(): WorkspaceOnboardingData {
  const data = onboardingData({
    onboarding: {
      completedSteps: ["github", "repository", "pipeline", "sandbox", "runtime"],
      currentStep: "verify",
      selectedGithubRepositoryId: "repo-a",
      skippedSteps: ["linear"],
    },
  });
  const repositoryProfile = profile("repo-a");
  const repo = repository("repo-a", { profile: repositoryProfile });
  repo.onboarding.status = "ready";
  data.github.primaryProfile = repositoryProfile;
  data.github.repositories = [repo];
  data.setupHealth.codexConnection = {
    ...data.setupHealth.codexConnection,
    connected: true,
    credentialType: "codex_access_token",
    status: "connected",
  };
  data.setupHealth.primaryRepositoryProfile = {
    configured: true,
    fullName: repo.fullName,
    repositoryId: repo.id,
    status: "ready",
  };
  data.setupHealth.selectedRepository = { ...data.setupHealth.primaryRepositoryProfile };
  data.setupHealth.repositorySetup = {
    configured: true,
    repositoryId: repo.id,
    status: "ready",
  };
  return data;
}

export function verificationCheck(
  status: SandboxCapabilityCheckState["status"] = "success",
): SandboxCapabilityCheckState {
  return {
    agentModel: "gpt-5.6-sol",
    agentProvider: "codex",
    capabilities: {
      git: { ok: true, detail: "Repository is accessible." },
      agentCli: {
        ok: status !== "error",
        detail:
          status === "error"
            ? "Agent sign-in expired. Reconnect your agent and try again."
            : "Agent is available.",
      },
      chromium: { ok: true, detail: "Browser is available." },
    },
    checkedAt: "2026-09-06T19:00:00.000Z",
    errorText:
      status === "error" ? "Agent sign-in expired. Reconnect your agent and try again." : null,
    githubRepositoryId: "repo-a",
    id: "check-1",
    sandboxConnectionRevision: vercelConnectionRevision,
    sandboxProvider: "vercel",
    sandboxVercelProjectId: "prj_123",
    sandboxVercelTeamId: "team_123",
    status,
  };
}

/** The Sandbox step of a fresh workspace: nothing connected, or only E2B, with either as the default. */
export function sandboxStepData(
  connected: "e2b" | null = null,
  activeProvider: "e2b" | "vercel" = "vercel",
): WorkspaceOnboardingData {
  const data = verificationData();
  data.onboarding = {
    ...data.onboarding,
    completedSteps: ["github", "repository", "pipeline"],
    currentStep: "sandbox",
  };
  data.sandboxSettings = {
    ...data.sandboxSettings,
    activeProvider,
    connections: {
      daytona: null,
      e2b:
        connected === "e2b"
          ? {
              apiKeyPreview: "e2b_…9f3a",
              connectionRevision: "revision-e2b-1",
              lastValidationError: null,
              status: "connected",
              template: null,
              updatedAt: "2026-05-16T18:00:00.000Z",
              workspaceId: data.workspace.id,
            }
          : null,
      vercel: null,
    },
  };
  data.setupHealth.sandboxConnection = deriveActiveSandboxConnectionHealth(data.sandboxSettings);
  return data;
}

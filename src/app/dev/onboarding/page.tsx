import { notFound } from "next/navigation";

import { isProductionDeploy } from "@/env/deploy";
import { GitHubLinkExistingForm } from "@/features/github/github-link-existing-form";
import {
  configuredPipeline,
  githubInstallationChoices,
  linkableGitHubInstallations,
  onboardingData,
  profile,
  repository,
  sandboxStepData,
  verificationCheck,
  verificationData,
  workspaceSecret,
} from "@/features/onboarding/fixtures";
import { buildRepositorySetupHealth } from "@/features/onboarding/repository-health";
import { OnboardingLoading } from "@/features/onboarding/onboarding-loading";
import { OnboardingPageClient } from "@/features/onboarding/onboarding-page-client";
import { StepLoading } from "@/features/onboarding/steps/step-loading";
import { NEW_WORKSPACE_AGENT_PROVIDER } from "@/lib/agent-config/contracts";
import { WORKSPACE_ONBOARDING_STEPS } from "@/lib/onboarding/contracts";

import { FixtureModelCatalog } from "../model-catalog/fixture-catalog";
import { SandboxVercelFixture, type SandboxVercelScenario } from "./sandbox-vercel-fixture";

export default async function OnboardingPreview({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string; state?: string }>;
}) {
  const { reason, state } = await searchParams;
  if (
    isProductionDeploy() ||
    !state ||
    ![
      "ready",
      "stale",
      "github",
      "github-link-existing",
      "github-link-choose",
      "github-link-failed",
      "member",
      "github-unconfigured",
      "repository",
      "repository-no-github",
      "repository-empty",
      "repository-choose",
      "repository-pr-open",
      "repository-commands",
      "repository-waiting",
      "repository-conflict",
      "pipeline",
      "pipeline-reviewed",
      "pipeline-revisit",
      "pipeline-editor",
      "linear",
      "linear-new",
      "linear-saved",
      "runtime",
      "runtime-opencode",
      "finish",
      "github-failed",
      "github-unsynced",
      "sandbox-new",
      "sandbox-e2b-not-default",
      "sandbox-vercel",
      "sandbox-vercel-teams",
      "sandbox-vercel-manual",
      "sandbox-vercel-error",
      "sandbox-vercel-unreachable",
      "runtime-codex-e2b-not-default",
      "runtime-codex-no-sandbox",
      "mid-flow",
      "blocked",
      "checking",
      "failed",
      "loading",
      "step-loading",
    ].includes(state)
  )
    notFound();

  if (state === "github-failed" || state === "github-link-failed" || state === "github-unsynced") {
    // The GitHub step after the install callback returns: `?reason=` picks the failure copy.
    const data = onboardingData({
      onboarding: { completedSteps: [], currentStep: "github" },
    });
    if (state === "github-unsynced") {
      data.github.installation = {
        appId: 123,
        id: "installation-preview",
        installationId: 123,
        installationUrl: "https://github.com/settings/installations",
        permissions: {},
        suspended: false,
        targetName: "northwind",
        targetType: "Organization",
        updatedAt: "2026-09-06T19:15:00.000Z",
      };
    }
    return (
      <OnboardingPageClient
        githubReason={state === "github-unsynced" ? "repositories_unsynced" : reason}
        githubStatus={
          state === "github-unsynced"
            ? "connected"
            : state === "github-link-failed"
              ? "link_failed"
              : "failed"
        }
        initialData={data}
        initialNow="2026-09-06T19:20:00.000Z"
      />
    );
  }

  if (state === "sandbox-new" || state === "sandbox-e2b-not-default") {
    const sandboxData = sandboxStepData(state === "sandbox-new" ? null : "e2b");
    return <OnboardingPageClient initialData={sandboxData} initialNow="2026-09-06T19:20:00.000Z" />;
  }
  if (state.startsWith("sandbox-vercel")) {
    // The Vercel form on a fresh Sandbox step; the fixture answers the team and project lookup.
    const scenario: SandboxVercelScenario =
      state === "sandbox-vercel-teams"
        ? "teams"
        : state === "sandbox-vercel-manual"
          ? "manual"
          : state === "sandbox-vercel-error"
            ? "error"
            : state === "sandbox-vercel-unreachable"
              ? "unreachable"
              : "empty";
    return (
      <SandboxVercelFixture scenario={scenario}>
        <OnboardingPageClient
          initialData={sandboxStepData()}
          initialNow="2026-09-06T19:20:00.000Z"
        />
      </SandboxVercelFixture>
    );
  }
  if (state === "runtime-codex-e2b-not-default" || state === "runtime-codex-no-sandbox") {
    // ChatGPT sign-in runs on any connected sandbox, not only the workspace default.
    const runtimeData = sandboxStepData(state === "runtime-codex-no-sandbox" ? null : "e2b");
    runtimeData.onboarding.currentStep = "runtime";
    runtimeData.setupHealth.codexConnection = {
      ...runtimeData.setupHealth.codexConnection,
      // Fresh, so the panel shows the sign-in controls instead of revalidating.
      checkedAt: new Date().toISOString(),
      connected: false,
      credentialType: null,
      status: "missing",
    };
    return <OnboardingPageClient initialData={runtimeData} initialNow="2026-09-06T19:20:00.000Z" />;
  }
  if (state === "runtime-opencode") {
    // A new workspace reaching the Agent step: OpenCode is seeded with no model, a sandbox is
    // connected, and no OpenRouter key is saved yet, so Continue waits on agent access.
    const runtimeData = verificationData();
    runtimeData.onboarding.completedSteps = ["github", "repository", "pipeline", "sandbox"];
    runtimeData.onboarding.currentStep = "runtime";
    runtimeData.agentConfig = { agent_provider: NEW_WORKSPACE_AGENT_PROVIDER };
    runtimeData.setupHealth.agentConfig = {
      configured: false,
      configuredKeys: [],
      status: "missing",
      values: runtimeData.agentConfig,
    };
    return (
      <FixtureModelCatalog>
        <OnboardingPageClient initialData={runtimeData} initialNow="2026-09-06T19:20:00.000Z" />
      </FixtureModelCatalog>
    );
  }
  if (state === "loading") return <OnboardingLoading />;
  if (state === "step-loading") {
    return (
      <main className="mx-auto max-w-[944px] space-y-4 p-6" id="main-content">
        {WORKSPACE_ONBOARDING_STEPS.map((step) => (
          <div className="ui-sheet px-4 py-4 sm:px-8 sm:py-6" key={step}>
            <h2 className="type-label mb-4 text-muted">{step}</h2>
            <StepLoading step={step} />
          </div>
        ))}
      </main>
    );
  }

  if (state === "github") {
    // A fresh workspace on the GitHub step: the install row before the App is installed.
    // The closed "Link it" disclosure offers Find on GitHub to every manager.
    const data = onboardingData({ onboarding: { completedSteps: [], currentStep: "github" } });
    data.setupHealth.githubInstallation = missingGitHubInstallation;
    return (
      <OnboardingPageClient
        githubLinkExisting={
          <GitHubLinkExistingForm
            installations={[]}
            source="onboarding"
            workspaceId={data.workspace.id}
          />
        }
        initialData={data}
        initialNow="2026-09-06T19:20:00.000Z"
      />
    );
  }

  if (state === "github-link-existing" || state === "github-link-choose") {
    // The GitHub step for someone who already uses installations in other workspaces:
    // the "Link it" picker is open under Install. `github-link-choose` is the return
    // from Find on GitHub, with the installations GitHub listed added to the picker.
    const data = onboardingData({ onboarding: { completedSteps: [], currentStep: "github" } });
    data.setupHealth.githubInstallation = missingGitHubInstallation;
    const choosing = state === "github-link-choose";
    return (
      <OnboardingPageClient
        githubLinkExisting={
          <GitHubLinkExistingForm
            choices={choosing ? githubInstallationChoices : []}
            installations={linkableGitHubInstallations}
            open
            source="onboarding"
            workspaceId={data.workspace.id}
          />
        }
        githubStatus={choosing ? "choose" : undefined}
        initialData={data}
        initialNow="2026-09-06T19:20:00.000Z"
      />
    );
  }

  if (state === "repository-no-github" || state === "repository-empty") {
    // The Repository step with nothing to prepare: no GitHub App installed yet, or an
    // installation that has not been given access to any repository.
    const data = onboardingData({ onboarding: { completedSteps: [], currentStep: "repository" } });
    if (state === "repository-no-github") {
      data.setupHealth.githubInstallation = missingGitHubInstallation;
    } else {
      data.github.installation = {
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
    }
    return <OnboardingPageClient initialData={data} initialNow="2026-09-06T19:20:00.000Z" />;
  }

  if (state.startsWith("repository-")) {
    return (
      <OnboardingPageClient
        initialData={repositoryChecklistData(state as RepositoryChecklistState)}
        initialNow="2026-09-06T19:20:00.000Z"
      />
    );
  }

  if (state === "github-unconfigured") {
    const data = onboardingData({ onboarding: { completedSteps: [], currentStep: "github" } });
    data.github.missingAppKeys = ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"];
    data.github.missingWebhookKeys = ["GITHUB_WEBHOOK_SECRET"];
    return <OnboardingPageClient initialData={data} initialNow="2026-09-06T19:20:00.000Z" />;
  }

  if (state === "pipeline-reviewed" || state === "pipeline-revisit") {
    const reviewed = reviewedPipelineData();
    if (state === "pipeline-revisit") {
      // Setup finished earlier; the person came back to the Pipeline step.
      reviewed.onboarding.status = "completed";
      reviewed.onboarding.completedAt = "2026-09-06T19:15:00.000Z";
    }
    return (
      <OnboardingPageClient
        defaultPipelineHref="/w/northwind/definition?factory=factory-1"
        initialData={reviewed}
        initialNow="2026-09-06T19:20:00.000Z"
      />
    );
  }

  if (state === "pipeline-editor") {
    return (
      <OnboardingPageClient
        initialData={customizedPipelineData()}
        initialNow="2026-09-06T19:20:00.000Z"
      />
    );
  }

  if (state === "pipeline") {
    const [stage] = configuredPipeline.stages;
    const pipeline = {
      ...configuredPipeline,
      stages: [
        {
          ...stage!,
          anyoneCanApprove: true,
          id: "stage-plan",
          name: "Plan",
          position: 1,
          slug: "plan",
        },
        {
          ...stage!,
          anyoneCanApprove: true,
          id: "stage-build",
          name: "Build",
          position: 2,
          slug: "build",
        },
      ],
    };
    return (
      <OnboardingPageClient
        initialData={onboardingData({ pipeline })}
        initialNow="2026-09-06T19:20:00.000Z"
      />
    );
  }

  if (state === "blocked" || state === "checking" || state === "failed") {
    // The Verify step before setup is verified: checks that need action and checks waiting on
    // them, a capability check in flight, and one that failed.
    const verifyData = state === "blocked" ? sandboxStepData(null) : verificationData();
    verifyData.onboarding.currentStep = "verify";
    if (state === "blocked") {
      verifyData.onboarding.completedSteps = [
        "github",
        "repository",
        "pipeline",
        "sandbox",
        "runtime",
      ];
      verifyData.setupHealth.githubInstallation = missingGitHubInstallation;
      verifyData.setupHealth.repositorySetup = {
        ...verifyData.setupHealth.repositorySetup,
        status: "pr_open",
      };
    } else {
      verifyData.setupHealth.latestSandboxCapabilityCheck = verificationCheck(
        state === "checking" ? "running" : "error",
      );
    }
    return <OnboardingPageClient initialData={verifyData} initialNow="2026-09-06T19:20:00.000Z" />;
  }

  const data = verificationData();
  if (state === "mid-flow") {
    // Completed, skipped, current and unfinished steps in one step list.
    data.onboarding.completedSteps = ["github", "repository", "pipeline"];
    data.onboarding.currentStep = "sandbox";
    return <OnboardingPageClient initialData={data} initialNow="2026-09-06T19:20:00.000Z" />;
  }
  if (state === "linear-new") {
    // Linear before a key is saved: the footer explains why Continue waits and offers Skip.
    data.onboarding.currentStep = "linear";
    data.onboarding.skippedSteps = [];
    return <OnboardingPageClient initialData={data} initialNow="2026-09-06T19:20:00.000Z" />;
  }
  if (state === "linear-saved") {
    // A key is already saved: Continue is ready and the step points to routing settings.
    data.onboarding.currentStep = "linear";
    data.onboarding.skippedSteps = [];
    data.linearSecret = workspaceSecret("LINEAR_API_KEY", { valuePreview: "lin_api_…4f2c" });
    data.setupHealth.linearKey = {
      configured: true,
      status: "present",
      updatedAt: data.linearSecret.updatedAt,
    };
    return <OnboardingPageClient initialData={data} initialNow="2026-09-06T19:20:00.000Z" />;
  }
  if (state === "repository" || state === "linear" || state === "runtime" || state === "finish") {
    if (state === "finish") {
      data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
    } else {
      data.onboarding.currentStep = state;
    }
    if (state === "runtime") {
      // A new workspace: the insert trigger seeded only the provider, so
      // nothing is saved yet and the model follows the catalog's recommendation.
      data.agentConfig = { agent_provider: NEW_WORKSPACE_AGENT_PROVIDER };
      data.setupHealth.agentConfig = {
        configured: false,
        configuredKeys: [],
        status: "missing",
        values: data.agentConfig,
      };
    }
    if (state === "repository") {
      const editable = repository("maple-docs", { profile: profile("maple-docs") });
      editable.onboarding.status = "ready";
      data.github.repositories.push(editable, repository("fern-web"));
    }
    return <OnboardingPageClient initialData={data} initialNow="2026-09-06T19:20:00.000Z" />;
  }
  data.onboarding.status = "completed";
  data.onboarding.completedAt = "2026-09-06T19:15:00.000Z";
  data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
  if (state !== "ready") {
    data.setupHealth.latestSandboxCapabilityCheck.agentModel = "gpt-previous-model";
  }
  if (state === "member") {
    data.canManage = false;
    data.currentMember.role = "member";
    data.setupHealth.codexConnection.connected = false;
    data.setupHealth.codexConnection.status = "missing";
  }

  return <OnboardingPageClient initialData={data} initialNow="2026-09-06T19:20:00.000Z" />;
}

const missingGitHubInstallation = {
  connected: false,
  installationId: null,
  status: "missing",
  suspended: null,
  targetName: null,
  updatedAt: null,
} as const;

type RepositoryChecklistState =
  | "repository-choose"
  | "repository-commands"
  | "repository-conflict"
  | "repository-pr-open"
  | "repository-waiting";

/**
 * The Repository step's checklist: nothing chosen yet (`choose`), a setup pull request opened
 * before a repository was chosen (`pr-open`), analyzed commands waiting to be saved
 * (`commands`), everything saved while the pull request waits for a merge (`waiting`), and
 * skill files that differ from Wallie's (`conflict`).
 */
function repositoryChecklistData(state: RepositoryChecklistState) {
  const data = onboardingData({
    onboarding: {
      completedSteps: ["github", "pipeline"],
      currentStep: "repository",
      skippedSteps: ["linear"],
    },
  });
  data.github.installation = {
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
  const main = repository("ledger", {
    description: "Local-first investor dashboard for public-market research",
    isPrivate: true,
  });
  const setupPullRequest = {
    setupBranchName: "wallie/setup-skills",
    setupPrNumber: 42,
    setupPrUrl: "https://github.com/acme/ledger/pull/42",
    updatedAt: "2026-09-06T19:10:00.000Z",
  };
  if (state === "repository-choose") {
    data.github.repositories = [
      main,
      repository("maple-docs", { defaultProgrammingLanguage: "MDX" }),
      repository("fern-web", { description: "Marketing site" }),
    ];
  } else if (state === "repository-conflict") {
    main.onboarding = {
      ...main.onboarding,
      ...setupPullRequest,
      conflictReport: [
        {
          message: "Differs from Wallie’s version.",
          path: ".agents/skills/wallie-plan/SKILL.md",
          reason: "existing_skill_differs",
        },
        {
          message: "Differs from Wallie’s version.",
          path: "AGENTS.md",
          reason: "existing_skill_differs",
        },
      ],
      status: "conflict",
    };
    data.github.repositories = [main, repository("maple-docs")];
    data.onboarding.selectedGithubRepositoryId = main.id;
  } else {
    main.onboarding = { ...main.onboarding, ...setupPullRequest, status: "pr_open" };
    data.github.repositories = [main];
    if (state !== "repository-pr-open") {
      data.onboarding.selectedGithubRepositoryId = main.id;
      main.profile = profile(main.id, {
        frameworkHints: ["next", "vitest"],
        id: state === "repository-waiting" ? `profile-${main.id}` : null,
        inferenceConfidence: "high",
        inferenceSources: [
          { path: "package.json", reason: "Read package scripts" },
          { path: "pnpm-lock.yaml", reason: "Detected pnpm" },
        ],
        isPrimary: state === "repository-waiting",
      });
      if (state === "repository-waiting") data.github.primaryProfile = main.profile;
    }
  }
  data.setupHealth = {
    ...data.setupHealth,
    ...buildRepositorySetupHealth(data.github, data.onboarding.selectedGithubRepositoryId),
  };
  return data;
}

/** The Pipeline step after the person kept Plan → Build: the read-only stage list. */
function reviewedPipelineData() {
  const stage = configuredPipeline.stages[0];
  const longPrompt = Array.from(
    { length: 24 },
    (_, index) => `${index + 1}. Read {{session.description}} and list the files to change.`,
  ).join("\n");
  return onboardingData({
    onboarding: { completedSteps: ["github", "repository", "pipeline"], currentStep: "pipeline" },
    pipeline: {
      ...configuredPipeline,
      archivedStages: [
        {
          ...stage,
          archivedAt: "2026-09-01T12:00:00.000Z",
          id: "stage-review",
          name: "Review",
          position: 3,
          slug: "review",
        },
      ],
      operatingRulesMd: "Keep each change small and reviewable.",
      stages: [
        {
          ...stage,
          approverMemberIds: ["member-1"],
          description: "Write an implementation plan for the issue.",
          id: "stage-plan",
          name: "Plan",
          promptTemplateMd: longPrompt,
          slug: "plan",
        },
        {
          ...stage,
          anyoneCanApprove: true,
          description: "Implement the approved plan and open a pull request.",
          id: "stage-build",
          name: "Build",
          position: 2,
          promptTemplateMd: "Implement {{artifacts.plan}}.",
          slug: "build",
        },
      ],
    },
    workspaceMembers: [
      {
        avatarUrl: null,
        email: "ada@example.com",
        fullName: "Ada Lovelace",
        id: "member-1",
        role: "owner",
      },
    ],
  });
}

/** The Pipeline step for a pipeline that is not Plan → Build: the stage editor opens directly. */
function customizedPipelineData() {
  const stage = configuredPipeline.stages[0];
  const longPrompt = Array.from(
    { length: 30 },
    (_, index) => `${index + 1}. Read {{session.prompt}} and list the files to change.`,
  ).join("\n");
  return onboardingData({
    pipeline: {
      ...configuredPipeline,
      operatingRulesMd: "Keep each change small and reviewable.\nNever push to main.",
      stages: [
        {
          ...stage,
          anyoneCanApprove: true,
          description: "Write an implementation plan for the issue.",
          id: "stage-plan",
          name: "Plan",
          position: 1,
          promptTemplateMd: longPrompt,
          slug: "plan",
        },
        {
          ...stage,
          anyoneCanApprove: true,
          description: "Implement the approved plan and open a pull request.",
          id: "stage-build",
          name: "Build",
          position: 2,
          promptTemplateMd: "Implement {{artifact.previousStages.plan}}.",
          slug: "build",
        },
        {
          ...stage,
          approverMemberIds: ["member-1"],
          description: "Review the pull request before merge.",
          id: "stage-review",
          name: "Review",
          position: 3,
          promptTemplateMd: "Review the pull request for {{session.title}}.",
          slug: "review",
        },
      ],
    },
    workspaceMembers: [
      {
        avatarUrl: null,
        email: "ada@example.com",
        fullName: "Ada Lovelace",
        id: "member-1",
        role: "owner",
      },
    ],
  });
}

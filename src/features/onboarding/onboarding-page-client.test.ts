import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { WorkspaceGitHubRepository } from "@/features/github/data";
import type { WorkspaceOnboardingData } from "@/features/onboarding/data";
import { reduceOnboardingMutationData } from "@/features/onboarding/mutation-reducer";
import {
  buildRuntimeReadiness,
  buildVerifyChecklist,
  verifyBlockersFromChecklist,
} from "@/features/onboarding/runtime-readiness";
import { resolveStepFooterState } from "@/features/onboarding/footer-state";
import { deriveActiveSandboxConnectionHealth } from "@/features/onboarding/sandbox-connection-health";
import {
  githubStepActionState,
  linearStepActionState,
  pipelineStepActionState,
  repositoryStepActionState,
  runtimeStepActionState,
  sandboxStepActionState,
  verifyStepActionState,
} from "@/features/onboarding/steps/action-states";
import { getSetupVerificationChecklist } from "@/features/onboarding/verification-presentation";
import { isAgentConfigDraftDirty } from "@/features/onboarding/steps/runtime-step";
import VerifyStep, {
  updateSandboxCapabilityCheckInData,
} from "@/features/onboarding/steps/verify-step";
import { RepositoryProfileEditor } from "@/features/repository-profile/repository-profile-editor";
import { applyAgentConfigDraftChange } from "@/lib/agent-config/drafts";
import { CURRENT_WALLIE_SKILL_VERSION } from "@/lib/repo-onboarding/contracts";

const router = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

vi.mock("@/features/onboarding/steps/active-step", async () => {
  const React = await import("react");
  const [github, repository, pipeline, linear, sandbox, runtime, verify] = await Promise.all([
    import("@/features/onboarding/steps/github-step"),
    import("@/features/onboarding/steps/repository-step"),
    import("@/features/onboarding/steps/pipeline-step"),
    import("@/features/onboarding/steps/linear-step"),
    import("@/features/onboarding/steps/sandbox-step"),
    import("@/features/onboarding/steps/runtime-step"),
    import("@/features/onboarding/steps/verify-step"),
  ]);
  const steps = {
    github: github.default,
    repository: repository.default,
    pipeline: pipeline.default,
    linear: linear.default,
    sandbox: sandbox.default,
    runtime: runtime.default,
    verify: verify.default,
  };
  return {
    ActiveOnboardingStep: ({
      items: _items,
      step,
      ...props
    }: {
      items: unknown;
      step: keyof typeof steps;
    }) => {
      void _items;
      return React.createElement(
        steps[step] as React.ComponentType<Record<string, unknown>>,
        props,
      );
    },
  };
});

import {
  applySavedPipelineToData,
  applySavedRepositoryProfileToData,
  buildRepositoryProfileCompletionPatch,
  isRepositorySelectionCurrent,
  OnboardingPageClient,
  scrollOnboardingSetupToTop,
} from "@/features/onboarding/onboarding-page-client";

import {
  configuredPipeline,
  repository,
  profile,
  workspaceSecret,
  onboardingData,
  sandboxStepData,
  verificationCheck,
  verificationData,
} from "@/features/onboarding/fixtures";

function renderSetup(data: WorkspaceOnboardingData) {
  return renderToStaticMarkup(createElement(OnboardingPageClient, { initialData: data }));
}

/**
 * The state the active step reports to the footer. Server markup shows the footer before
 * any step has reported (Continue disabled), so Continue rules are checked here; the
 * jsdom tests in step-footer.test.tsx cover the reporting itself.
 */
function reportedActionState(data: WorkspaceOnboardingData) {
  switch (data.onboarding.currentStep) {
    case "github":
      return githubStepActionState(data);
    case "repository":
      return repositoryStepActionState(data);
    case "pipeline":
      return pipelineStepActionState(data);
    case "linear":
      return linearStepActionState(data);
    case "sandbox":
      return sandboxStepActionState(data);
    case "runtime":
      return runtimeStepActionState(data, {
        canComplete: buildRuntimeReadiness({
          agentConfig: data.agentConfig,
          claudeCodeConnection: data.setupHealth.claudeCodeConnection,
          codexConnection: data.setupHealth.codexConnection,
          cursorConnection: data.setupHealth.cursorConnection,
          openCodeConnection: data.setupHealth.openCodeConnection,
          primaryRepositoryId: data.setupHealth.primaryRepositoryProfile.repositoryId,
          repositorySetup: data.setupHealth.repositorySetup,
        }).canComplete,
        hasInvalidDrafts: false,
        hasUnsavedCredential: false,
        hasUnsavedDrafts: false,
      });
    case "verify":
      return verifyStepActionState(data, {
        checklist: getSetupVerificationChecklist(data),
        formId: "onboarding-verification",
        needsRefresh: false,
        onFinish: () => undefined,
        onOpenStep: () => undefined,
        onRefresh: () => undefined,
        pending: null,
      });
  }
}

function reportedFooter(data: WorkspaceOnboardingData) {
  const footer = resolveStepFooterState({
    activeStep: data.onboarding.currentStep,
    canGoBack: true,
    canManage: data.canManage,
    navigationDisabled: false,
    onboardingCompleted: data.onboarding.status === "completed",
    report: { ...reportedActionState(data), step: data.onboarding.currentStep },
    savingAction: null,
  });
  if (footer.kind !== "steps") throw new Error(`Expected step actions, got ${footer.kind}.`);
  return footer;
}

function reportedContinue(data: WorkspaceOnboardingData) {
  return reportedFooter(data).continue;
}

const enabledContinue = {
  blockedReason: null,
  disabled: false,
  form: null,
  label: "Continue",
  pending: false,
  pendingLabel: "Saving…",
};

function renderVerifyStep(data: WorkspaceOnboardingData) {
  return renderToStaticMarkup(
    createElement(VerifyStep, {
      data,
      initialNow: "2026-09-06T19:05:00.000Z",
      isSaving: false,
      onCompleteStep: async () => true,
      onDataChange: () => undefined,
      onRefresh: async () => undefined,
      onRepositoryOnboardingChange: () => undefined,
      onRepositorySetupMessage: () => undefined,
      onSelectGithubRepository: async () => true,
      onSelectStep: () => undefined,
    }),
  );
}

/** One row of the Verify step's setup-check table, found by its row header. */
function checkRow(html: string, label: string) {
  const row = html
    .match(/<tr[^>]*data-setup-check=[^>]*>.*?<\/tr>/g)
    ?.find((entry) => entry.includes(">" + label + "</th>"));
  if (!row) throw new Error("Missing setup check: " + label);
  return row;
}

function stepMapButton(html: string, label: string) {
  const escapedLabel = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = html
    .match(/<button\b[^]*?<\/button>/g)
    ?.find(
      (button) =>
        !button.includes('role="combobox"') &&
        !button.includes('aria-controls="onboarding-step-list"') &&
        new RegExp(`<span[^>]*>${escapedLabel}\\s*(?:<|$)`).test(button),
    );
  if (!match) {
    throw new Error(`${label} step map button was not rendered.`);
  }
  return match;
}

function connectedInstallation() {
  return {
    appId: 123,
    id: "installation-1",
    installationId: 456,
    installationUrl: "https://github.com/settings/installations/456",
    permissions: {},
    suspended: false,
    targetName: "acme",
    targetType: "Organization",
    updatedAt: "2026-05-16T18:00:00.000Z",
  };
}

function onboardingWithSelectedRepository(
  setupStatus: WorkspaceGitHubRepository["onboarding"]["status"],
) {
  const repo = repository("repo-a", {
    onboarding: {
      conflictReport: [],
      githubRepositoryId: "repo-a",
      installedSkillHash: null,
      installedSkillVersion: null,
      lastError: null,
      setupBranchName: setupStatus === "pr_open" ? "wallie/setup-repo-a" : null,
      setupPrNumber: setupStatus === "pr_open" ? 12 : null,
      setupPrUrl: setupStatus === "pr_open" ? "https://github.com/acme/repo-a/pull/12" : null,
      status: setupStatus,
      updatedAt: "2026-05-16T18:00:00.000Z",
    },
  });

  return onboardingData({
    github: {
      installation: connectedInstallation(),
      missingAppKeys: [],
      missingWebhookKeys: [],
      primaryProfile: null,
      repositories: [repo, repository("repo-b")],
    },
    onboarding: {
      completedAt: null,
      completedSteps: [],
      createdAt: "2026-05-16T18:00:00.000Z",
      currentStep: "github",
      dismissedAt: null,
      id: "onboarding-1",
      selectedGithubRepositoryId: "repo-a",
      skippedSteps: [],
      status: "in_progress",
      updatedAt: "2026-05-16T18:00:00.000Z",
      workspaceId: "workspace-1",
    },
    setupHealth: {
      githubInstallation: {
        connected: true,
        installationId: 456,
        status: "present",
        suspended: false,
        targetName: "acme",
        updatedAt: "2026-05-16T18:00:00.000Z",
      },
      selectedRepository: {
        configured: true,
        fullName: "acme/repo-a",
        repositoryId: "repo-a",
        status: "ready",
      },
      repositorySetup: {
        configured: setupStatus === "ready",
        repositoryId: "repo-a",
        status: setupStatus,
      },
    },
  });
}

describe("reduceOnboardingMutationData", () => {
  it("installs step progress immediately without replacing unrelated setup data", () => {
    const current = onboardingData();
    const next = reduceOnboardingMutationData(current, {
      action: "continue",
      kind: "onboarding-mutation",
      onboarding: {
        completedAt: null,
        completedSteps: ["github", "repository", "pipeline"],
        currentStep: "linear",
        dismissedAt: null,
        selectedGithubRepositoryId: null,
        skippedSteps: [],
        status: "in_progress",
      },
      setupHealth: {},
      step: "pipeline",
      updatedAt: "2026-05-16T18:01:00.000Z",
      validationErrors: [],
    });

    expect(next.onboarding).toMatchObject({
      completedSteps: ["github", "repository", "pipeline"],
      currentStep: "linear",
      updatedAt: "2026-05-16T18:01:00.000Z",
    });
    expect(next.pipeline).toBe(current.pipeline);
    expect(next.workspaceSecrets).toBe(current.workspaceSecrets);
    expect(next.setupHealth).toBe(current.setupHealth);
  });

  it("restores authoritative repository health for conflicts on any action", () => {
    const current = onboardingData();
    const next = reduceOnboardingMutationData(current, {
      action: "navigate",
      authoritative: {
        onboarding: {
          completedAt: null,
          completedSteps: ["github"],
          currentStep: "repository",
          dismissedAt: null,
          selectedGithubRepositoryId: "repo-a",
          skippedSteps: [],
          status: "in_progress",
        },
        setupHealth: {
          latestSandboxCapabilityCheck: {
            agentModel: "gpt-5.6-sol",
            agentProvider: "codex",
            capabilities: {},
            checkedAt: "2026-05-16T18:01:00.000Z",
            errorText: null,
            githubRepositoryId: "repo-a",
            id: "check-repo-a",
            sandboxProvider: "vercel",
            sandboxVercelProjectId: "project-a",
            sandboxVercelTeamId: "team-a",
            status: "success",
          },
          selectedRepository: {
            configured: true,
            fullName: "acme/repo-a",
            repositoryId: "repo-a",
            status: "ready",
          },
        },
        updatedAt: "2026-05-16T18:02:00.000Z",
      },
      error: "Latest progress was restored; retry your action.",
      kind: "onboarding-conflict",
      retryable: true,
      step: "linear",
      validationErrors: [],
    });

    expect(next.onboarding.selectedGithubRepositoryId).toBe("repo-a");
    expect(next.onboarding.updatedAt).toBe("2026-05-16T18:02:00.000Z");
    expect(next.setupHealth.selectedRepository).toEqual({
      configured: true,
      fullName: "acme/repo-a",
      repositoryId: "repo-a",
      status: "ready",
    });
    expect(next.setupHealth.latestSandboxCapabilityCheck?.id).toBe("check-repo-a");
    expect(next.setupHealth.agentConfig).toBe(current.setupHealth.agentConfig);
  });
});

describe("OnboardingPageClient", () => {
  it("uses red for a failed check and amber for one that hasn't run", () => {
    const data = verificationData();
    const initial = checkRow(renderVerifyStep(data), "Sandbox check");
    expect(initial).toContain('data-status="needs-action"');
    expect(initial).toContain('data-tone="warning"');
    expect(initial).toContain("Needs action");

    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("error");
    const failed = checkRow(renderVerifyStep(data), "Sandbox check");
    expect(failed).toContain('data-tone="danger"');
    expect(failed).toContain("Failed");
  });

  it("retains the exact sandbox check timestamp under Last check details", () => {
    const data = verificationData();
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
    const html = renderVerifyStep(data);
    const disclosure = html
      .match(/<details[^>]*>[\s\S]*?<\/details>/g)
      ?.find((details) => details.includes(">Last check details</span></summary>"));
    expect(disclosure).toBeDefined();
    expect(disclosure?.match(/^<details[^>]*>/)?.[0]).not.toMatch(/\sopen(?=[ =>])/);
    expect(disclosure).toContain("The latest sandbox capability check for the current setup.");
    expect(disclosure).toContain('dateTime="2026-09-06T19:00:00.000Z"');
    expect(disclosure).toContain('data-time-display="absolute"');
  });

  it("renders one vertical step list: a rail on lg, a collapsed one-line summary below", () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingPageClient, { initialData: onboardingData() }),
    );
    const lists = [...html.matchAll(/<nav aria-label="Setup steps"[\s\S]*?<\/nav>/gu)];
    expect(lists).toHaveLength(1);
    const list = lists[0]?.[0] ?? "";
    expect(html).not.toContain("<aside");
    expect(list).not.toContain("<summary");
    expect(list).not.toContain("All setup steps");
    expect(list).toMatch(/^<nav[^>]*lg:sticky/);
    expect(html).toMatch(/<main[^>]*lg:grid-cols-\[184px_minmax\(0,1fr\)\]/);
    expect(html).toContain("env(safe-area-inset-bottom)");
    expect(html.match(/id="onboarding-step-position"/gu)).toHaveLength(1);
    // Below lg the summary toggles the list; on lg the list is always shown.
    expect(list).toMatch(
      /<button aria-controls="onboarding-step-list" aria-expanded="false"[^>]*lg:hidden[^>]*>.*?>Step 3 of 7<.*?>Pipeline<.*?<\/button>/,
    );
    expect(list).toMatch(/<ol class="[^"]*\bmax-lg:hidden\b[^"]*" id="onboarding-step-list">/);
    expect(list).toMatch(
      /<ol.*?GitHub.*?Repository.*?Pipeline.*?Linear.*?Sandbox.*?Agent.*?Verify/,
    );
    expect(list.match(/data-segment-status="/gu)).toHaveLength(7);
    expect(list).not.toMatch(/Running|Queued|completed</);
    expect(stepMapButton(html, "Pipeline")).toContain('aria-current="step"');
    expect(stepMapButton(html, "Pipeline")).not.toContain("Completed");
    expect(stepMapButton(html, "Pipeline")).not.toContain("Current step");
    expect(stepMapButton(html, "Pipeline")).not.toContain("Not finished");
    expect(stepMapButton(html, "GitHub")).toContain('data-step-status="completed"');
    expect(stepMapButton(html, "GitHub")).toContain(
      '<span class="sr-only text-muted">Completed</span>',
    );
  });

  it("never shows Current step and Completed together on a revisited step (B6)", () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          onboarding: {
            completedSteps: ["github", "repository", "pipeline"],
            currentStep: "pipeline",
            skippedSteps: [],
          },
        }),
      }),
    );
    const pipeline = stepMapButton(html, "Pipeline");
    expect(pipeline).toContain('aria-current="step"');
    expect(pipeline).not.toContain("Current step");
    // One status signal: the check glyph, with the word only for screen readers.
    expect(pipeline).toContain('data-step-status="completed"');
    expect(pipeline.match(/Completed/gu)).toHaveLength(1);
    expect(pipeline).toContain('<span class="sr-only text-muted">Completed</span>');
  });

  it("keeps the setup header to the workspace title and a quiet Exit setup", () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingPageClient, { initialData: onboardingData() }),
    );
    const header = html.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";
    const footer = html.match(/<footer[^>]*>[\s\S]*?<\/footer>/)?.[0] ?? "";

    expect(header).toContain(">Set up Northwind</h1>");
    expect(header).toMatch(/<button[^>]*type="button"[^>]*>.*?Exit setup.*?<\/button>/);
    expect(header).not.toContain("ui-button-primary");
    expect(html).not.toContain("New session");
    expect(html).not.toContain("Complete workspace setup");
    expect(html).not.toContain("Saved progress is kept");
    expect(html).not.toContain("onboarding-exit-hint");
    expect(html.match(/Exit setup/g)).toHaveLength(1);
    expect(footer).toContain("Back");
    expect(footer).not.toContain("Exit setup");
  });

  it("offers Back to sessions in the header after setup was completed once", () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          onboarding: { completedAt: "2026-05-16T18:00:00.000Z", currentStep: "github" },
        }),
      }),
    );
    const header = html.match(/<header[^>]*>[\s\S]*?<\/header>/)?.[0] ?? "";

    expect(header).toContain("Back to sessions");
    expect(html).not.toContain("Exit setup");
    // GitHub is the first step, so the footer has no Back.
    const footer = html.match(/<footer[^>]*>[\s\S]*?<\/footer>/)?.[0] ?? "";
    expect(footer).not.toContain("Back");
  });

  it("merges a saved repository profile into the latest GitHub state", () => {
    const previousPrimary = profile("repo-b");
    const currentData = onboardingData({
      github: {
        installation: null,
        missingAppKeys: [],
        missingWebhookKeys: [],
        primaryProfile: previousPrimary,
        repositories: [
          repository("repo-a", { name: "fresh-repo-a" }),
          repository("repo-b", { profile: previousPrimary }),
        ],
      },
    });
    const savedProfile = profile("repo-a");

    const latestSandboxCapabilityCheck = {
      agentModel: "gpt-5.6-sol",
      agentProvider: "codex",
      capabilities: {},
      checkedAt: "2026-05-16T18:30:00.000Z",
      errorText: null,
      githubRepositoryId: "repo-a",
      id: "check-repo-a",
      sandboxProvider: "vercel" as const,
      sandboxVercelProjectId: "project-a",
      sandboxVercelTeamId: "team-a",
      status: "success" as const,
    };
    const nextData = applySavedRepositoryProfileToData(
      currentData,
      savedProfile,
      latestSandboxCapabilityCheck,
    );

    expect(nextData.github.primaryProfile).toBe(savedProfile);
    expect(nextData.github.repositories[0]).toMatchObject({
      name: "fresh-repo-a",
      profile: savedProfile,
    });
    expect(nextData.github.repositories[1]?.profile).toMatchObject({ isPrimary: false });
    expect(nextData.setupHealth.primaryRepositoryProfile).toMatchObject({
      configured: true,
      repositoryId: "repo-a",
    });
    expect(nextData.setupHealth.latestSandboxCapabilityCheck).toBe(latestSandboxCapabilityCheck);
  });

  it("installs saved pipeline stages before advancing to Linear", () => {
    const currentData = onboardingData();
    const savedPipeline = {
      ...configuredPipeline,
      stages: [
        ...configuredPipeline.stages,
        {
          anyoneCanApprove: false,
          approverMemberIds: [],
          description: "Build",
          id: "stage-build",
          name: "Build",
          pipelineId: configuredPipeline.id,
          position: 2,
          promptTemplateMd: "Build prompt",
          slug: "build",
        },
      ],
    };

    const nextData = applySavedPipelineToData(currentData, savedPipeline);

    expect(nextData.pipeline).toBe(savedPipeline);
    expect(nextData.pipeline?.stages.map((stage) => stage.slug)).toEqual(["product", "build"]);
    expect(nextData.setupHealth.defaultPipeline).toEqual({
      configured: true,
      pipelineId: "pipeline-1",
      stageCount: 2,
      status: "ready",
    });
  });

  it("only applies repository async results for the latest selected repository", () => {
    expect(isRepositorySelectionCurrent("repo-b", "repo-a")).toBe(false);
    expect(isRepositorySelectionCurrent("repo-a", "repo-a")).toBe(true);
  });

  it("builds repository completion patches from the current step only", () => {
    const baseOnboarding = onboardingData().onboarding;
    const repositoryStep = onboardingData({
      onboarding: { ...baseOnboarding, currentStep: "repository" },
    }).onboarding;
    const linearStep = onboardingData({
      onboarding: { ...baseOnboarding, currentStep: "linear" },
    }).onboarding;

    expect(buildRepositoryProfileCompletionPatch(repositoryStep)).toEqual({
      completedSteps: ["github", "repository"],
      skippedSteps: [],
      status: "in_progress",
    });
    expect(buildRepositoryProfileCompletionPatch(linearStep)).toBeNull();
  });

  it("allows the GitHub step to continue once connected repositories are synced", () => {
    const data = onboardingWithSelectedRepository("not_set_up");
    const html = renderSetup(data);

    expect(html).not.toContain('href="https://github.com/acme/repo-a"');
    expect(html).not.toContain("Prepare Wallie skills");
    expect(html).not.toContain("Mark ready");
    expect(reportedContinue(data)).toEqual(enabledContinue);
  });

  it("blocks the GitHub step when only archived repositories are synced", () => {
    const data = onboardingData({
      github: {
        installation: connectedInstallation(),
        missingAppKeys: [],
        missingWebhookKeys: [],
        primaryProfile: null,
        repositories: [repository("archived-repo", { isArchived: true })],
      },
      onboarding: {
        completedAt: null,
        completedSteps: [],
        createdAt: "2026-05-16T18:00:00.000Z",
        currentStep: "github",
        dismissedAt: null,
        id: "onboarding-1",
        selectedGithubRepositoryId: null,
        skippedSteps: [],
        status: "in_progress",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: "workspace-1",
      },
      setupHealth: {
        githubInstallation: {
          connected: true,
          installationId: 456,
          status: "present",
          suspended: false,
          targetName: "acme",
          updatedAt: "2026-05-16T18:00:00.000Z",
        },
      },
    });
    const html = renderSetup(data);

    expect(html).toContain("No active repositories are available");
    expect(reportedContinue(data)).toMatchObject({
      blockedReason: "Give the GitHub App access to a repository to continue.",
      disabled: true,
    });
  });

  it("blocks the repository step until setup is open or ready", () => {
    const primary = profile("repo-a");
    const blockedData = onboardingData({
      github: {
        installation: connectedInstallation(),
        missingAppKeys: [],
        missingWebhookKeys: [],
        primaryProfile: primary,
        repositories: [repository("repo-a", { profile: primary })],
      },
      onboarding: {
        completedAt: null,
        completedSteps: ["github"],
        createdAt: "2026-05-16T18:00:00.000Z",
        currentStep: "repository",
        dismissedAt: null,
        id: "onboarding-1",
        selectedGithubRepositoryId: "repo-a",
        skippedSteps: [],
        status: "in_progress",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: "workspace-1",
      },
      setupHealth: {
        primaryRepositoryProfile: {
          configured: true,
          fullName: "acme/repo-a",
          repositoryId: "repo-a",
          status: "ready",
        },
        repositorySetup: {
          configured: false,
          repositoryId: "repo-a",
          status: "not_set_up",
        },
        selectedRepository: {
          configured: true,
          fullName: "acme/repo-a",
          repositoryId: "repo-a",
          status: "ready",
        },
      },
    });
    const blocked = renderSetup(blockedData);
    const readyData = onboardingData({
      github: {
        installation: connectedInstallation(),
        missingAppKeys: [],
        missingWebhookKeys: [],
        primaryProfile: primary,
        repositories: [
          repository("repo-a", {
            onboarding: {
              conflictReport: [],
              githubRepositoryId: "repo-a",
              installedSkillHash: null,
              installedSkillVersion: null,
              lastError: null,
              setupBranchName: "wallie/setup-repo-a",
              setupPrNumber: 12,
              setupPrUrl: "https://github.com/acme/repo-a/pull/12",
              status: "pr_open",
              updatedAt: "2026-05-16T18:00:00.000Z",
            },
            profile: primary,
          }),
        ],
      },
      onboarding: {
        completedAt: null,
        completedSteps: ["github"],
        createdAt: "2026-05-16T18:00:00.000Z",
        currentStep: "repository",
        dismissedAt: null,
        id: "onboarding-1",
        selectedGithubRepositoryId: "repo-a",
        skippedSteps: [],
        status: "in_progress",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: "workspace-1",
      },
      setupHealth: {
        primaryRepositoryProfile: {
          configured: true,
          fullName: "acme/repo-a",
          repositoryId: "repo-a",
          status: "ready",
        },
        repositorySetup: {
          configured: false,
          repositoryId: "repo-a",
          status: "pr_open",
        },
        selectedRepository: {
          configured: true,
          fullName: "acme/repo-a",
          repositoryId: "repo-a",
          status: "ready",
        },
      },
    });
    const readyToAdvance = renderSetup(readyData);

    expect(blocked.match(/>Prepare Wallie skills<\/button>/g) ?? []).toHaveLength(1);
    expect(blocked).toContain("Skills already installed? Mark ready");
    expect(reportedContinue(blockedData)).toMatchObject({
      blockedReason: "Prepare Wallie skills to continue.",
      disabled: true,
    });
    expect(readyToAdvance).toContain("Prepare repository");
    expect(readyToAdvance).toContain("Waiting for merge");
    // With the commands saved, Continue is the next step: the open pull request isn't primary.
    expect(readyToAdvance).not.toMatch(
      /class="ui-button-primary[^"]*"[^>]*href="https:\/\/github.com\/acme\/repo-a\/pull\/12"/,
    );
    expect(reportedContinue(readyData)).toEqual(enabledContinue);
  });

  it("keeps one way forward and explains the disabled Continue when the repository step has no repositories", () => {
    function repositoryStepData(github: Partial<WorkspaceOnboardingData["github"]>) {
      const data = onboardingData({
        onboarding: { completedSteps: [], currentStep: "repository" },
      });
      data.github = { ...data.github, ...github };
      return data;
    }
    function renderRepositoryStep(data: WorkspaceOnboardingData, githubStatus?: string) {
      return renderToStaticMarkup(
        createElement(OnboardingPageClient, { githubStatus, initialData: data }),
      );
    }
    const count = (html: string, text: string) => html.split(text).length - 1;

    // No installation (here after a failed GitHub callback): a single Connect GitHub CTA.
    const noGitHubData = repositoryStepData({ installation: null });
    const noGitHub = renderRepositoryStep(noGitHubData, "failed");
    expect(noGitHub).toContain("Couldn’t finish connecting GitHub");
    expect(count(noGitHub, ">Connect GitHub</button>")).toBe(1);
    expect(noGitHub).not.toContain("Go to GitHub setup");
    // Continue stays in the footer, disabled with the reason beside it.
    expect(reportedContinue(noGitHubData)).toMatchObject({
      blockedReason: "Connect GitHub to continue.",
      disabled: true,
    });

    // An installation without repositories: choose them on GitHub, then refresh inline.
    const emptyData = repositoryStepData({ installation: connectedInstallation() });
    const empty = renderRepositoryStep(emptyData, "failed");
    expect(empty).toContain('href="https://github.com/settings/installations/456"');
    expect(empty).toContain("Choose repositories on GitHub");
    expect(empty).toContain(">Refresh repositories</button>");
    expect(empty).not.toContain("Go to GitHub setup");
    expect(reportedContinue(emptyData)).toMatchObject({
      blockedReason: "Give the GitHub App access to a repository to continue.",
      disabled: true,
    });

    // Archived repositories alone leave nothing to prepare either.
    const archivedOnlyData = repositoryStepData({
      installation: connectedInstallation(),
      repositories: [repository("archived-repo", { isArchived: true })],
    });
    expect(renderRepositoryStep(archivedOnlyData)).toContain("Choose repositories on GitHub");
    expect(reportedContinue(archivedOnlyData)).toMatchObject({
      blockedReason: "Give the GitHub App access to a repository to continue.",
      disabled: true,
    });

    // Once a repository is listed, the callback's GitHub link comes back.
    const listed = renderRepositoryStep(
      repositoryStepData({
        installation: connectedInstallation(),
        repositories: [repository("repo-a")],
      }),
      "failed",
    );
    expect(listed).toContain("Go to GitHub setup");
    expect(listed).not.toContain("Choose repositories on GitHub");
  });

  it("renders future and read-only steps as section navigation targets", () => {
    const managerHtml = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          onboarding: {
            completedSteps: [],
            currentStep: "github",
          },
        }),
      }),
    );
    const readOnlyHtml = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          canManage: false,
          currentMember: { id: "member-2", role: "member" },
          onboarding: {
            completedSteps: [],
            currentStep: "github",
          },
        }),
      }),
    );

    const futureButton = stepMapButton(managerHtml, "Verify");
    const readOnlyButton = stepMapButton(readOnlyHtml, "Repository");
    expect(futureButton).not.toContain(' disabled=""');
    expect(readOnlyButton).not.toContain(' disabled=""');
    expect(futureButton).toContain('<span class="sr-only text-muted">Not finished</span>');
    expect(futureButton).not.toContain("type-annotation");
  });

  it("renders Linear and agent provider setup with Connect labels", () => {
    const linearHtml = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          onboarding: {
            completedSteps: ["github", "repository", "pipeline"],
            currentStep: "linear",
          },
        }),
      }),
    );
    const runtimeHtml = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          onboarding: {
            completedSteps: ["github", "repository", "pipeline", "linear"],
            currentStep: "runtime",
          },
        }),
      }),
    );

    expect(stepMapButton(linearHtml, "Linear")).toContain('aria-current="step"');
    expect(linearHtml).toContain(">Connect Linear (optional)</h2>");
    expect(stepMapButton(runtimeHtml, "Agent")).toContain('aria-current="step"');
    expect(runtimeHtml).toContain(">Set up your agent</h2>");
    expect(runtimeHtml).toContain(">Agent</span>");
    expect(runtimeHtml).not.toContain(">Runtime</span>");
  });

  it("shows the selected repository's skills, with Change to pick another synced repository", () => {
    const primary = profile("repo-a");
    const html = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          github: {
            installation: connectedInstallation(),
            missingAppKeys: [],
            missingWebhookKeys: [],
            primaryProfile: primary,
            repositories: [repository("repo-a", { profile: primary }), repository("repo-b")],
          },
          onboarding: {
            completedAt: null,
            completedSteps: [],
            createdAt: "2026-05-16T18:00:00.000Z",
            currentStep: "repository",
            dismissedAt: null,
            id: "onboarding-1",
            selectedGithubRepositoryId: null,
            skippedSteps: [],
            status: "in_progress",
            updatedAt: "2026-05-16T18:00:00.000Z",
            workspaceId: "workspace-1",
          },
          setupHealth: {
            selectedRepository: {
              configured: true,
              fullName: "acme/repo-a",
              repositoryId: "repo-a",
              status: "ready",
            },
            repositorySetup: {
              configured: false,
              repositoryId: "repo-a",
              status: "not_set_up",
            },
          },
        }),
      }),
    );

    expect(html.match(/>Prepare Wallie skills<\/button>/g) ?? []).toHaveLength(1);
    expect(html).toContain("Skills already installed? Mark ready");
    expect(html).toContain(">Change</button>");
    expect(html).not.toContain("acme/repo-b");
  });

  it("lets a repository with an open setup pull request be analyzed and saved", () => {
    const data = onboardingData({
      github: {
        installation: connectedInstallation(),
        missingAppKeys: [],
        missingWebhookKeys: [],
        primaryProfile: null,
        repositories: [
          repository("repo-a", {
            onboarding: {
              conflictReport: [],
              githubRepositoryId: "repo-a",
              installedSkillHash: null,
              installedSkillVersion: null,
              lastError: null,
              setupBranchName: "wallie/setup-repo-a",
              setupPrNumber: 12,
              setupPrUrl: "https://github.com/acme/repo-a/pull/12",
              status: "pr_open",
              updatedAt: "2026-05-16T18:00:00.000Z",
            },
          }),
        ],
      },
      onboarding: {
        completedAt: null,
        completedSteps: ["github"],
        createdAt: "2026-05-16T18:00:00.000Z",
        currentStep: "repository",
        dismissedAt: null,
        id: "onboarding-1",
        selectedGithubRepositoryId: "repo-a",
        skippedSteps: [],
        status: "in_progress",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: "workspace-1",
      },
      setupHealth: {
        selectedRepository: {
          configured: true,
          fullName: "acme/repo-a",
          repositoryId: "repo-a",
          status: "ready",
        },
        repositorySetup: {
          configured: false,
          repositoryId: "repo-a",
          status: "pr_open",
        },
      },
    });
    const html = renderSetup(data);

    expect(html).toContain("Prepare repository");
    expect(html).toContain("Waiting for merge");
    expect(html).toContain(">Check again</button>");
    expect(html).not.toContain("Prepare Wallie skills");
    expect(html).not.toContain("Mark ready");
    // Analysis no longer waits for the merge, and it is the one primary action.
    expect(html).toMatch(
      /<button class="ui-button-primary[^"]*"[^>]*>Analyze repository<\/button>/,
    );
    const checklist = html.match(/<ol aria-label="Repository setup"[\s\S]*?<\/ol>/)?.[0] ?? "";
    expect(checklist.match(/ui-button-primary/g) ?? []).toHaveLength(1);
    expect(reportedContinue(data)).toMatchObject({
      blockedReason: "Save the setup commands to continue.",
      disabled: true,
    });
  });

  it("makes analysis the next action once skills are ready", () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          github: {
            installation: connectedInstallation(),
            missingAppKeys: [],
            missingWebhookKeys: [],
            primaryProfile: null,
            repositories: [
              repository("repo-a", {
                onboarding: {
                  conflictReport: [],
                  githubRepositoryId: "repo-a",
                  installedSkillHash: "hash-1",
                  installedSkillVersion: CURRENT_WALLIE_SKILL_VERSION,
                  lastError: null,
                  setupBranchName: null,
                  setupPrNumber: null,
                  setupPrUrl: null,
                  status: "ready",
                  updatedAt: "2026-05-16T18:00:00.000Z",
                },
              }),
            ],
          },
          onboarding: {
            completedAt: null,
            completedSteps: ["github"],
            createdAt: "2026-05-16T18:00:00.000Z",
            currentStep: "repository",
            dismissedAt: null,
            id: "onboarding-1",
            selectedGithubRepositoryId: "repo-a",
            skippedSteps: [],
            status: "in_progress",
            updatedAt: "2026-05-16T18:00:00.000Z",
            workspaceId: "workspace-1",
          },
          setupHealth: {
            selectedRepository: {
              configured: true,
              fullName: "acme/repo-a",
              repositoryId: "repo-a",
              status: "ready",
            },
            repositorySetup: {
              configured: true,
              repositoryId: "repo-a",
              status: "ready",
            },
          },
        }),
      }),
    );

    expect(html).toMatch(
      /<button class="ui-button-primary[^"]*"[^>]*>Analyze repository<\/button>/,
    );
    expect(html).not.toContain("Prepare Wallie skills");
    expect(html).not.toContain("Mark ready");
  });

  it("offers skill updates for ready repositories with stale installed skills", () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          github: {
            installation: connectedInstallation(),
            missingAppKeys: [],
            missingWebhookKeys: [],
            primaryProfile: null,
            repositories: [
              repository("repo-a", {
                onboarding: {
                  conflictReport: [],
                  githubRepositoryId: "repo-a",
                  installedSkillHash: "hash-1",
                  installedSkillVersion: 1,
                  lastError: null,
                  setupBranchName: null,
                  setupPrNumber: null,
                  setupPrUrl: null,
                  status: "ready",
                  updatedAt: "2026-05-16T18:00:00.000Z",
                },
              }),
            ],
          },
          onboarding: {
            completedAt: null,
            completedSteps: ["github"],
            createdAt: "2026-05-16T18:00:00.000Z",
            currentStep: "repository",
            dismissedAt: null,
            id: "onboarding-1",
            selectedGithubRepositoryId: "repo-a",
            skippedSteps: [],
            status: "in_progress",
            updatedAt: "2026-05-16T18:00:00.000Z",
            workspaceId: "workspace-1",
          },
          setupHealth: {
            selectedRepository: {
              configured: true,
              fullName: "acme/repo-a",
              repositoryId: "repo-a",
              status: "ready",
            },
            repositorySetup: {
              configured: true,
              repositoryId: "repo-a",
              status: "ready",
            },
          },
        }),
      }),
    );

    expect(html).toContain("Update skills");
    expect(html).toContain(">Analyze repository</button>");
    expect(html).not.toContain("Mark ready");
  });

  it("allows repository analysis progression when legacy state has an is_primary profile but no selected repo id", () => {
    const primary = profile("repo-a");
    const data = onboardingData({
      github: {
        installation: connectedInstallation(),
        missingAppKeys: [],
        missingWebhookKeys: [],
        primaryProfile: primary,
        repositories: [repository("repo-a", { profile: primary })],
      },
      onboarding: {
        completedAt: null,
        completedSteps: ["github"],
        createdAt: "2026-05-16T18:00:00.000Z",
        currentStep: "repository",
        dismissedAt: null,
        id: "onboarding-1",
        selectedGithubRepositoryId: null,
        skippedSteps: [],
        status: "in_progress",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: "workspace-1",
      },
      setupHealth: {
        primaryRepositoryProfile: {
          configured: true,
          fullName: "acme/repo-a",
          repositoryId: "repo-a",
          status: "ready",
        },
        selectedRepository: {
          configured: true,
          fullName: "acme/repo-a",
          repositoryId: "repo-a",
          status: "ready",
        },
        repositorySetup: {
          configured: true,
          repositoryId: "repo-a",
          status: "ready",
        },
      },
    });
    const html = renderSetup(data);

    expect(html).toContain("Setup commands");
    expect(html).toContain("pnpm install");
    expect(html).toContain(">Edit</button>");
    expect(html).not.toContain(">Primary<");
    expect(reportedContinue(data)).toEqual(enabledContinue);
  });

  it("keeps repository analyze and save loading labels separate", () => {
    const html = renderToStaticMarkup(
      createElement(RepositoryProfileEditor, {
        canManage: true,
        isAnalyzing: false,
        isSaving: true,
        onChange: () => undefined,
        onInfer: () => undefined,
        onSave: () => undefined,
        profile: profile("repo-a"),
      }),
    );

    expect(html).toContain(">Analyze again</span>");
    expect(html).toContain("<span>Saving…</span>");
    expect(html).not.toContain("<span>Analyzing…</span>");
  });

  it("allows fallback progression when the pipeline editor cannot render", () => {
    const data = onboardingData({ pipeline: null });
    const html = renderSetup(data);

    expect(html).toContain("This workspace has no default pipeline.");
    expect(html).toContain("Ask your workspace owner to contact Wallie support to restore it.");
    expect(reportedContinue(data)).toEqual(enabledContinue);
  });

  it("reviews a first pipeline through the footer's Continue, naming its stages", () => {
    const data = onboardingData();
    const html = renderSetup(data);

    // A pipeline other than Plan → Build opens in the editor, whose Save only saves.
    expect(html).toContain("Save pipeline");
    expect(html).not.toContain("Use Plan → Build");
    expect(html).not.toContain("Pipeline name");
    expect(reportedContinue(data)).toEqual({
      ...enabledContinue,
      label: "Continue with Product",
    });
  });

  it("keeps Linear Continue disabled with a reason until a key is saved", () => {
    const data = onboardingData({
      onboarding: {
        completedAt: null,
        completedSteps: ["github", "repository"],
        createdAt: "2026-05-16T18:00:00.000Z",
        currentStep: "linear",
        dismissedAt: null,
        id: "onboarding-1",
        skippedSteps: [],
        status: "in_progress",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: "workspace-1",
      },
      pipeline: null,
    });
    const html = renderSetup(data);

    // Routing has defaults, so only a saved key gates Continue; Skip stays next to it.
    expect(html).toContain("Linear API key");
    expect(reportedContinue(data)).toMatchObject({
      blockedReason: "Save a Linear API key to continue.",
      disabled: true,
    });
    expect(reportedFooter(data)).toMatchObject({ skip: { label: "Skip Linear" } });
  });

  it("allows continuing when returning to an already-completed inline step", () => {
    const data = onboardingData({
      onboarding: {
        completedAt: null,
        completedSteps: ["github", "repository", "pipeline"],
        createdAt: "2026-05-16T18:00:00.000Z",
        currentStep: "pipeline",
        dismissedAt: null,
        id: "onboarding-1",
        skippedSteps: [],
        status: "in_progress",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: "workspace-1",
      },
    });
    const html = renderSetup(data);

    // The reviewed stages are shown read-only.
    expect(html).not.toContain("Save pipeline");
    expect(reportedContinue(data)).toEqual(enabledContinue);
  });

  it("shows an existing Linear key with Test and Replace, and lets Continue through", () => {
    const data = onboardingData({
      linearSecret: {
        createdAt: "2026-05-16T18:00:00.000Z",
        createdByMemberId: "member-1",
        id: "secret-1",
        key: "LINEAR_API_KEY",
        updatedAt: "2026-05-16T18:00:00.000Z",
        valuePreview: "••••1234",
        workspaceId: "workspace-1",
      },
      onboarding: {
        completedAt: null,
        completedSteps: ["github", "repository", "pipeline"],
        createdAt: "2026-05-16T18:00:00.000Z",
        currentStep: "linear",
        dismissedAt: null,
        id: "onboarding-1",
        skippedSteps: [],
        status: "in_progress",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: "workspace-1",
      },
    });
    const html = renderSetup(data);

    expect(html).toContain("Test key");
    expect(html).toContain("Replace key");
    expect(html).toContain("••••1234");
    // The replacement field opens on request, so a saved key reads as done.
    expect(html).not.toContain('type="password"');
    expect(html).toContain("Linear issues route with the default settings.");
    expect(html).not.toContain("Test connection");
    expect(html).not.toContain("Remove");
    expect(html).not.toContain("lin_api_plaintext");
    expect(reportedContinue(data)).toEqual(enabledContinue);
  });

  it("renders the agent step as provider cards, access, model and collapsed advanced settings", () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          // No saved model: the select follows the model catalog's recommendation.
          agentConfig: { agent_provider: "codex" },
          github: {
            installation: null,
            missingAppKeys: [],
            missingWebhookKeys: [],
            primaryProfile: profile("repo-a", {
              envKeySuggestions: ["NEXT_PUBLIC_APP_URL", "VERCEL_GITHUB_APP_PRIVATE_KEY_BASE64"],
            }),
            repositories: [],
          },
          onboarding: {
            completedSteps: ["github", "repository", "pipeline"],
            currentStep: "runtime",
          },
          workspaceSecrets: [workspaceSecret("API_KEY")],
        }),
      }),
    );

    const choose = html.indexOf(">Choose your coding agent</h3>");
    const connect = html.indexOf(">Connect Codex</h3>");
    const model = html.indexOf(">Model</label>");
    const advanced = html.indexOf(">Concurrency, stall timeout and retries</span>");
    const checks = html.indexOf(">Agent checks</h3>");
    expect(choose).toBeGreaterThan(-1);
    expect(connect).toBeGreaterThan(choose);
    expect(model).toBeGreaterThan(connect);
    expect(html.indexOf(">Effort</label>")).toBeGreaterThan(model);
    expect(advanced).toBeGreaterThan(model);
    expect(checks).toBeGreaterThan(advanced);
    // Provider cards in display order, OpenCode first and recommended.
    const cards = [...html.matchAll(/<input[^>]*name="agent-provider"[^>]*value="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(cards).toEqual(["opencode", "codex", "claude-code", "cursor", "pi"]);
    expect(html.match(/>Recommended<\/span>/g)).toHaveLength(1);
    expect(html.indexOf(">Recommended</span>")).toBeLessThan(html.indexOf(">Codex</span>"));
    expect(html).toMatch(/<input[^>]*name="agent-provider" checked="" value="codex"/);
    expect(html).toContain("Recommended (currently gpt-6.3-astra)");
    // Concurrency, stall timeout and retries sit in a collapsed disclosure that names them.
    expect(html).toMatch(/<details class="ui-disclosure[^"]*">(?:(?!<\/details>).)*Concurrency/);
    expect(html).not.toMatch(/<details[^>]*open=""[^>]*>(?:(?!<\/details>).)*Concurrency/);
    expect(html.indexOf("Stall timeout")).toBeGreaterThan(advanced);
    expect(html.indexOf("Max retries")).toBeGreaterThan(advanced);
    expect(html).toContain("Codex sessions you start with personal access");
    expect(html).toContain("Loading Codex access…");
    // Saving happens from the footer: no in-section save buttons or filler copy.
    expect(html).not.toContain("Save agent settings");
    expect(html).not.toContain("Save recommended defaults");
    expect(html).not.toContain("Unsaved changes");
    expect(html).not.toContain("Blank settings use");
    expect(html).not.toContain("Save your agent settings before continuing.");
    expect(html).not.toContain(">Agent settings</span>");
    // Repository environment variables never reach runs yet, so onboarding hides them.
    expect(html).not.toContain("Repository environment variables");
    expect(html).not.toContain("NEXT_PUBLIC_APP_URL");
    expect(html).not.toContain("API_KEY");
    expect(html).not.toContain("Save variables");
    expect(html).not.toContain("Add variable");
    expect(html).not.toContain("Runtime credentials");
    expect(html).not.toContain("agent CLI");
  });

  it("selects the connected sandbox provider inline from the Connect a sandbox step", () => {
    const data = onboardingData({
      onboarding: {
        completedSteps: ["github", "repository", "pipeline", "linear"],
        currentStep: "sandbox",
      },
    });
    const html = renderSetup(data);

    expect(html).toContain('id="sandbox"');
    expect(html).toContain('name="sandbox-provider"');
    expect(html).toContain("Choose a provider");
    expect(html).toContain("Vercel Sandbox connected");
    expect(reportedContinue(data)).toEqual(enabledContinue);
    expect(html).toContain("vca_...123");
    expect(html).not.toContain("Connect Vercel Sandbox");
    expect(html).not.toContain("Connect E2B");
    expect(html).not.toContain("Connect Daytona");
    // Active providers cannot be disconnected until the workspace switches providers.
    expect(html).not.toContain("Disconnect");
    // The Vercel connection is made in the wizard, not by detouring into Settings.
    expect(html).not.toContain('href="/w/northwind/settings#vercel"');
  });

  it("blocks Set up your agent completion and links back to Connect a sandbox", () => {
    const sandboxSettings = onboardingData().sandboxSettings;
    const connectedCodex = {
      accountEmail: null,
      checkedAt: "2026-05-16T18:00:01.000Z",
      connected: true,
      credentialType: "platform_api_key" as const,
      expiresAt: null,
      reconnectReason: null,
      reconnectRequired: false,
      status: "connected" as const,
      updatedAt: "2026-05-16T18:00:00.000Z",
    };

    const blockedData = onboardingData({
      onboarding: {
        completedSteps: ["github", "repository", "pipeline", "linear", "sandbox"],
        currentStep: "runtime",
      },
      setupHealth: {
        codexConnection: connectedCodex,
      },
      sandboxSettings: {
        ...sandboxSettings,
        connections: { ...sandboxSettings.connections, vercel: null },
      },
    });
    const blockedHtml = renderSetup(blockedData);
    expect(reportedContinue(blockedData)).toMatchObject({
      blockedReason: "Connect a sandbox to continue.",
      disabled: true,
    });
    expect(blockedHtml).toContain('data-sandbox-connection-href="#sandbox"');
    expect(blockedHtml).toContain(">Connect Codex</h3>");
    // The footer explains the block; the step's checks table offers the way to fix it,
    // so no warning above the step repeats it.
    expect(blockedHtml).not.toContain("border-l-2 border-warning");
    const sandboxRow = checkRow(blockedHtml, "Sandbox");
    expect(
      blockedHtml.split("Connect a sandbox provider before running Wallie sessions.").length - 1,
    ).toBe(1);
    expect(sandboxRow).toContain("Connect a sandbox provider before running Wallie sessions.");
    expect(sandboxRow).toContain('data-status="needs-action"');
    expect(sandboxRow).toContain(">Review sandbox connection</button>");
    expect(checkRow(blockedHtml, "Codex credential")).toContain('data-status="done"');
    expect(blockedHtml).toContain('aria-label="Agent checks"');
    expect(blockedHtml).not.toContain('href="/w/northwind/settings#vercel"');

    const readyData = onboardingData({
      onboarding: {
        completedSteps: ["github", "repository", "pipeline", "linear", "sandbox"],
        currentStep: "runtime",
      },
      setupHealth: {
        codexConnection: connectedCodex,
      },
    });
    const readyHtml = renderSetup(readyData);
    expect(readyHtml).toContain(">Connect Codex</h3>");
    expect(checkRow(readyHtml, "Sandbox")).toContain('data-status="done"');
    expect(reportedContinue(readyData)).toEqual(enabledContinue);
  });

  it("connects Claude Code without listing repository env keys", () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          agentConfig: {
            agent_model: "claude-opus-4-7[1m]",
            agent_provider: "claude-code",
          },
          github: {
            installation: null,
            missingAppKeys: [],
            missingWebhookKeys: [],
            primaryProfile: profile("repo-a", {
              envKeySuggestions: ["ANTHROPIC_API_KEY", "NEXT_PUBLIC_APP_URL"],
            }),
            repositories: [],
          },
          onboarding: {
            completedSteps: ["github", "repository", "pipeline"],
            currentStep: "runtime",
          },
          setupHealth: {
            agentConfig: {
              configured: true,
              configuredKeys: ["agent_model", "agent_provider"],
              status: "present",
              values: {
                agent_model: "claude-opus-4-7[1m]",
                agent_provider: "claude-code",
              },
            },
          },
        }),
      }),
    );

    expect(html).not.toContain("ANTHROPIC_API_KEY");
    expect(html).not.toContain("NEXT_PUBLIC_APP_URL");
    expect(html).toContain(">Connect Claude Code</h3>");
    expect(html).not.toContain(">claude-code<");
    expect(html).toContain("Claude Code sessions you start with personal access");
    expect(html).not.toContain("Runtime credentials");
    expect(html).not.toContain("No encrypted workspace secret is required");
    expect(html).not.toContain("Public/deployment");
    expect(html).not.toContain("Server env");
    expect(checkRow(html, "Anthropic API key")).toContain('data-status="needs-action"');
    expect(checkRow(html, "Claude model")).toContain('data-status="done"');
  });

  it("keeps password managers off the custom agent model input", () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          agentConfig: { agent_model: "team-custom-model", agent_provider: "codex" },
          onboarding: {
            completedSteps: ["github", "repository", "pipeline"],
            currentStep: "runtime",
          },
        }),
      }),
    );

    const input = html.match(/<input[^>]*name="agent-model"[^>]*>/)?.[0];
    expect(input).toContain('value="team-custom-model"');
    expect(input).toContain('autoComplete="off"');
    expect(input).toContain('data-1p-ignore=""');
    expect(input).toContain('data-lpignore="true"');
    expect(input).toContain('data-bwignore=""');
    expect(input).toContain('data-form-type="other"');
  });

  it("renders OpenCode Zen access and readiness in the runtime step", () => {
    const data = onboardingData({
      agentConfig: {
        agent_model: "opencode/gpt-5.6-sol",
        agent_provider: "opencode",
      },
      onboarding: {
        completedSteps: ["github", "repository", "pipeline", "linear"],
        currentStep: "runtime",
      },
      setupHealth: {
        agentConfig: {
          configured: true,
          configuredKeys: ["agent_model", "agent_provider"],
          status: "present",
          values: {
            agent_model: "opencode/gpt-5.6-sol",
            agent_provider: "opencode",
          },
        },
        openCodeConnection: {
          checkedAt: "2026-05-16T18:00:01.000Z",
          connected: false,
          providers: [],
          status: "missing",
          updatedAt: null,
        },
      },
    });
    const html = renderSetup(data);

    expect(html).toContain("OpenCode");
    expect(html).toContain("OpenCode Zen API key");
    expect(html).toContain("Save an OpenCode Zen API key for your account.");
    expect(reportedContinue(data)).toMatchObject({
      blockedReason: "Connect your agent to continue.",
      disabled: true,
    });
  });

  it("does not render a section-level runtime readiness badge", () => {
    const html = renderToStaticMarkup(
      createElement(OnboardingPageClient, {
        initialData: onboardingData({
          onboarding: {
            completedSteps: ["github", "repository", "pipeline", "linear"],
            currentStep: "runtime",
          },
        }),
      }),
    );

    expect(html).toContain("Agent checks");
    expect(html).not.toMatch(
      /Agent checks<\/h3><p[^>]*>Provider-specific requirements must pass before this step can complete\.<\/p><\/div><span class="ui-status/,
    );
  });

  it("renders Verify blockers with links to owning steps and disables completion", () => {
    const data = onboardingData({
      github: {
        installation: connectedInstallation(),
        missingAppKeys: [],
        missingWebhookKeys: [],
        primaryProfile: null,
        repositories: [repository("repo-a")],
      },
      onboarding: {
        completedAt: null,
        completedSteps: ["github", "repository", "pipeline"],
        createdAt: "2026-05-16T18:00:00.000Z",
        currentStep: "verify",
        dismissedAt: null,
        id: "onboarding-1",
        skippedSteps: [],
        status: "in_progress",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: "workspace-1",
      },
    });
    const html = renderSetup(data);

    expect(html).toContain("Repository profile needed");
    expect(html).not.toContain("Setup status");
    // The footer's primary action opens the step that fixes the first blocker.
    expect(reportedContinue(data)).toEqual({
      ...enabledContinue,
      label: "Open repository setup",
    });
    expect(html).toContain("Select a repository before saving a repository profile.");
    expect(checkRow(html, "Linear (optional)")).toContain('data-status="needs-action"');
    expect(checkRow(html, "Agent settings")).toContain('data-status="needs-action"');
    expect(html).not.toContain('form="onboarding-verification"');
    expect(html).not.toContain("Finish and open a session");
  });

  it("explains a fresh Sandbox step without naming a default provider", () => {
    const data = sandboxStepData();
    const html = renderSetup(data);

    expect(html).toContain("Wallie runs your agent in a sandbox in your own cloud account.");
    expect(html).not.toContain("Workspace default");
    expect(html).not.toContain("Connect Vercel Sandbox before running Wallie sessions.");
    expect(reportedContinue(data)).toMatchObject({
      blockedReason: "Connect a sandbox provider to continue.",
      disabled: true,
    });
  });

  it("points a connected provider that isn't the default at the default switch", () => {
    const data = sandboxStepData("e2b");
    const html = renderSetup(data);

    expect(html).toContain(
      "E2B is connected but isn’t the workspace default. Set it as the workspace default before running Wallie sessions.",
    );
    expect(html).toContain("Set as workspace default");
    expect(html).not.toContain("Connect a sandbox provider to continue.");
    expect(reportedContinue(data)).toMatchObject({
      blockedReason: "Make a connected provider the workspace default to continue.",
      disabled: true,
    });
  });

  it("routes the sandbox connection blocker back into the Connect a sandbox step", () => {
    const data = verificationData();
    data.sandboxSettings.enabledProviders = ["e2b", "daytona"];
    data.setupHealth.sandboxConnection = deriveActiveSandboxConnectionHealth(data.sandboxSettings);
    const html = renderToStaticMarkup(createElement(OnboardingPageClient, { initialData: data }));

    expect(html).toContain("Sandbox connection needed");
    expect(html).not.toContain('href="/w/northwind/settings#vercel"');
    expect(html).not.toContain("Open Vercel");
    // The footer's primary action and the Sandbox row lead back to the Sandbox step.
    expect(reportedContinue(data)).toEqual({
      ...enabledContinue,
      label: "Review sandbox connection",
    });
    expect(checkRow(html, "Sandbox")).toContain("Review sandbox connection");
  });

  it("has no Verify blockers when every requirement passes", () => {
    const repo = repository("repo-a", {
      onboarding: {
        conflictReport: [],
        githubRepositoryId: "repo-a",
        installedSkillHash: null,
        installedSkillVersion: null,
        lastError: null,
        setupBranchName: null,
        setupPrNumber: null,
        setupPrUrl: null,
        status: "ready",
        updatedAt: "2026-05-16T18:00:00.000Z",
      },
      profile: profile("repo-a"),
    });
    const data = onboardingData({
      github: {
        installation: null,
        missingAppKeys: [],
        missingWebhookKeys: [],
        primaryProfile: profile("repo-a"),
        repositories: [repo],
      },
      onboarding: {
        completedAt: null,
        completedSteps: ["github", "repository", "pipeline", "linear", "runtime"],
        createdAt: "2026-05-16T18:00:00.000Z",
        currentStep: "verify",
        dismissedAt: null,
        id: "onboarding-1",
        skippedSteps: [],
        status: "in_progress",
        updatedAt: "2026-05-16T18:00:00.000Z",
        workspaceId: "workspace-1",
      },
      setupHealth: {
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
        primaryRepositoryProfile: {
          configured: true,
          fullName: "acme/repo-a",
          repositoryId: "repo-a",
          status: "ready",
        },
        repositorySetup: {
          configured: true,
          repositoryId: "repo-a",
          status: "ready",
        },
        latestSandboxCapabilityCheck: verificationCheck(),
      },
    });
    const checklist = buildVerifyChecklist({
      agentConfig: data.agentConfig,
      health: data.setupHealth,
      onboarding: data.onboarding,
    });

    expect(verifyBlockersFromChecklist(checklist)).toEqual([]);
    expect(checklist.find((item) => item.id === "sandbox")?.detail).toBe(
      "Latest selected-repository sandbox capability check succeeded.",
    );
  });

  it("renders sandbox polling and retry states", () => {
    const data = verificationData();
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("running");
    const running = renderVerifyStep(data);
    expect(running).toContain("Checking your setup…");
    expect(running).toContain('role="status"');

    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck("error");
    const failed = renderVerifyStep(data);
    expect(failed).toContain("Verification failed");
    expect(failed).toContain("Agent CLI didn’t pass. Open Last check details for the result.");
  });

  it("disables sandbox capability checks for non-managers", () => {
    const data = verificationData();
    data.canManage = false;
    data.currentMember.role = "member";
    const html = renderToStaticMarkup(createElement(OnboardingPageClient, { initialData: data }));
    expect(html).not.toContain('form="onboarding-verification"');
    expect(html).not.toContain("Finish and open a session");
    expect(html).toContain("Ask a workspace owner or admin to verify the current setup.");
  });

  it("normalizes agent config drafts before dirty comparison", () => {
    expect(isAgentConfigDraftDirty("concurrency_limit", "number", "01", "1")).toBe(false);
    // Stall timeout drafts are entered in minutes; "15.0" normalizes to the saved "15".
    expect(isAgentConfigDraftDirty("stall_timeout_ms", "number", "15.0", "15")).toBe(false);
    expect(isAgentConfigDraftDirty("stall_timeout_ms", "number", "10", "15")).toBe(true);
    expect(isAgentConfigDraftDirty("max_retries", "number", "2", "3")).toBe(true);
    expect(isAgentConfigDraftDirty("agent_provider", "select", "codex", "codex")).toBe(false);
    expect(isAgentConfigDraftDirty("agent_provider", "select", "claude-code", "codex")).toBe(true);
  });

  it("pairs Onboarding provider changes with the provider's recommended model", () => {
    const currentDrafts = {
      agent_effort: "xhigh",
      agent_model: "gpt-5.6-sol",
      agent_provider: "codex",
      concurrency_limit: "1",
      max_retries: "3",
      max_turns: "5",
      stall_timeout_ms: "300000",
    };

    expect(
      applyAgentConfigDraftChange(currentDrafts, "agent_provider", "claude-code"),
    ).toMatchObject({
      agent_model: "claude-opus-5-5",
      agent_provider: "claude-code",
    });
    expect(applyAgentConfigDraftChange(currentDrafts, "agent_provider", "codex")).toMatchObject({
      agent_model: "gpt-6.3-astra",
      agent_provider: "codex",
    });
  });

  it("merges sandbox capability results into the latest onboarding data", () => {
    const currentData = onboardingData({
      onboarding: {
        completedSteps: ["github", "repository", "pipeline"],
        currentStep: "runtime",
      },
    });
    const nextData = updateSandboxCapabilityCheckInData(currentData, {
      capabilities: {},
      checkedAt: "2026-05-16T19:00:00.000Z",
      errorText: null,
      githubRepositoryId: "repo-a",
      id: "check-2",
      sandboxProvider: "vercel",
      sandboxVercelProjectId: "prj_123",
      sandboxVercelTeamId: "team_123",
      status: "success",
    });

    expect(nextData.onboarding.currentStep).toBe("runtime");
    expect(nextData.onboarding.completedSteps).toEqual(["github", "repository", "pipeline"]);
    expect(nextData.setupHealth.latestSandboxCapabilityCheck?.id).toBe("check-2");
  });

  it("scrolls onboarding setup transitions back to the top", () => {
    const scrollTo = vi.fn();

    scrollOnboardingSetupToTop({ scrollTo });

    expect(scrollTo).toHaveBeenCalledWith({ behavior: "auto", left: 0, top: 0 });
  });
});

describe("Setup check Linear routing status", () => {
  it("shows saved configuration once the Linear key is saved", () => {
    const data = verificationData();
    data.onboarding.skippedSteps = [];
    data.onboarding.completedSteps.push("linear");
    data.setupHealth.linearKey.configured = true;
    const row = checkRow(renderVerifyStep(data), "Linear (optional)");
    expect(row).toContain("Linear key and status routing are saved.");
    expect(row).toContain('data-tone="success"');
  });

  it("keeps Linear optional and unsaved without a Linear key", () => {
    const row = checkRow(renderVerifyStep(verificationData()), "Linear (optional)");
    expect(row).toContain("Skipped");
    expect(row).toContain("You can start from a prompt.");
    expect(row).toContain('data-tone="subdued"');
    expect(row).not.toContain("are saved");
  });
});

describe("Setup check pipeline review status", () => {
  it("does not check off a seeded default pipeline before onboarding review", () => {
    const data = verificationData();
    data.onboarding.completedSteps = data.onboarding.completedSteps.filter(
      (step) => step !== "pipeline",
    );
    const row = checkRow(renderVerifyStep(data), "Pipeline");
    expect(row).toContain("Needs action");
    expect(row).toContain('data-tone="warning"');
    expect(row).not.toContain("saved stage");
  });

  it("checks off the pipeline after it has been reviewed and saved", () => {
    const row = checkRow(renderVerifyStep(verificationData()), "Pipeline");
    expect(row).toContain("1 saved stage");
    expect(row).toContain('data-tone="success"');
  });
});

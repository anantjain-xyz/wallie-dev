import { describe, expect, it, vi } from "vitest";

import {
  configuredPipeline,
  onboardingData,
  profile,
  repository,
  sandboxStepData,
  verificationCheck,
  verificationData,
  workspaceSecret,
} from "@/features/onboarding/fixtures";
import { getSetupVerificationChecklist } from "@/features/onboarding/verification-presentation";
import { deriveActiveSandboxConnectionHealth } from "@/features/onboarding/sandbox-connection-health";
import {
  githubStepActionState,
  linearStepActionState,
  pipelineContinueLabel,
  pipelineStepActionState,
  repositoryStepActionState,
  runtimeStepActionState,
  sandboxStepActionState,
  verifyStepActionState,
  type VerifyStepPending,
} from "@/features/onboarding/steps/action-states";

const installation = {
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

function reason(state: { continueBlockedReason: string | null }) {
  return state.continueBlockedReason;
}

describe("githubStepActionState", () => {
  it("asks for the GitHub App, a restored installation, then a repository", () => {
    expect(reason(githubStepActionState(onboardingData()))).toBe(
      "Install the GitHub App to continue.",
    );

    const suspended = onboardingData();
    suspended.github.installation = { ...installation, suspended: true };
    expect(reason(githubStepActionState(suspended))).toBe(
      "Restore the GitHub App installation to continue.",
    );

    const archivedOnly = onboardingData();
    archivedOnly.github.installation = installation;
    archivedOnly.github.repositories = [repository("old", { isArchived: true })];
    expect(reason(githubStepActionState(archivedOnly))).toBe(
      "Give the GitHub App access to a repository to continue.",
    );

    archivedOnly.github.repositories.push(repository("repo-a"));
    expect(githubStepActionState(archivedOnly)).toEqual({ continueBlockedReason: null });
  });
});

describe("repositoryStepActionState", () => {
  function repositoryData() {
    const data = verificationData();
    data.onboarding.currentStep = "repository";
    return data;
  }

  it("follows the zero states while there is nothing to prepare", () => {
    const noGitHub = repositoryData();
    noGitHub.github.installation = null;
    noGitHub.github.repositories = [];
    expect(reason(repositoryStepActionState(noGitHub))).toBe("Connect GitHub to continue.");

    const noRepositories = repositoryData();
    noRepositories.github.installation = installation;
    noRepositories.github.repositories = [];
    expect(reason(repositoryStepActionState(noRepositories))).toBe(
      "Give the GitHub App access to a repository to continue.",
    );
  });

  it("asks for a repository, prepared skills, then saved setup commands", () => {
    const unselected = repositoryData();
    unselected.onboarding.selectedGithubRepositoryId = null;
    unselected.github.primaryProfile = null;
    expect(reason(repositoryStepActionState(unselected))).toBe("Choose a repository to continue.");

    const unprepared = repositoryData();
    unprepared.setupHealth.repositorySetup = {
      configured: false,
      repositoryId: "repo-a",
      status: "not_set_up",
    };
    expect(reason(repositoryStepActionState(unprepared))).toBe(
      "Prepare Wallie skills to continue.",
    );

    const otherProfile = repositoryData();
    otherProfile.onboarding.selectedGithubRepositoryId = "repo-b";
    otherProfile.github.repositories.push(
      repository("repo-b", { profile: profile("repo-b", { isPrimary: false }) }),
    );
    expect(reason(repositoryStepActionState(otherProfile))).toBe(
      "Save the setup commands to continue.",
    );

    expect(repositoryStepActionState(repositoryData())).toEqual({ continueBlockedReason: null });
  });

  it("asks for a repository again when the selected one was archived", () => {
    const archived = repositoryData();
    archived.github.repositories = [
      { ...archived.github.repositories[0]!, isArchived: true },
      repository("repo-b"),
    ];
    expect(reason(repositoryStepActionState(archived))).toBe("Choose a repository to continue.");
  });
});

describe("pipelineStepActionState", () => {
  it("names the kept stages on the first run and plainly continues once reviewed", () => {
    expect(pipelineStepActionState(onboardingData())).toEqual({
      continueBlockedReason: null,
      continueLabel: "Continue with Product",
    });
    expect(pipelineStepActionState(onboardingData({ pipeline: null }))).toEqual({
      continueBlockedReason: null,
    });
    expect(
      pipelineStepActionState(
        onboardingData({ onboarding: { completedSteps: ["github", "repository", "pipeline"] } }),
      ),
    ).toEqual({ continueBlockedReason: null });
  });

  it("uses the real stage names, and counts long pipelines", () => {
    const stage = configuredPipeline.stages[0]!;
    const named = (...names: string[]) => ({
      stages: names.map((name) => ({ ...stage, name })),
    });
    expect(pipelineContinueLabel(named("Plan", "Build"))).toBe("Continue with Plan → Build");
    expect(pipelineContinueLabel(named("Spec", "Plan", "Build"))).toBe(
      "Continue with Spec → Plan → Build",
    );
    expect(pipelineContinueLabel(named("Spec", "Plan", "Build", "Ship"))).toBe(
      "Continue with 4 stages",
    );
    expect(pipelineContinueLabel(named())).toBe("Continue");
    expect(pipelineContinueLabel(named("Plan", " "))).toBe("Continue");
    expect(pipelineContinueLabel(null)).toBe("Continue");
  });
});

describe("linearStepActionState", () => {
  const fresh = onboardingData({ onboarding: { currentStep: "linear" } });
  const withKey = onboardingData({
    linearSecret: workspaceSecret("LINEAR_API_KEY"),
    onboarding: { currentStep: "linear" },
  });

  it("waits for a saved key and always offers Skip Linear", () => {
    expect(linearStepActionState(fresh)).toEqual({
      continueBlockedReason: "Save a Linear API key to continue.",
      skipLabel: "Skip Linear",
    });
    // Skipping earlier doesn't connect Linear: Skip stays the way past it.
    expect(
      reason(linearStepActionState(onboardingData({ onboarding: { skippedSteps: ["linear"] } }))),
    ).toBe("Save a Linear API key to continue.");
  });

  it("is done once a key is saved, from server data, with no routing saved", () => {
    expect(reason(linearStepActionState(withKey))).toBeNull();
    const configured = onboardingData({ onboarding: { currentStep: "linear" } });
    configured.setupHealth.linearKey = { configured: true, status: "present", updatedAt: null };
    expect(reason(linearStepActionState(configured))).toBeNull();
  });

  it("needs a key saved on this visit to pass its test", () => {
    expect(reason(linearStepActionState(withKey, "untested"))).toBe(
      "Test the Linear API key to continue.",
    );
    expect(reason(linearStepActionState(withKey, "failed"))).toBe(
      "Linear didn’t accept the key. Test it again or replace it to continue.",
    );
    expect(reason(linearStepActionState(withKey, "passed"))).toBeNull();
    // The refresh after a save can fail; the passed test still counts.
    expect(reason(linearStepActionState(fresh, "passed"))).toBeNull();
  });
});

describe("sandboxStepActionState", () => {
  it("explains what is missing until the workspace default is connected", () => {
    expect(reason(sandboxStepActionState(sandboxStepData()))).toBe(
      "Connect a sandbox provider to continue.",
    );
    expect(reason(sandboxStepActionState(sandboxStepData("e2b")))).toBe(
      "Make a connected provider the workspace default to continue.",
    );

    const failing = sandboxStepData();
    failing.sandboxSettings.connections.vercel = {
      ...verificationData().sandboxSettings.connections.vercel!,
      status: "error",
    };
    failing.setupHealth.sandboxConnection = deriveActiveSandboxConnectionHealth(
      failing.sandboxSettings,
    );
    expect(reason(sandboxStepActionState(failing))).toBe("Fix the sandbox connection to continue.");

    const resolved = sandboxStepData();
    resolved.onboarding.completedSteps.push("sandbox");
    expect(sandboxStepActionState(resolved)).toEqual({ continueBlockedReason: null });
    expect(sandboxStepActionState(verificationData())).toEqual({ continueBlockedReason: null });
  });
});

describe("runtimeStepActionState", () => {
  const ready = {
    canComplete: true,
    hasInvalidDrafts: false,
    hasUnsavedCredential: false,
    hasUnsavedDrafts: false,
  };

  function runtimeData() {
    const data = verificationData();
    data.onboarding.completedSteps = ["github", "repository", "pipeline", "sandbox"];
    data.onboarding.currentStep = "runtime";
    return data;
  }

  it("names the first thing that keeps the agent step from advancing", () => {
    const noSandbox = runtimeData();
    noSandbox.setupHealth.sandboxConnection = sandboxStepData().setupHealth.sandboxConnection;
    expect(reason(runtimeStepActionState(noSandbox, ready))).toBe("Connect a sandbox to continue.");
    const notDefault = runtimeData();
    notDefault.setupHealth.sandboxConnection = sandboxStepData("e2b").setupHealth.sandboxConnection;
    expect(reason(runtimeStepActionState(notDefault, ready))).toBe(
      "Make a connected sandbox the workspace default to continue.",
    );
    expect(
      reason(runtimeStepActionState(runtimeData(), { ...ready, hasInvalidDrafts: true })),
    ).toBe("Fix the highlighted agent settings to continue.");
    expect(
      reason(runtimeStepActionState(runtimeData(), { ...ready, hasUnsavedCredential: true })),
    ).toBe("Save or clear the credential to continue.");
    expect(reason(runtimeStepActionState(runtimeData(), { ...ready, canComplete: false }))).toBe(
      "Connect your agent to continue.",
    );
    expect(runtimeStepActionState(runtimeData(), ready)).toEqual({
      continueBlockedReason: null,
      skipLabel: "Skip agent settings",
    });
  });

  it("saves changed settings from the footer instead of blocking Continue", () => {
    expect(runtimeStepActionState(runtimeData(), { ...ready, hasUnsavedDrafts: true })).toEqual({
      continueBlockedReason: null,
      continueLabel: "Save and continue",
      skipLabel: "Skip agent settings",
    });
    // Saving needs valid settings and agent access first.
    expect(
      runtimeStepActionState(runtimeData(), {
        ...ready,
        hasInvalidDrafts: true,
        hasUnsavedDrafts: true,
      }),
    ).toMatchObject({
      continueBlockedReason: "Fix the highlighted agent settings to continue.",
      continueLabel: "Save and continue",
    });
    expect(
      runtimeStepActionState(runtimeData(), {
        ...ready,
        canComplete: false,
        hasUnsavedDrafts: true,
      }),
    ).toMatchObject({ continueBlockedReason: "Connect your agent to continue." });
  });

  it("lets a skipped or completed agent step continue", () => {
    const skipped = runtimeData();
    skipped.onboarding.skippedSteps.push("runtime");
    expect(reason(runtimeStepActionState(skipped, { ...ready, canComplete: false }))).toBeNull();
    // Unsaved saved-invalid settings are left alone; edits still have to be valid to save.
    expect(
      reason(runtimeStepActionState(skipped, { ...ready, hasInvalidDrafts: true })),
    ).toBeNull();
    expect(
      reason(
        runtimeStepActionState(skipped, {
          ...ready,
          hasInvalidDrafts: true,
          hasUnsavedDrafts: true,
        }),
      ),
    ).toBe("Fix the highlighted agent settings to continue.");
    expect(reason(runtimeStepActionState(skipped, { ...ready, hasUnsavedCredential: true }))).toBe(
      "Save or clear the credential to continue.",
    );
  });
});

describe("verifyStepActionState", () => {
  function verifyState(
    data = verificationData(),
    {
      needsRefresh = false,
      pending = null,
    }: { needsRefresh?: boolean; pending?: VerifyStepPending } = {},
  ) {
    const handlers = { onFinish: vi.fn(), onOpenStep: vi.fn(), onRefresh: vi.fn() };
    const state = verifyStepActionState(data, {
      ...handlers,
      checklist: getSetupVerificationChecklist(data),
      formId: "onboarding-verification",
      needsRefresh,
      pending,
    });
    return { handlers, state };
  }

  it("runs the capability check by submitting the step's form, with the shared run label", () => {
    expect(verifyState().state).toEqual({
      continueBlockedReason: null,
      continueForm: "onboarding-verification",
      continueLabel: "Verify setup",
    });
    expect(verifyState(undefined, { pending: "starting" }).state).toMatchObject({
      continueLabel: "Verify setup",
      continuePendingLabel: "Starting…",
    });

    const failed = verificationData();
    failed.setupHealth.latestSandboxCapabilityCheck = verificationCheck("error");
    expect(verifyState(failed).state).toMatchObject({ continueLabel: "Retry verification" });

    const stale = verificationData();
    stale.setupHealth.latestSandboxCapabilityCheck = {
      ...verificationCheck(),
      agentModel: "old-model",
    };
    expect(verifyState(stale).state).toMatchObject({ continueLabel: "Verify again" });

    const running = verificationData();
    running.setupHealth.latestSandboxCapabilityCheck = verificationCheck("running");
    expect(verifyState(running).state).toMatchObject({
      continueForm: "onboarding-verification",
      continueLabel: "Checking…",
      continuePendingLabel: "Checking…",
    });
  });

  it("opens the step that fixes the first unpassed check", () => {
    const data = verificationData();
    data.setupHealth.codexConnection.connected = false;
    const { handlers, state } = verifyState(data);

    expect(state).toMatchObject({
      continueBlockedReason: null,
      continueLabel: "Review agent access",
    });
    expect(state.continueForm).toBeUndefined();
    state.continueAction?.();
    expect(handlers.onOpenStep).toHaveBeenCalledWith("runtime");
  });

  it("refreshes results that need refreshing before anything else", () => {
    const { handlers, state } = verifyState(undefined, { needsRefresh: true });
    expect(state).toMatchObject({ continueLabel: "Refresh checks" });
    state.continueAction?.();
    expect(handlers.onRefresh).toHaveBeenCalledOnce();
    expect(
      verifyState(undefined, { needsRefresh: true, pending: "refreshing" }).state,
    ).toMatchObject({ continuePendingLabel: "Refreshing…" });
  });

  it("finishes setup once every check passes", () => {
    const data = verificationData();
    data.setupHealth.latestSandboxCapabilityCheck = verificationCheck();
    const { handlers, state } = verifyState(data);
    expect(state).toMatchObject({ continueLabel: "Finish and open a session" });
    state.continueAction?.();
    expect(handlers.onFinish).toHaveBeenCalledOnce();

    data.onboarding.completedAt = "2026-09-06T19:15:00.000Z";
    expect(verifyState(data, { pending: "finishing" }).state).toMatchObject({
      continueLabel: "Finish setup",
      continuePendingLabel: "Saving…",
    });

    // Finished and verified: the sessions link is the way on, so Verify adds nothing.
    data.onboarding.status = "completed";
    expect(verifyState(data).state).toEqual({ continueBlockedReason: null });
  });

  it("offers members nothing to run", () => {
    const data = verificationData();
    data.canManage = false;
    expect(verifyState(data).state).toEqual({ continueBlockedReason: null });
  });
});

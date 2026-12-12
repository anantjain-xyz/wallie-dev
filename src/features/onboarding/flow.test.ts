import { describe, expect, it } from "vitest";

import {
  ONBOARDING_STEPS,
  ONBOARDING_GROUPS,
  buildOnboardingAdvancePatch,
  buildOnboardingContinuePatch,
  buildOnboardingExitPatch,
  buildOnboardingRailNavigationPatch,
  buildOnboardingRepositorySelectionPatch,
  buildOnboardingSkipPatch,
  buildOnboardingStepCompletionPatch,
  getOnboardingStepRailItems,
  mapOnboardingResumeState,
} from "@/features/onboarding/flow";
import { onboardingSetupAction, shouldShowOnboardingResumeCta } from "@/features/onboarding/resume";
import type { WorkspaceOnboardingState } from "@/lib/onboarding/contracts";

function onboardingState(
  overrides: Partial<WorkspaceOnboardingState> = {},
): WorkspaceOnboardingState {
  return {
    completedAt: null,
    completedSteps: [],
    createdAt: "2026-05-16T18:00:00.000Z",
    currentStep: "github",
    dismissedAt: null,
    id: "onboarding-1",
    selectedGithubRepositoryId: null,
    skippedSteps: [],
    status: "not_started",
    updatedAt: "2026-05-16T18:00:00.000Z",
    workspaceId: "workspace-1",
    ...overrides,
  };
}

describe("onboarding flow helpers", () => {
  it("groups every setup step exactly once without changing the persisted sequence", () => {
    expect(ONBOARDING_GROUPS.flatMap((group) => group.steps)).toEqual(
      ONBOARDING_STEPS.map((step) => step.id),
    );
    expect(ONBOARDING_GROUPS).toEqual([
      { title: "Repository", steps: ["github", "repository"] },
      { title: "Session setup", steps: ["pipeline", "linear"] },
      { title: "Execution access", steps: ["sandbox", "runtime"] },
      { title: "Verification", steps: ["verify"] },
    ]);
  });
  it("names the optional Linear integration and agent setup separately", () => {
    expect(
      ONBOARDING_STEPS.filter((step) => step.id === "linear" || step.id === "runtime").map(
        ({ id, shortTitle, title }) => [id, title, shortTitle],
      ),
    ).toEqual([
      ["linear", "Connect Linear (optional)", "Linear"],
      ["runtime", "Set up your agent", "Agent"],
    ]);
  });

  it("maps progress independently from the selected step", () => {
    const items = getOnboardingStepRailItems(
      onboardingState({
        completedSteps: ["github"],
        currentStep: "pipeline",
        skippedSteps: ["repository"],
        status: "in_progress",
      }),
    );

    expect(items.map((item) => [item.id, item.displayState])).toEqual([
      ["github", "completed"],
      ["repository", "skipped"],
      ["pipeline", "available"],
      ["linear", "available"],
      ["sandbox", "available"],
      ["runtime", "available"],
      ["verify", "available"],
    ]);
    expect(items.filter((item) => item.isActive).map((item) => item.id)).toEqual(["pipeline"]);
  });

  it("keeps skipped steps distinct after setup is marked completed", () => {
    const items = getOnboardingStepRailItems(
      onboardingState({
        status: "completed",
        currentStep: "verify",
        skippedSteps: ["linear", "runtime"],
      }),
    );
    expect(items.find((item) => item.id === "linear")?.displayState).toBe("skipped");
    expect(items.find((item) => item.id === "runtime")?.displayState).toBe("skipped");
    expect(items.find((item) => item.id === "github")?.displayState).toBe("completed");
  });

  it("continues by completing the current step and persisting the next current step", () => {
    expect(
      buildOnboardingContinuePatch(
        onboardingState({
          currentStep: "repository",
          status: "not_started",
        }),
      ),
    ).toEqual({
      completedSteps: ["repository"],
      currentStep: "pipeline",
      skippedSteps: [],
      status: "in_progress",
    });
  });

  it("marks a non-final step complete without advancing current step", () => {
    expect(
      buildOnboardingStepCompletionPatch(
        onboardingState({
          currentStep: "repository",
          skippedSteps: ["repository"],
          status: "not_started",
        }),
      ),
    ).toEqual({
      completedSteps: ["repository"],
      skippedSteps: [],
      status: "in_progress",
    });
  });

  it("does not build a stay-put completion patch for the final step", () => {
    expect(
      buildOnboardingStepCompletionPatch(onboardingState({ currentStep: "verify" })),
    ).toBeNull();
  });

  it("can advance to the next step without completing the current step", () => {
    expect(
      buildOnboardingAdvancePatch(
        onboardingState({
          currentStep: "pipeline",
          status: "in_progress",
        }),
      ),
    ).toEqual({
      currentStep: "linear",
      status: "in_progress",
    });
  });

  it("selects a repository and clears stale repository-dependent completion", () => {
    expect(
      buildOnboardingRepositorySelectionPatch(
        onboardingState({
          completedSteps: ["github", "repository", "pipeline", "runtime", "verify"],
          selectedGithubRepositoryId: "repo-old",
          skippedSteps: ["linear", "runtime"],
          status: "completed",
        }),
        "repo-new",
      ),
    ).toEqual({
      completedSteps: ["github", "pipeline"],
      selectedGithubRepositoryId: "repo-new",
      skippedSteps: ["linear"],
      status: "in_progress",
    });
  });

  it("does not build a repository selection patch when the selected repo is unchanged", () => {
    expect(
      buildOnboardingRepositorySelectionPatch(
        onboardingState({ selectedGithubRepositoryId: "repo-1" }),
        "repo-1",
      ),
    ).toBeNull();
  });

  it("persists a fallback-equivalent repository selection without clearing progress", () => {
    expect(
      buildOnboardingRepositorySelectionPatch(
        onboardingState({
          completedSteps: ["github", "repository", "pipeline", "runtime", "verify"],
          selectedGithubRepositoryId: null,
          skippedSteps: ["linear"],
          status: "completed",
        }),
        "repo-1",
        "repo-1",
      ),
    ).toEqual({
      selectedGithubRepositoryId: "repo-1",
    });
  });

  it("clears the skipped mark when a previously skipped step is completed", () => {
    expect(
      buildOnboardingContinuePatch(
        onboardingState({
          currentStep: "linear",
          skippedSteps: ["linear"],
          status: "in_progress",
        }),
      ),
    ).toEqual({
      completedSteps: ["linear"],
      currentStep: "sandbox",
      skippedSteps: [],
      status: "in_progress",
    });
  });

  it("completes onboarding from the verify step", () => {
    expect(
      buildOnboardingContinuePatch(
        onboardingState({
          completedSteps: ["github", "repository", "pipeline", "linear", "sandbox", "runtime"],
          currentStep: "verify",
          status: "in_progress",
        }),
      ),
    ).toEqual({
      completedSteps: [
        "github",
        "repository",
        "pipeline",
        "linear",
        "sandbox",
        "runtime",
        "verify",
      ],
      currentStep: "verify",
      skippedSteps: [],
      status: "completed",
    });
  });

  it("only skips locally allowlisted placeholder steps", () => {
    expect(buildOnboardingSkipPatch(onboardingState({ currentStep: "pipeline" }))).toBeNull();
    expect(buildOnboardingSkipPatch(onboardingState({ currentStep: "linear" }))).toEqual({
      completedSteps: [],
      currentStep: "sandbox",
      skippedSteps: ["linear"],
      status: "in_progress",
    });
  });

  it("clears the completed mark when a completed placeholder step is skipped again", () => {
    expect(
      buildOnboardingSkipPatch(
        onboardingState({
          completedSteps: ["github", "repository", "pipeline", "linear"],
          currentStep: "linear",
          status: "in_progress",
        }),
      ),
    ).toEqual({
      completedSteps: ["github", "repository", "pipeline"],
      currentStep: "sandbox",
      skippedSteps: ["linear"],
      status: "in_progress",
    });
  });

  it("allows rail navigation to any setup step before completion", () => {
    const state = onboardingState({
      currentStep: "runtime",
      skippedSteps: ["linear"],
      status: "in_progress",
    });

    expect(buildOnboardingRailNavigationPatch(state, "pipeline")).toEqual({
      currentStep: "pipeline",
      status: "in_progress",
    });
    expect(buildOnboardingRailNavigationPatch(state, "linear")).toEqual({
      currentStep: "linear",
      status: "in_progress",
    });
    expect(buildOnboardingRailNavigationPatch(state, "verify")).toEqual({
      currentStep: "verify",
      status: "in_progress",
    });
  });

  it("does not persist rail navigation after onboarding is completed", () => {
    const state = onboardingState({
      completedSteps: [
        "github",
        "repository",
        "pipeline",
        "linear",
        "sandbox",
        "runtime",
        "verify",
      ],
      currentStep: "verify",
      status: "completed",
    });

    expect(buildOnboardingRailNavigationPatch(state, "pipeline")).toBeNull();
  });

  it("builds exit patches and hides resume after completion", () => {
    expect(buildOnboardingExitPatch(onboardingState({ status: "in_progress" }))).toEqual({
      status: "dismissed",
    });
    expect(buildOnboardingExitPatch(onboardingState({ status: "completed" }))).toBeNull();
    expect(shouldShowOnboardingResumeCta(onboardingState({ status: "dismissed" }))).toBe(true);
    expect(shouldShowOnboardingResumeCta(onboardingState({ status: "completed" }))).toBe(false);
    expect(shouldShowOnboardingResumeCta(null)).toBe(false);
  });

  it("names one setup action for operators and members until setup completes", () => {
    for (const status of ["not_started", "in_progress", "dismissed"] as const) {
      expect(onboardingSetupAction(onboardingState({ status }), true)).toEqual({
        label: "Resume setup",
        reason: "Finish workspace setup to start a session.",
      });
      expect(onboardingSetupAction(onboardingState({ status }), false)).toEqual({
        label: "View setup",
        reason: "Ask a workspace owner or admin to finish setup.",
      });
    }
    expect(onboardingSetupAction(onboardingState({ status: "completed" }), true)).toBeNull();
    expect(onboardingSetupAction(null, true)).toBeNull();
  });

  it("maps a missing onboarding row to setup-required resume state", () => {
    expect(mapOnboardingResumeState(null)).toEqual({
      currentStep: "github",
      status: "not_started",
    });
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { onboardingData } from "@/features/onboarding/fixtures";
import { getOnboardingStepRailItems, mapOnboardingResumeState } from "@/features/onboarding/flow";
import { onboardingSetupAction } from "@/features/onboarding/resume";
import {
  WORKSPACE_ONBOARDING_STEPS,
  workspaceOnboardingStatusSchema,
  type WorkspaceOnboardingState,
} from "@/lib/onboarding/contracts";

const steps = [...WORKSPACE_ONBOARDING_STEPS];
/** Any stored progress; the two lists are drawn separately, so they often overlap. */
const progress = fc.record({
  completedSteps: fc.subarray(steps),
  currentStep: fc.constantFrom(...steps),
  skippedSteps: fc.subarray(steps),
  status: fc.constantFrom(...workspaceOnboardingStatusSchema.options),
});

function rail(onboarding: Partial<WorkspaceOnboardingState>) {
  return getOnboardingStepRailItems(onboardingData({ onboarding }).onboarding);
}

describe("onboardingSetupAction", () => {
  // Fix: e5eeab5c (#89)
  it("setup is offered to every role until it is completed, also in a workspace without an onboarding row", () => {
    const statuses = [null, ...workspaceOnboardingStatusSchema.options];
    for (const status of statuses) {
      for (const current_step of steps) {
        for (const canManage of [true, false]) {
          const row = status && { current_step, status };
          const action = onboardingSetupAction(mapOnboardingResumeState(row), canManage);
          expect(action?.label ?? "nothing", JSON.stringify({ canManage, row })).toBe(
            status === "completed" ? "nothing" : canManage ? "Resume setup" : "View setup",
          );
        }
      }
    }
  });
});

describe("getOnboardingStepRailItems", () => {
  // Fix: ae4acf3a (#416)
  it("a step the person skipped is always shown as Skipped, even when it is also recorded as completed or setup has finished", () => {
    fc.assert(
      fc.property(progress, (onboarding) => {
        const shown = rail(onboarding).filter((item) => item.displayState === "skipped");
        expect(shown.map(({ id }) => id)).toEqual(onboarding.skippedSteps);
      }),
    );
  });

  // Fix: 50ec0152 (#442)
  it("selecting a step never changes whether that step or any other shows as completed, skipped or open", () => {
    fc.assert(
      fc.property(progress, (onboarding) => {
        const states = steps.map((currentStep) => {
          const items = rail({ ...onboarding, currentStep });
          expect(items.filter(({ isActive }) => isActive).map(({ id }) => id)).toEqual([
            currentStep,
          ]);
          return items.map(({ displayState, id }) => `${id}: ${displayState}`);
        });
        for (const state of states) expect(state).toEqual(states[0]);
      }),
    );
  });
});

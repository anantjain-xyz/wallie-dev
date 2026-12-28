import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { onboardingData } from "@/features/onboarding/fixtures";
import { getOnboardingStepRailItems } from "@/features/onboarding/flow";
import type { WorkspaceOnboardingState } from "@/lib/onboarding/contracts";

import { nextPreloadableStep } from "./active-step";
import { StepLoading } from "./step-loading";

function onboarding(overrides: Partial<WorkspaceOnboardingState>) {
  return onboardingData({ onboarding: { completedSteps: [], ...overrides } }).onboarding;
}

describe("deferred onboarding steps", () => {
  it("preloads the next step without loading skipped steps", () => {
    const items = getOnboardingStepRailItems(
      onboarding({ currentStep: "pipeline", skippedSteps: ["linear"] }),
    );

    expect(nextPreloadableStep("pipeline", items)).toBe("sandbox");
  });

  it("does not preload after the final valid step", () => {
    expect(
      nextPreloadableStep(
        "verify",
        getOnboardingStepRailItems(onboarding({ currentStep: "verify" })),
      ),
    ).toBeNull();
  });

  it("announces loading on a borderless surface", () => {
    const github = renderToStaticMarkup(createElement(StepLoading, { step: "github" }));

    expect(github).toContain('aria-label="Loading setup step…"');
    expect(github).toContain('role="status"');
    expect(github).not.toContain("border");
  });
});

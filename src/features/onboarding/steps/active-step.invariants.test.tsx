import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { onboardingData } from "@/features/onboarding/fixtures";
import { getOnboardingStepRailItems, mapOnboardingResumeState } from "@/features/onboarding/flow";
import { WORKSPACE_ONBOARDING_STEPS } from "@/lib/onboarding/contracts";

import { ActiveOnboardingStep } from "./active-step";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/northwind/onboarding",
  useRouter: () => ({ push: () => {}, refresh: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

/** The step placeholder in the first server render, or null when the step itself is there. */
function firstRender(step: (typeof WORKSPACE_ONBOARDING_STEPS)[number]) {
  const data = onboardingData({ onboarding: { completedSteps: [], currentStep: step } });
  const html = renderToStaticMarkup(
    <ActiveOnboardingStep
      data={data}
      isSaving={false}
      items={getOnboardingStepRailItems(data.onboarding)}
      onCompleteStep={async () => true}
      onDataChange={() => {}}
      onRefresh={async () => true}
      onRepositoryOnboardingChange={() => {}}
      onRepositorySetupMessage={() => {}}
      onSelectGithubRepository={async () => true}
      onSelectStep={() => {}}
      step={step}
    />,
  );
  return { html, placeholder: /data-step-loading="(\w+)"/u.exec(html)?.[1] ?? null };
}

describe("first render of a setup step", () => {
  // Fix: fc095b40 (#1240)
  it("contains the step a new workspace opens, and for every other step only that step's own labelled placeholder", () => {
    const first = mapOnboardingResumeState(null)!.currentStep;
    for (const step of WORKSPACE_ONBOARDING_STEPS) {
      const { html, placeholder } = firstRender(step);
      expect(placeholder, step).toBe(step === first ? null : step);
      expect(html.includes('aria-label="Loading setup step…"'), step).toBe(step !== first);
      if (step === first) expect(html).toContain("GitHub");
    }
  });
});

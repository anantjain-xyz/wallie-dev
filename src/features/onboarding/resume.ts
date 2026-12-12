import type { WorkspaceOnboardingState } from "@/lib/onboarding/contracts";

export type OnboardingResumeState = Pick<WorkspaceOnboardingState, "currentStep" | "status">;

export function shouldShowOnboardingResumeCta(onboarding: OnboardingResumeState | null) {
  return Boolean(onboarding && onboarding.status !== "completed");
}

export type OnboardingSetupAction = {
  label: "Resume setup" | "View setup";
  /** Why sessions can't start yet; the disabled-creation reason everywhere. */
  reason: string;
};

/**
 * The one setup action every surface offers while workspace setup is
 * incomplete: operators resume it, members can only look and ask an admin.
 * `null` once setup is complete (or there is no onboarding row to resume).
 */
export function onboardingSetupAction(
  onboarding: OnboardingResumeState | null,
  canManage: boolean,
): OnboardingSetupAction | null {
  if (!shouldShowOnboardingResumeCta(onboarding)) return null;
  return canManage
    ? { label: "Resume setup", reason: "Finish workspace setup to start a session." }
    : { label: "View setup", reason: "Ask a workspace owner or admin to finish setup." };
}

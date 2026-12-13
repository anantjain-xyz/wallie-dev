import { canSkipOnboardingStep } from "@/features/onboarding/flow";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";

/**
 * What a setup step tells the shared footer. Steps report this through
 * `onStepActionStateChange` instead of rendering their own Skip or Continue.
 */
export type OnboardingStepActionState = {
  /** Why Continue can't be used yet, shown next to the disabled button; null when it can. */
  continueBlockedReason: string | null;
  /** Replaces the "Continue" label, for example "Save and continue". */
  continueLabel?: string;
  /**
   * The step's own controls complete and advance it, so the footer shows no Continue.
   * Only the Pipeline step's first-run keep/save flow uses this until it moves into the footer.
   */
  continueInStep?: boolean;
  /**
   * Runs when Continue is pressed, before the footer advances; resolve false to stay on
   * the step. A step that saves here owns its draft, so the discard prompt is skipped.
   */
  onBeforeContinue?: () => Promise<boolean>;
  /** False hides Skip on a step that setup otherwise lets people skip. */
  skippable?: boolean;
  skipLabel?: string;
};

export type KeyedOnboardingStepActionState = OnboardingStepActionState & {
  step: WorkspaceOnboardingStep;
};

/**
 * Applies a report from `step`. A step clears its report with null as it unmounts; that
 * only removes the same step's report, so it cannot wipe the next step's fresh report.
 */
export function applyStepActionStateReport(
  current: KeyedOnboardingStepActionState | null,
  step: WorkspaceOnboardingStep,
  state: OnboardingStepActionState | null,
): KeyedOnboardingStepActionState | null {
  if (!state) return current?.step === step ? null : current;
  return { ...state, step };
}

export type StepFooterInput = {
  activeStep: WorkspaceOnboardingStep;
  canGoBack: boolean;
  canManage: boolean;
  /** A save, navigation or step action is in flight. */
  navigationDisabled: boolean;
  onboardingCompleted: boolean;
  report: KeyedOnboardingStepActionState | null;
  savingAction: string | null;
};

export type StepFooterButton = { disabled: boolean; pending: boolean };

export type StepFooterState =
  | { kind: "hidden" }
  /**
   * Setup finished: revisiting a step offers the verification review and the sessions board,
   * plus Save when the step saves its edits through `onBeforeContinue`.
   */
  | {
      disabled: boolean;
      kind: "completed";
      save: (StepFooterButton & { blockedReason: string | null }) | null;
    }
  | {
      back: StepFooterButton | null;
      continue:
        | (StepFooterButton & {
            /** Shown next to Continue and linked to it while it can't be used. */
            blockedReason: string | null;
            label: string;
          })
        | null;
      kind: "steps";
      skip: (StepFooterButton & { label: string }) | null;
    };

export const CONTINUE_LABEL = "Continue";
export const SAVE_CHANGES_LABEL = "Save changes";
export const SKIP_LABEL = "Skip";

export function resolveStepFooterState({
  activeStep,
  canGoBack,
  canManage,
  navigationDisabled,
  onboardingCompleted,
  report,
  savingAction,
}: StepFooterInput): StepFooterState {
  // A report from another step is stale: the active step has not reported yet.
  const state = report?.step === activeStep ? report : null;
  if (onboardingCompleted) {
    // On Verify, the step's own actions already lead back to sessions.
    if (activeStep === "verify") return { kind: "hidden" };
    // A step that saves through Continue still needs a way to save once setup is done.
    const blockedReason = state?.continueBlockedReason ?? null;
    return {
      disabled: navigationDisabled,
      kind: "completed",
      save:
        canManage && state?.onBeforeContinue
          ? {
              blockedReason,
              disabled: navigationDisabled || blockedReason !== null,
              pending: savingAction === "save",
            }
          : null,
    };
  }
  if (!canManage) return { kind: "hidden" };

  const back = canGoBack
    ? { disabled: navigationDisabled, pending: savingAction === "back" }
    : null;
  const skip =
    canSkipOnboardingStep(activeStep) && state?.skippable !== false
      ? {
          disabled: navigationDisabled,
          label: state?.skipLabel ?? SKIP_LABEL,
          pending: savingAction === "skip",
        }
      : null;

  // Verify's own check and finish actions are its primary actions.
  if (activeStep === "verify" || state?.continueInStep) {
    return { back, continue: null, kind: "steps", skip };
  }

  const blockedReason = state?.continueBlockedReason ?? null;
  return {
    back,
    continue: {
      blockedReason,
      // Until the step reports, Continue waits rather than skipping the step's own checks.
      disabled: navigationDisabled || !state || blockedReason !== null,
      label: state?.continueLabel ?? CONTINUE_LABEL,
      pending: savingAction === "continue",
    },
    kind: "steps",
    skip,
  };
}

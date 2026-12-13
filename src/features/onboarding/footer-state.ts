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
   * Makes Continue the step's own primary action, such as Verify's "Verify setup": pressing it
   * runs this instead of advancing. The step decides what happens next.
   */
  continueAction?: () => void;
  /**
   * Makes Continue submit the step's form with this id instead of advancing, so the form's
   * submit handler stays the one code path for that action.
   */
  continueForm?: string;
  /** The step's own Continue action is in flight: Continue shows this label and waits. */
  continuePendingLabel?: string;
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

export type StepFooterContinue = StepFooterButton & {
  /** Shown next to Continue and linked to it while it can't be used. */
  blockedReason: string | null;
  /** Continue submits this form instead of calling the footer's continue handler. */
  form: string | null;
  label: string;
  pendingLabel: string;
};

export type StepFooterState =
  | { kind: "hidden" }
  /**
   * Setup finished: revisiting a step offers the verification review and the sessions board,
   * plus the step's own primary action when it reports one, or Save when the step saves its
   * edits through `onBeforeContinue`.
   */
  | {
      action: StepFooterContinue | null;
      disabled: boolean;
      kind: "completed";
      /** False on the Verify step, which is the review. */
      review: boolean;
    }
  | {
      back: StepFooterButton | null;
      continue: StepFooterContinue | null;
      kind: "steps";
      skip: (StepFooterButton & { label: string }) | null;
    };

export const CONTINUE_LABEL = "Continue";
export const CONTINUE_PENDING_LABEL = "Saving…";
/** Once setup has finished, a step that saves through Continue saves and stays. */
export const SAVE_CHANGES_LABEL = "Save changes";
export const SKIP_LABEL = "Skip";

function hasOwnContinueAction(state: OnboardingStepActionState | null) {
  return state?.continueAction !== undefined || state?.continueForm !== undefined;
}

function resolveContinue(
  state: OnboardingStepActionState | null,
  navigationDisabled: boolean,
  savingAction: string | null,
): StepFooterContinue {
  const blockedReason = state?.continueBlockedReason ?? null;
  const stepPending = state?.continuePendingLabel;
  return {
    blockedReason,
    // Until the step reports, Continue waits rather than skipping the step's own checks.
    disabled: navigationDisabled || !state || blockedReason !== null || stepPending !== undefined,
    form: state?.continueForm ?? null,
    label: state?.continueLabel ?? CONTINUE_LABEL,
    pending: stepPending !== undefined || savingAction === "continue",
    pendingLabel: stepPending ?? CONTINUE_PENDING_LABEL,
  };
}

/**
 * The completed footer's primary action: the step's own action, or Save for a step that
 * saves its edits through `onBeforeContinue`, so a finished step's edits can still be saved.
 */
function resolveCompletedAction(
  state: OnboardingStepActionState | null,
  navigationDisabled: boolean,
  savingAction: string | null,
): StepFooterContinue | null {
  if (hasOwnContinueAction(state)) return resolveContinue(state, navigationDisabled, savingAction);
  if (!state?.onBeforeContinue) return null;
  return { ...resolveContinue(state, navigationDisabled, savingAction), label: SAVE_CHANGES_LABEL };
}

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
    return {
      action: canManage ? resolveCompletedAction(state, navigationDisabled, savingAction) : null,
      disabled: navigationDisabled,
      kind: "completed",
      review: activeStep !== "verify",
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

  return {
    back,
    continue: resolveContinue(state, navigationDisabled, savingAction),
    kind: "steps",
    skip,
  };
}

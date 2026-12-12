"use client";

import { useLayoutEffect } from "react";

import type { OnboardingStepDraftState } from "@/features/onboarding/steps/types";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";

type ReportStepDraft = ((state: OnboardingStepDraftState) => void) | undefined;

export type KeyedOnboardingStepDraft = OnboardingStepDraftState & {
  step: WorkspaceOnboardingStep;
};

const CLEAN_STEP_DRAFT: OnboardingStepDraftState = { dirty: false, pending: false };

/**
 * Applies a draft report from `step`. A clean report only replaces the draft of the same
 * step, so a step clearing its draft as it unmounts cannot wipe the draft that the next
 * step has already reported (layout-effect reports can land before passive cleanups).
 */
export function applyStepDraftReport(
  current: KeyedOnboardingStepDraft | null,
  step: WorkspaceOnboardingStep,
  draft: OnboardingStepDraftState,
): KeyedOnboardingStepDraft | null {
  const clean = !draft.dirty && !draft.pending;
  if (clean && current && current.step !== step) return current;
  return { ...draft, step };
}

/**
 * Clears the step's reported draft when the reporter unmounts (or the callback changes),
 * so a step that unmounts mid-save cannot leave navigation disabled. Layout effects keep
 * the report in place before the browser paints the footer.
 */
export function useClearStepDraftOnUnmount(onDraftStateChange: ReportStepDraft) {
  useLayoutEffect(() => {
    if (!onDraftStateChange) return;
    return () => onDraftStateChange(CLEAN_STEP_DRAFT);
  }, [onDraftStateChange]);
}

/** Reports a step's draft state on change and clears it on unmount. */
export function useReportStepDraft(
  onDraftStateChange: ReportStepDraft,
  { dirty, pending }: OnboardingStepDraftState,
) {
  useClearStepDraftOnUnmount(onDraftStateChange);
  useLayoutEffect(() => {
    onDraftStateChange?.({ dirty, pending });
  }, [dirty, onDraftStateChange, pending]);
}

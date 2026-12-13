"use client";

import { useCallback, useLayoutEffect, useRef } from "react";

import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";

type ReportStepActionState = ((state: OnboardingStepActionState | null) => void) | undefined;

/**
 * Reports a step's footer state on change and clears it on unmount. Layout effects keep
 * the footer in step with the step before the browser paints. `onBeforeContinue` is
 * reported through a stable wrapper, so a step may pass a fresh closure every render.
 */
export function useReportStepActionState(
  onStepActionStateChange: ReportStepActionState,
  {
    continueBlockedReason,
    continueInStep,
    continueLabel,
    onBeforeContinue,
    skipLabel,
    skippable,
  }: OnboardingStepActionState,
) {
  const beforeContinueRef = useRef(onBeforeContinue);
  useLayoutEffect(() => {
    beforeContinueRef.current = onBeforeContinue;
  });
  const hasBeforeContinue = onBeforeContinue !== undefined;
  const beforeContinue = useCallback(
    () => beforeContinueRef.current?.() ?? Promise.resolve(true),
    [],
  );

  useLayoutEffect(() => {
    if (!onStepActionStateChange) return;
    return () => onStepActionStateChange(null);
  }, [onStepActionStateChange]);

  useLayoutEffect(() => {
    onStepActionStateChange?.({
      continueBlockedReason,
      ...(continueInStep !== undefined ? { continueInStep } : {}),
      ...(continueLabel !== undefined ? { continueLabel } : {}),
      ...(hasBeforeContinue ? { onBeforeContinue: beforeContinue } : {}),
      ...(skipLabel !== undefined ? { skipLabel } : {}),
      ...(skippable !== undefined ? { skippable } : {}),
    });
  }, [
    beforeContinue,
    continueBlockedReason,
    continueInStep,
    continueLabel,
    hasBeforeContinue,
    onStepActionStateChange,
    skipLabel,
    skippable,
  ]);
}

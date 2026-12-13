"use client";

import { useCallback, useLayoutEffect, useRef } from "react";

import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";

type ReportStepActionState = ((state: OnboardingStepActionState | null) => void) | undefined;

/**
 * Reports a step's footer state on change and clears it on unmount. Layout effects keep
 * the footer in step with the step before the browser paints. `onBeforeContinue` and
 * `continueAction` are reported through stable wrappers, so a step may pass fresh closures
 * every render.
 */
export function useReportStepActionState(
  onStepActionStateChange: ReportStepActionState,
  {
    continueAction,
    continueBlockedReason,
    continueForm,
    continueLabel,
    continuePendingLabel,
    onBeforeContinue,
    skipLabel,
    skippable,
  }: OnboardingStepActionState,
) {
  const beforeContinueRef = useRef(onBeforeContinue);
  const continueActionRef = useRef(continueAction);
  useLayoutEffect(() => {
    beforeContinueRef.current = onBeforeContinue;
    continueActionRef.current = continueAction;
  });
  const hasBeforeContinue = onBeforeContinue !== undefined;
  const hasContinueAction = continueAction !== undefined;
  const beforeContinue = useCallback(
    () => beforeContinueRef.current?.() ?? Promise.resolve(true),
    [],
  );
  const runContinueAction = useCallback(() => continueActionRef.current?.(), []);

  useLayoutEffect(() => {
    if (!onStepActionStateChange) return;
    return () => onStepActionStateChange(null);
  }, [onStepActionStateChange]);

  useLayoutEffect(() => {
    onStepActionStateChange?.({
      ...(hasContinueAction ? { continueAction: runContinueAction } : {}),
      continueBlockedReason,
      ...(continueForm !== undefined ? { continueForm } : {}),
      ...(continueLabel !== undefined ? { continueLabel } : {}),
      ...(continuePendingLabel !== undefined ? { continuePendingLabel } : {}),
      ...(hasBeforeContinue ? { onBeforeContinue: beforeContinue } : {}),
      ...(skipLabel !== undefined ? { skipLabel } : {}),
      ...(skippable !== undefined ? { skippable } : {}),
    });
  }, [
    beforeContinue,
    continueBlockedReason,
    continueForm,
    continueLabel,
    continuePendingLabel,
    hasBeforeContinue,
    hasContinueAction,
    onStepActionStateChange,
    runContinueAction,
    skipLabel,
    skippable,
  ]);
}

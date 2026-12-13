"use client";

import { OnboardingLinearStep } from "@/features/onboarding/onboarding-linear-step";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";

import { linearStepActionState } from "./action-states";
import type { OnboardingStepProps } from "./types";

export default function LinearStep({
  data,
  onCompleteStep,
  onDraftStateChange,
  onRefresh,
  onStepActionStateChange,
}: OnboardingStepProps) {
  useReportStepActionState(onStepActionStateChange, linearStepActionState(data));
  return (
    <OnboardingLinearStep
      canManage={data.canManage}
      linearKeyConfigured={data.setupHealth.linearKey.configured}
      linearRouting={data.linearRouting}
      linearSecret={data.linearSecret}
      onCompleted={onCompleteStep}
      onDraftStateChange={onDraftStateChange}
      onRefresh={onRefresh}
      pipeline={data.pipeline}
      workspaceId={data.workspace.id}
    />
  );
}

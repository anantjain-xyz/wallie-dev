"use client";

import { useState } from "react";

import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import { SandboxProviderSection } from "@/features/settings/sandbox-provider-section";
import { applySandboxSettingsToData } from "@/features/settings/settings-data-updates";
import type { FlashMessage } from "@/features/settings/settings-types";
import { InlineActionMessage } from "@/features/settings/settings-ui";

import { sandboxStepActionState } from "./action-states";

import type { OnboardingStepProps } from "./types";

export default function SandboxStep({
  data,
  isSaving,
  onDataChange,
  onDraftStateChange,
  onStepActionStateChange,
}: OnboardingStepProps) {
  useReportStepActionState(onStepActionStateChange, sandboxStepActionState(data));
  const [flash, setFlash] = useState<FlashMessage | null>(null);

  return (
    <div className="space-y-5">
      <InlineActionMessage message={flash} />

      <SandboxProviderSection
        canManage={data.canManage && !isSaving}
        onDraftStateChange={onDraftStateChange}
        onSettingsChange={(settings) =>
          onDataChange((current) => applySandboxSettingsToData(current, settings))
        }
        setFlashMessage={setFlash}
        settings={data.sandboxSettings}
        variant="onboarding"
        workspaceId={data.workspace.id}
      />
    </div>
  );
}

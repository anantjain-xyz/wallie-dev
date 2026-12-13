"use client";

import { useState } from "react";

import { deriveActiveSandboxConnectionHealth } from "@/features/onboarding/sandbox-connection-health";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import { SandboxProviderSection } from "@/features/settings/sandbox-provider-section";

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
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  return (
    <div className="space-y-5">
      {error ? (
        <div
          className="rounded-content border border-danger/20 bg-danger-soft px-3 py-2 text-[13px] text-danger"
          role="alert"
        >
          {error}
        </div>
      ) : null}
      {message ? (
        <div
          className="rounded-content border border-success/20 bg-success-soft px-3 py-2 text-[13px] text-success"
          role="status"
        >
          {message}
        </div>
      ) : null}

      <SandboxProviderSection
        canManage={data.canManage && !isSaving}
        onDraftStateChange={onDraftStateChange}
        onSettingsChange={(settings) =>
          onDataChange((current) => ({
            ...current,
            sandboxSettings: settings,
            setupHealth: {
              ...current.setupHealth,
              sandboxConnection: deriveActiveSandboxConnectionHealth(settings),
            },
          }))
        }
        setFlashMessage={(flash) => {
          setError(flash.kind === "error" ? flash.text : null);
          setMessage(flash.kind === "error" ? null : flash.text);
        }}
        settings={data.sandboxSettings}
        variant="onboarding"
        workspaceId={data.workspace.id}
      />
    </div>
  );
}

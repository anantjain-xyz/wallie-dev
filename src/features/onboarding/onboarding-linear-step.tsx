"use client";

import { useCallback, useRef, useState } from "react";

import type { OnboardingStepDraftState } from "@/features/onboarding/steps/types";
import { useClearStepDraftOnUnmount } from "@/features/onboarding/use-report-step-draft";
import type { SessionPipeline } from "@/features/sessions/types";
import { LinearKeyControls } from "@/features/settings/linear-key-controls";
import { LinearRoutingControls } from "@/features/settings/linear-routing-editor";
import type { LinearRoutingConfig } from "@/lib/linear-routing/contracts";
import type { WorkspaceSecretPreview } from "@/lib/secrets/contracts";

type OnboardingLinearStepProps = {
  canManage: boolean;
  linearKeyConfigured: boolean;
  linearRouting: LinearRoutingConfig;
  linearSecret: WorkspaceSecretPreview | null;
  onCompleted: (action: string, savedMessage?: string) => Promise<boolean>;
  onDraftStateChange?: (state: OnboardingStepDraftState) => void;
  onRefresh: (action: string) => Promise<boolean | void>;
  pipeline: SessionPipeline | null;
  workspaceId: string;
};

export function OnboardingLinearStep({
  canManage,
  linearKeyConfigured,
  linearRouting,
  linearSecret,
  onCompleted,
  onDraftStateChange,
  onRefresh,
  pipeline,
  workspaceId,
}: OnboardingLinearStepProps) {
  const [keySavedInSession, setKeySavedInSession] = useState(false);
  const [routingSavedSignature, setRoutingSavedSignature] = useState<string | null>(null);
  const [testPassed, setTestPassed] = useState(false);
  const [progressPending, setProgressPending] = useState(false);
  const keyDraft = useRef<OnboardingStepDraftState>({ dirty: false, pending: false });
  const routingDraft = useRef<OnboardingStepDraftState>({ dirty: false, pending: false });
  const completedRef = useRef(false);
  const stages = pipeline?.stages ?? [];
  const stageSignature = stages.map((stage) => stage.slug).join("\u0000");
  const keyPresent = linearKeyConfigured || Boolean(linearSecret) || keySavedInSession;
  const routingSaved = routingSavedSignature === stageSignature;

  const reportDraft = useCallback(() => {
    onDraftStateChange?.({
      dirty: keyDraft.current.dirty || routingDraft.current.dirty,
      pending: keyDraft.current.pending || routingDraft.current.pending,
    });
  }, [onDraftStateChange]);
  const reportKeyDraft = useCallback(
    (state: OnboardingStepDraftState) => {
      keyDraft.current = state;
      reportDraft();
    },
    [reportDraft],
  );
  const reportRoutingDraft = useCallback(
    (state: OnboardingStepDraftState) => {
      routingDraft.current = state;
      reportDraft();
    },
    [reportDraft],
  );
  useClearStepDraftOnUnmount(onDraftStateChange);

  async function completeIfReady(next: {
    keyPresent: boolean;
    routingSaved: boolean;
    testPassed: boolean;
  }) {
    if (completedRef.current || !next.keyPresent || !next.routingSaved || !next.testPassed) {
      return;
    }

    completedRef.current = true;
    completedRef.current = await onCompleted(
      "linear:complete",
      "Linear key tested and routing saved.",
    );
    setProgressPending(!completedRef.current);
  }

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <h3 className="text-base font-semibold">Linear API key</h3>
        <div className="max-w-[76ch]">
          {!canManage ? (
            <p className="text-[13px] text-muted">{keyPresent ? "Key saved" : "No key saved"}</p>
          ) : null}
          <LinearKeyControls
            allowDelete={false}
            allowReplace
            canManage={canManage}
            linearSecret={linearSecret}
            onDraftStateChange={reportKeyDraft}
            onSecretSaved={async () => {
              setKeySavedInSession(true);
              setTestPassed(false);
              await onRefresh("linear:key");
            }}
            onTestSucceeded={async () => {
              setTestPassed(true);
              await completeIfReady({ keyPresent: true, routingSaved, testPassed: true });
            }}
            showRoleHint={false}
            workspaceId={workspaceId}
          />
        </div>
      </div>

      <div className="space-y-3 border-t border-border pt-4">
        <h3 className="text-base font-semibold">Linear routing</h3>
        <div className="max-w-[76ch]">
          <LinearRoutingControls
            canManage={canManage}
            onDraftStateChange={reportRoutingDraft}
            onReloadOptions={() => onRefresh("linear:routing-options")}
            onSaved={async () => {
              setRoutingSavedSignature(stageSignature);
              await onRefresh("linear:routing");
              await completeIfReady({ keyPresent, routingSaved: true, testPassed });
            }}
            routing={linearRouting}
            stages={stages}
            workspaceId={workspaceId}
          />
        </div>
      </div>
      {canManage && progressPending && keyPresent && routingSaved && testPassed ? (
        <button
          className="ui-button-primary"
          onClick={() => void completeIfReady({ keyPresent, routingSaved, testPassed })}
          type="button"
        >
          Retry updating progress
        </button>
      ) : null}
    </div>
  );
}

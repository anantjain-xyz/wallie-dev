"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { OnboardingPipelineEditor } from "@/features/onboarding/onboarding-pipeline-editor";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import { stageToDraft, validatePipelineDraft } from "@/features/pipeline/editor-primitives";
import { PipelineReadView } from "@/features/pipeline/pipeline-read-view";

import { pipelineStepActionState } from "./action-states";
import type { OnboardingStepProps } from "./types";

export default function PipelineStep({
  data,
  defaultPipelineHref,
  isSaving,
  onDraftStateChange,
  onCompleteStep,
  onKeepPipeline,
  onPipelineCompleted,
  onStepActionStateChange,
}: OnboardingStepProps) {
  const [customizing, setCustomizing] = useState(false);
  useReportStepActionState(onStepActionStateChange, pipelineStepActionState(data));
  const customizeButtonRef = useRef<HTMLButtonElement>(null);
  const wasCustomizing = useRef(false);
  const { onboarding, pipeline } = data;
  const reviewed =
    onboarding.status === "completed" ||
    Boolean(onboarding.completedAt) ||
    onboarding.completedSteps.includes("pipeline");
  const useSavedPlanBuild =
    data.canManage &&
    onKeepPipeline &&
    !customizing &&
    !reviewed &&
    pipeline?.isDefault &&
    pipeline.stages.length === 2 &&
    pipeline.stages[0]?.slug === "plan" &&
    pipeline.stages[0]?.name === "Plan" &&
    pipeline.stages[1]?.slug === "build" &&
    pipeline.stages[1]?.name === "Build" &&
    validatePipelineDraft({ name: pipeline.name, stages: pipeline.stages.map(stageToDraft) }).ok;

  useEffect(() => {
    if (customizing) document.getElementById("pipeline-name")?.focus();
    // Cancel returns to the Plan → Build summary; put focus back on Customize stages.
    else if (wasCustomizing.current) customizeButtonRef.current?.focus();
    wasCustomizing.current = customizing;
  }, [customizing]);

  if (pipeline && (reviewed || !data.canManage)) {
    return (
      <div className="space-y-3">
        <PipelineReadView
          members={data.workspaceMembers}
          pipeline={pipeline}
          showName={!(data.canManage && defaultPipelineHref)}
        />
        {data.canManage && defaultPipelineHref ? (
          <Link
            className="ui-button min-h-11"
            href={`${defaultPipelineHref}#${pipeline.stages.length ? "definition-field-stages" : "factory-setup"}`}
          >
            {pipeline.stages.length ? "Open Default pipeline" : "Open Default pipeline setup"}
          </Link>
        ) : null}
      </div>
    );
  }

  if (useSavedPlanBuild) {
    return (
      <div className="space-y-4">
        {/* First run: the Keep Plan → Build button names the stages, so the pipeline name is noise. */}
        <PipelineReadView members={data.workspaceMembers} pipeline={pipeline} showName={false} />
        <div className="flex flex-wrap gap-2">
          <button
            className="ui-button-primary min-h-11"
            disabled={isSaving}
            onClick={onKeepPipeline}
            type="button"
          >
            <ActionButtonLabel idle="Keep Plan → Build" pending={isSaving} pendingLabel="Saving…" />
          </button>
          <button
            className="ui-button min-h-11"
            disabled={isSaving}
            onClick={() => setCustomizing(true)}
            ref={customizeButtonRef}
            type="button"
          >
            Customize stages
          </button>
        </div>
      </div>
    );
  }

  return (
    <OnboardingPipelineEditor
      canManage={data.canManage}
      navigationPending={isSaving}
      onCancel={customizing ? () => setCustomizing(false) : undefined}
      onCompleted={onPipelineCompleted}
      onRetryProgress={() => onCompleteStep("pipeline:save", "Pipeline saved.")}
      onDraftStateChange={onDraftStateChange}
      pipeline={data.pipeline}
      workspaceId={data.workspace.id}
      workspaceMembers={data.workspaceMembers}
    />
  );
}

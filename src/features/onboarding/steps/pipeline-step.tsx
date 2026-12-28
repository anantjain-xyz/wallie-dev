"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { OnboardingPipelineEditor } from "@/features/onboarding/onboarding-pipeline-editor";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import { stageToDraft, validatePipelineDraft } from "@/features/onboarding/pipeline-draft";
import { PipelineReadView } from "@/features/pipeline/pipeline-read-view";

import {
  pipelineContinueLabel,
  pipelineStepActionState,
  pipelineStepReviewed,
} from "./action-states";
import type { OnboardingStepProps } from "./types";

export default function PipelineStep({
  data,
  defaultPipelineHref,
  isSaving,
  onDraftStateChange,
  onPipelineSaved,
  onStepActionStateChange,
}: OnboardingStepProps) {
  const [editing, setEditing] = useState(false);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const { onboarding, pipeline } = data;
  const reviewed = pipelineStepReviewed(data);
  const keepsPlanBuild =
    !reviewed &&
    pipeline?.isDefault &&
    pipeline.stages.length === 2 &&
    pipeline.stages[0]?.slug === "plan" &&
    pipeline.stages[0]?.name === "Plan" &&
    pipeline.stages[1]?.slug === "build" &&
    pipeline.stages[1]?.name === "Build" &&
    validatePipelineDraft({
      name: pipeline.name,
      savedStages: pipeline.stages,
      stages: pipeline.stages.map(stageToDraft),
    }).ok;
  const view =
    pipeline && !data.canManage
      ? "read"
      : editing
        ? "editor"
        : pipeline && reviewed
          ? "reviewed"
          : keepsPlanBuild
            ? "plan-build"
            : "editor";
  // The open editor reports the footer's Continue itself, so it can save the draft first.
  useReportStepActionState(
    view === "editor" ? undefined : onStepActionStateChange,
    pipelineStepActionState(data),
  );

  useEffect(() => {
    if (editing) document.getElementById("pipeline-stage-0-name")?.focus();
    // Cancel returns to the stage summary; put focus back on the button that opened the editor.
    else if (wasEditing.current) editButtonRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  if (view === "editor") {
    return (
      <OnboardingPipelineEditor
        canManage={data.canManage}
        continueLabel={reviewed ? undefined : pipelineContinueLabel(pipeline)}
        navigationPending={isSaving}
        onCancel={editing ? () => setEditing(false) : undefined}
        onDraftStateChange={onDraftStateChange}
        onSaved={(saved) => onPipelineSaved?.(saved)}
        onStepActionStateChange={onStepActionStateChange}
        pipeline={pipeline}
        // The footer's Continue saves and advances; once setup is finished, it isn't there.
        saveVariant={onboarding.status === "completed" ? "primary" : "secondary"}
        workspaceId={data.workspace.id}
        workspaceMembers={data.workspaceMembers}
      />
    );
  }

  return (
    <div className="space-y-4">
      <PipelineReadView members={data.workspaceMembers} pipeline={pipeline} />
      {view === "read" ? null : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            className="ui-button min-h-11"
            disabled={isSaving}
            onClick={() => setEditing(true)}
            ref={editButtonRef}
            type="button"
          >
            {view === "plan-build" ? "Customize stages" : "Edit stages"}
          </Button>
          {/* The first run edits stages here; the factory definition only makes sense afterwards. */}
          {view === "reviewed" && defaultPipelineHref ? (
            <Link
              className="type-secondary rounded-content text-accent underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              href={`${defaultPipelineHref}#definition-field-stages`}
            >
              Edit stages in Runtime &amp; Releases
            </Link>
          ) : null}
        </div>
      )}
    </div>
  );
}

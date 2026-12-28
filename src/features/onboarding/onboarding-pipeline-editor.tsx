"use client";

import { useRef, useState } from "react";

import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { useOptionalLiveRegion } from "@/components/ui/live-region";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import {
  pipelineSaveError,
  pipelineSaveUnconfirmed,
} from "@/features/pipeline/pipeline-save-presentation";
import type { OnboardingStepActionState } from "@/features/onboarding/footer-state";
import type { OnboardingStepDraftState } from "@/features/onboarding/steps/types";
import { useReportStepActionState } from "@/features/onboarding/use-report-step-action-state";
import { useReportStepDraft } from "@/features/onboarding/use-report-step-draft";
import {
  appendDraftStage,
  fieldErrorsForStage,
  focusPipelineField,
  keepKnownApproverIds,
  moveDraftStage,
  pipelineValidationTargetId,
  removeDraftStage,
  reservedStageSlugs,
  resolveFocusAfterStageRemoval,
  serializePipelineDraft,
  stageDisplayName,
  submittedStageId,
  stageToDraft,
  unchangedOwnerApprovalReason,
  updateDraftStage,
  updateDraftStageName,
  validatePipelineDraft,
  type DraftPipelineStage,
  type PipelineDraftValidationResult,
} from "@/features/onboarding/pipeline-draft";
import {
  OperatingRulesField,
  PipelineEditorControls,
  PipelineValidationSummary,
  RemoveStageDialog,
  StageRowEditor,
} from "@/features/onboarding/pipeline-stage-editor";
import {
  PipelineTextField,
  type WorkspaceMemberSummary,
} from "@/features/pipeline/editor-primitives";
import type { PipelineConfiguration } from "@/features/sessions/types";
import { notifySessionRepositoriesChanged } from "@/features/sessions/session-repository-cache-events";

type OnboardingPipelineEditorProps = {
  canManage: boolean;
  /** The footer's Continue label while nothing is edited, for example "Continue with Plan → Build". */
  continueLabel?: string;
  navigationPending?: boolean;
  /** Leaves the editor (after any discard confirmation). Without it, Cancel only discards edits. */
  onCancel?: () => void;
  onDraftStateChange?: (state: OnboardingStepDraftState) => void;
  /** Receives the saved pipeline. Saving doesn't complete the step; the footer's Continue does. */
  onSaved: (pipeline: PipelineConfiguration) => void;
  /** Reports the footer's Continue: "Save and continue" saves the draft before setup advances. */
  onStepActionStateChange?: (state: OnboardingStepActionState | null) => void;
  pipeline: PipelineConfiguration | null;
  /** "secondary" when the footer's Continue is the primary action. */
  saveVariant?: "primary" | "secondary";
  workspaceId: string;
  workspaceMembers: WorkspaceMemberSummary[];
};

export function OnboardingPipelineEditor({
  canManage,
  continueLabel,
  navigationPending,
  onCancel,
  onDraftStateChange,
  onSaved,
  onStepActionStateChange,
  pipeline,
  saveVariant,
  workspaceId,
  workspaceMembers,
}: OnboardingPipelineEditorProps) {
  const { announce } = useOptionalLiveRegion();
  const [name, setName] = useState(pipeline?.name ?? "Default");
  const [operatingRules, setOperatingRules] = useState(pipeline?.operatingRulesMd ?? "");
  const [stages, setStages] = useState<DraftPipelineStage[]>(() =>
    keepKnownApproverIds(pipeline?.stages.map(stageToDraft) ?? [], workspaceMembers),
  );
  const [hasAttemptedSave, setHasAttemptedSave] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [removeIndex, setRemoveIndex] = useState<number | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const removeFocusRef = useRef<HTMLElement | null>(null);
  const cancelFocusRef = useRef<HTMLElement | null>(null);
  const savedStages = pipeline?.stages ?? [];
  const validation: PipelineDraftValidationResult = hasAttemptedSave
    ? validatePipelineDraft({ name, savedStages, stages })
    : { ok: true };
  const removeStage = removeIndex === null ? null : stages[removeIndex];
  const nameError = validation.ok
    ? undefined
    : validation.issues.find((issue) => issue.field === "pipeline-name")?.message;
  const reservedSlugs = reservedStageSlugs(pipeline);
  const editable = canManage && !isSaving && !navigationPending;
  const dirty = Boolean(
    pipeline &&
    serializePipelineDraft({ name, operatingRules, stages }) !==
      serializePipelineDraft({
        name: pipeline.name,
        operatingRules: pipeline.operatingRulesMd ?? "",
        stages: keepKnownApproverIds(pipeline.stages.map(stageToDraft), workspaceMembers),
      }),
  );
  const unidentifiedMembers = workspaceMembers.filter(
    (member) => !member.fullName?.trim() && !member.email?.trim(),
  );

  useReportStepDraft(onDraftStateChange, { dirty, pending: isSaving });
  useReportStepActionState(onStepActionStateChange, {
    continueBlockedReason: !validation.ok
      ? "Fix the highlighted pipeline fields to continue."
      : pipeline && stages.length === 0
        ? "Add a stage to continue."
        : null,
    ...(dirty
      ? { continueLabel: "Save and continue", onBeforeContinue: savePipeline }
      : continueLabel !== undefined
        ? { continueLabel }
        : {}),
    ...(isSaving ? { continuePendingLabel: "Saving…" } : {}),
  });

  if (!pipeline) {
    return (
      <div
        className="space-y-1 rounded-content border border-danger/20 bg-danger-soft px-3 py-2 text-[13px] text-danger"
        role="alert"
      >
        <p className="font-medium">This workspace has no default pipeline.</p>
        <p>
          You can review other steps, but verification needs a default pipeline. Ask your workspace
          owner to contact Wallie support to restore it.
        </p>
      </div>
    );
  }

  function announceStagePosition(nextStages: DraftPipelineStage[], index: number) {
    const stage = nextStages[index];
    if (!stage) return;
    announce(
      `${stageDisplayName(stage, index)} moved to position ${index + 1} of ${nextStages.length}.`,
    );
  }

  function applyMove(index: number, direction: -1 | 1) {
    const next = moveDraftStage(stages, index, direction);
    if (next === stages) return;
    setStages(next);
    announceStagePosition(next, index + direction);
  }

  function handleAddStage() {
    const next = appendDraftStage(stages, reservedSlugs);
    const added = next[next.length - 1]!;
    setStages(next);
    announce(
      `Added ${stageDisplayName(added, next.length - 1)} at position ${next.length} of ${next.length}.`,
    );
  }

  function handleRemoveAt(index: number) {
    const stage = stages[index]!;
    const label = stageDisplayName(stage, index);
    setStages(removeDraftStage(stages, index));
    announce(stage.id ? `${label} will be archived when saved.` : `Discarded unsaved ${label}.`);
  }

  function discardChanges() {
    if (!pipeline) return;
    setName(pipeline.name);
    setOperatingRules(pipeline.operatingRulesMd ?? "");
    setStages(keepKnownApproverIds(pipeline.stages.map(stageToDraft), workspaceMembers));
    setHasAttemptedSave(false);
    setError(null);
  }

  function handleCancel() {
    if (dirty) {
      cancelFocusRef.current = document.activeElement as HTMLElement | null;
      setConfirmingDiscard(true);
      return;
    }
    onCancel?.();
  }

  /** Saves the draft; resolves whether it saved. */
  async function savePipeline() {
    setError(null);
    const stagesToSave = keepKnownApproverIds(stages, workspaceMembers);
    const nextValidation = validatePipelineDraft({ name, savedStages, stages: stagesToSave });
    if (!nextValidation.ok) {
      setHasAttemptedSave(true);
      setStages(stagesToSave);
      const targetId = pipelineValidationTargetId(nextValidation.issues[0]!);
      if (targetId) {
        window.setTimeout(() => focusPipelineField(targetId), 0);
      }
      return false;
    }

    setHasAttemptedSave(false);
    setStages(stagesToSave);
    setIsSaving(true);
    try {
      const response = await fetch(`/api/workspaces/${workspaceId}/pipeline`, {
        body: JSON.stringify({
          name,
          operatingRulesMd: operatingRules,
          stages: stagesToSave.map((stage) => ({ ...stage, id: submittedStageId(stage) })),
        }),
        headers: { "Content-Type": "application/json" },
        method: "PUT",
      });

      if (!response.ok) {
        setError(pipelineSaveError(response.status, await response.json().catch(() => null)));
        return false;
      }

      const { pipeline: saved } = (await response.json()) as { pipeline: PipelineConfiguration };
      if (!saved?.id || !Array.isArray(saved.stages)) throw new Error("Missing saved pipeline");
      notifySessionRepositoriesChanged(workspaceId);
      setName(saved.name);
      setOperatingRules(saved.operatingRulesMd ?? "");
      setStages(keepKnownApproverIds(saved.stages.map(stageToDraft), workspaceMembers));
      onSaved(saved);
      return true;
    } catch {
      setError(pipelineSaveUnconfirmed);
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <PipelineValidationSummary validation={validation} />
      <InlineActionMessage message={error ? { kind: "error", text: error } : null} />

      {/* Setup edits the one default pipeline, so its name only shows when it needs fixing. */}
      {nameError ? (
        <div className="max-w-sm">
          <PipelineTextField
            description="Identifies this pipeline throughout the workspace."
            disabled={!editable}
            error={nameError}
            id="pipeline-name"
            label="Pipeline name"
            maxLength={80}
            onChange={setName}
            placeholder="Default"
            value={name}
          />
        </div>
      ) : null}

      <OperatingRulesField
        canManage={editable}
        onChange={setOperatingRules}
        value={operatingRules}
      />

      {unidentifiedMembers.length ? (
        <p className="text-xs leading-5 text-muted">
          Some members can’t be identified. Existing approver assignments are kept as “Member
          details unavailable”. Ask those members to complete their profile before assigning them to
          new stages.
        </p>
      ) : null}
      <ol className="space-y-3">
        {stages.map((stage, index) => (
          <StageRowEditor
            key={stage.key}
            approverOptions={workspaceMembers.flatMap((member) => {
              const name = member.fullName?.trim();
              const email = member.email?.trim();
              if (!name && !email && !stage.approverMemberIds.includes(member.id)) return [];
              return [
                {
                  description: member.role,
                  label:
                    name && email && name !== email
                      ? `${name} · ${email}`
                      : name || email || "Member details unavailable",
                  value: member.id,
                },
              ];
            })}
            canManage={editable}
            errors={fieldErrorsForStage(validation, index)}
            index={index}
            isFirst={index === 0}
            isLast={index === stages.length - 1}
            onChange={(patch) => setStages((current) => updateDraftStage(current, index, patch))}
            onChangeName={(nextName) =>
              setStages((current) => updateDraftStageName(current, index, nextName, reservedSlugs))
            }
            onMoveDown={() => applyMove(index, 1)}
            onMoveUp={() => applyMove(index, -1)}
            ownerApprovalReason={unchangedOwnerApprovalReason(stage, savedStages)}
            onRemove={() => handleRemoveAt(index)}
            onRemoveRequest={() => {
              removeFocusRef.current = document.getElementById(`pipeline-stage-${index}-remove`);
              setRemoveIndex(index);
            }}
            priorStages={stages.slice(0, index).map((prior) => ({ slug: prior.slug }))}
            stage={stage}
            totalStages={stages.length}
          />
        ))}
      </ol>

      <PipelineEditorControls
        canManage={canManage}
        disabled={isSaving || Boolean(navigationPending)}
        isSaving={isSaving}
        onAddStage={handleAddStage}
        onCancel={dirty || onCancel ? handleCancel : undefined}
        onSave={() => void savePipeline()}
        saveVariant={saveVariant}
      />
      {dirty && !isSaving ? (
        <p className="text-xs text-muted" role="status">
          Unsaved changes
        </p>
      ) : null}

      <DestructiveConfirmationDialog
        actionLabel="Discard changes"
        cancelLabel="Keep editing"
        description="Your edits to the pipeline will be lost."
        onConfirm={() => {
          setConfirmingDiscard(false);
          discardChanges();
          if (onCancel) {
            cancelFocusRef.current = null;
            onCancel();
          } else {
            // Cancel disappears once the draft is clean; keep focus in the editor.
            cancelFocusRef.current = document.getElementById("pipeline-add-stage");
          }
        }}
        onOpenChange={(open) => {
          if (!open) setConfirmingDiscard(false);
        }}
        open={confirmingDiscard}
        pending={false}
        pendingLabel="Discarding…"
        restoreFocusRef={cancelFocusRef}
        title="Discard unsaved changes?"
      />

      <RemoveStageDialog
        onConfirm={() => {
          if (removeIndex === null) return;
          const index = removeIndex;
          removeFocusRef.current = resolveFocusAfterStageRemoval(stages.length, index);
          setRemoveIndex(null);
          handleRemoveAt(index);
        }}
        onOpenChange={(open) => {
          if (!open) setRemoveIndex(null);
        }}
        open={removeIndex !== null && removeStage !== undefined}
        restoreFocusRef={removeFocusRef}
        stageLabel={
          removeStage && removeIndex !== null ? stageDisplayName(removeStage, removeIndex) : "stage"
        }
      />
    </div>
  );
}

"use client";

import { useId, useLayoutEffect, useRef, type RefObject, type TextareaHTMLAttributes } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { MultiSelectField } from "@/components/ui/multi-select-field";
import {
  focusPipelineField,
  pipelineValidationTargetId,
  stageDisplayName,
  textFieldLineSummary,
  type DraftPipelineStage,
  type PipelineDraftValidationResult,
  type StageFieldErrors,
} from "@/features/onboarding/pipeline-draft";
import {
  PipelineTextField,
  PipelineVariableHelp,
  type WorkspaceMemberSummary,
} from "@/features/pipeline/editor-primitives";

export const PIPELINE_TEXTAREA_MIN_HEIGHT_PX = 160;
export const PIPELINE_TEXTAREA_MAX_HEIGHT_PX = 640;
/** Onboarding caps prompt textareas lower; longer text scrolls inside. */
export const PIPELINE_COMPACT_TEXTAREA_MAX_HEIGHT_PX = 320;

export function pipelineTextareaSize(
  scrollHeight: number,
  minHeight = PIPELINE_TEXTAREA_MIN_HEIGHT_PX,
  maxHeight = PIPELINE_TEXTAREA_MAX_HEIGHT_PX,
): { height: number; overflowY: "auto" | "hidden" } {
  const height = Math.min(Math.max(scrollHeight, minHeight), maxHeight);
  return {
    height,
    overflowY: scrollHeight > maxHeight ? "auto" : "hidden",
  };
}

export function PipelineValidationSummary({
  validation,
}: {
  validation: PipelineDraftValidationResult;
}) {
  const headingId = useId();
  if (validation.ok) return null;

  return (
    <div
      aria-labelledby={headingId}
      className="rounded-content border border-danger/20 bg-danger-soft px-3 py-2 text-[13px] text-danger"
      role="alert"
    >
      <p className="font-semibold" id={headingId}>
        Fix {validation.issues.length === 1 ? "this field" : "these fields"} before saving
      </p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {validation.issues.map((issue, issueIndex) => {
          const targetId = pipelineValidationTargetId(issue);
          return (
            <li key={`${issue.code}-${issue.stageIndex ?? "pipeline"}-${issueIndex}`}>
              {targetId ? (
                <a
                  className="underline underline-offset-2"
                  href={`#${targetId}`}
                  onClick={(event) => {
                    event.preventDefault();
                    focusPipelineField(targetId);
                  }}
                >
                  {issue.message}
                </a>
              ) : (
                issue.message
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function AutoSizeTextarea({
  className,
  maxHeight = PIPELINE_TEXTAREA_MAX_HEIGHT_PX,
  value,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { maxHeight?: number; value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;

    function syncSize() {
      if (!el) return;
      el.style.height = "auto";
      const { height, overflowY } = pipelineTextareaSize(
        el.scrollHeight,
        PIPELINE_TEXTAREA_MIN_HEIGHT_PX,
        maxHeight,
      );
      el.style.height = `${height}px`;
      el.style.overflowY = overflowY;
    }

    syncSize();
    // A textarea inside a closed disclosure has no layout; measure again when it opens.
    const details = el.closest("details");
    details?.addEventListener("toggle", syncSize);
    window.addEventListener("resize", syncSize);
    return () => {
      details?.removeEventListener("toggle", syncSize);
      window.removeEventListener("resize", syncSize);
    };
  }, [maxHeight, value]);

  return (
    <textarea
      {...props}
      className={`min-h-[160px] max-h-[640px] resize-none ${className ?? ""}`}
      ref={ref}
      style={{
        maxHeight,
        minHeight: PIPELINE_TEXTAREA_MIN_HEIGHT_PX,
      }}
      value={value}
    />
  );
}

/** The pipeline's shared rules, collapsed behind a disclosure with a capped textarea. */
export function OperatingRulesField({
  canManage,
  onChange,
  value,
}: {
  canManage: boolean;
  onChange: (value: string) => void;
  value: string;
}) {
  const fieldId = useId();
  const descriptionId = `${fieldId}-description`;
  const labelId = `${fieldId}-label`;
  const field = (
    <>
      <AutoSizeTextarea
        aria-describedby={descriptionId}
        aria-labelledby={labelId}
        className="ui-textarea font-mono text-xs"
        disabled={!canManage}
        id={fieldId}
        maxHeight={PIPELINE_COMPACT_TEXTAREA_MAX_HEIGHT_PX}
        maxLength={20000}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Shared rules prepended to every stage prompt. Use {{session.title}} etc."
        value={value}
      />
      <p className="type-annotation text-muted" id={descriptionId}>
        Prepended to every stage prompt in this pipeline — cross-cutting rules like autonomy, git
        safety, cleanup, and honest reporting.
      </p>
    </>
  );
  return (
    <Disclosure
      bodyClassName="space-y-1.5 pt-1"
      meta={textFieldLineSummary(value)}
      summary={<span id={labelId}>Operating rules</span>}
    >
      {field}
    </Disclosure>
  );
}

/**
 * One stage of the onboarding pipeline editor. The prompt sits behind a
 * disclosure that starts open while it is empty or invalid. Below `sm` the
 * move and remove buttons share a row with the stage number, so the Name field
 * gets the full width.
 */
export function StageRowEditor({
  canManage,
  errors = {},
  index,
  isFirst,
  isLast,
  onChangeName,
  onChange,
  onMoveDown,
  onMoveUp,
  onRemove,
  onRemoveRequest,
  priorStages,
  stage,
  totalStages,
  workspaceMembers,
}: {
  canManage: boolean;
  errors?: StageFieldErrors;
  index: number;
  isFirst: boolean;
  isLast: boolean;
  onChange: (patch: Partial<DraftPipelineStage>) => void;
  onChangeName: (name: string) => void;
  onMoveDown: () => void;
  onMoveUp: () => void;
  onRemove: () => void;
  onRemoveRequest: () => void;
  priorStages: readonly { slug: string }[];
  stage: DraftPipelineStage;
  totalStages: number;
  workspaceMembers: WorkspaceMemberSummary[];
}) {
  const fieldPrefix = `pipeline-stage-${index}`;
  const displayName = stageDisplayName(stage, index);
  const positionLabel = `position ${index + 1} of ${totalStages}`;
  const approvalPolicyName = `${fieldPrefix}-approval-policy`;
  const approverPreview =
    stage.approverMemberIds.length === 0
      ? "Select at least one approver"
      : `${stage.approverMemberIds.length} member${stage.approverMemberIds.length === 1 ? "" : "s"}`;
  const unnamedMembers = workspaceMembers.filter(
    (member) => !member.fullName?.trim() && !member.email?.trim(),
  );
  const unnamedApprovers = unnamedMembers.flatMap(({ id }, index) =>
    stage.approverMemberIds.includes(id) ? [{ id, label: `Unnamed member ${index + 1}` }] : [],
  );
  const approverOptions = workspaceMembers.flatMap((member) => {
    const name = member.fullName?.trim();
    const email = member.email?.trim();
    const label = name || email || unnamedApprovers.find(({ id }) => id === member.id)?.label;
    if (!label) return [];
    const needsEmail =
      name &&
      email &&
      workspaceMembers.some((other) => other.id !== member.id && other.fullName?.trim() === name);
    return [
      {
        description: needsEmail ? `${email} · ${member.role}` : member.role,
        label,
        value: member.id,
      },
    ];
  });

  const promptField = (
    <>
      <AutoSizeTextarea
        aria-describedby={`${fieldPrefix}-prompt-description${errors.prompt ? ` ${fieldPrefix}-prompt-error` : ""}`}
        aria-invalid={errors.prompt ? true : undefined}
        aria-labelledby={`${fieldPrefix}-prompt-label`}
        className={`ui-textarea font-mono text-xs ${errors.prompt ? "border-danger" : ""}`}
        disabled={!canManage}
        id={`${fieldPrefix}-prompt`}
        maxHeight={PIPELINE_COMPACT_TEXTAREA_MAX_HEIGHT_PX}
        maxLength={20000}
        onChange={(event) => onChange({ promptTemplateMd: event.target.value })}
        placeholder="The prompt to run for this stage. Use {{session.title}} etc."
        value={stage.promptTemplateMd}
      />
      <p className="type-annotation text-muted" id={`${fieldPrefix}-prompt-description`}>
        Tell the agent what to produce; template variables are listed above.
      </p>
      {errors.prompt ? (
        <p className="text-xs font-medium text-danger" id={`${fieldPrefix}-prompt-error`}>
          {errors.prompt}
        </p>
      ) : null}
    </>
  );

  return (
    <li className="rounded-content border border-border bg-sheet p-4">
      <fieldset className="min-w-0" id={fieldPrefix}>
        <legend className="sr-only">
          {displayName}, {positionLabel}
        </legend>
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-4 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
          <div
            aria-hidden="true"
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-control-muted type-annotation font-semibold text-muted ${canManage ? "self-center sm:mt-7 sm:self-start" : "mt-7"}`}
          >
            {index + 1}
          </div>
          <div
            className={
              canManage
                ? "col-span-2 row-start-2 min-w-0 sm:col-span-1 sm:col-start-2 sm:row-start-1"
                : "col-start-2 row-start-1 min-w-0 sm:col-span-2"
            }
          >
            <PipelineTextField
              description="Shown anywhere this stage appears in the pipeline."
              disabled={!canManage}
              error={errors.name}
              id={`${fieldPrefix}-name`}
              label="Name"
              maxLength={80}
              onChange={onChangeName}
              placeholder="Plan"
              value={stage.name}
            />
          </div>
          {canManage ? (
            <div className="col-start-2 row-start-1 flex shrink-0 gap-1 justify-self-end sm:col-start-3">
              <button
                type="button"
                className="ui-icon-button"
                onClick={onMoveUp}
                disabled={isFirst}
                aria-label={`Move ${displayName} up to position ${index} of ${totalStages}`}
              >
                ↑
              </button>
              <button
                type="button"
                className="ui-icon-button"
                onClick={onMoveDown}
                disabled={isLast}
                aria-label={`Move ${displayName} down to position ${index + 2} of ${totalStages}`}
              >
                ↓
              </button>
              <button
                type="button"
                className="ui-icon-button text-danger"
                id={`${fieldPrefix}-remove`}
                onClick={() => {
                  if (stage.id) onRemoveRequest();
                  else onRemove();
                }}
                aria-label={`${stage.id ? "Archive" : "Remove"} ${displayName} from ${positionLabel}`}
              >
                ×
              </button>
            </div>
          ) : null}
          <div className="col-span-2 min-w-0 space-y-4 sm:col-start-2">
            <PipelineTextField
              description="A short explanation shown in the pipeline rail."
              disabled={!canManage}
              error={errors.description}
              id={`${fieldPrefix}-description`}
              label="Description"
              maxLength={500}
              onChange={(value) => onChange({ description: value })}
              placeholder="Define the work before implementation begins"
              value={stage.description}
            />

            <Disclosure
              bodyClassName="space-y-1.5 pt-1"
              // Open while the prompt is empty (a new stage needs one) or a save attempt flagged it.
              defaultOpen={Boolean(errors.prompt) || !stage.promptTemplateMd.trim()}
              meta={textFieldLineSummary(stage.promptTemplateMd)}
              summary={<span id={`${fieldPrefix}-prompt-label`}>Prompt template</span>}
            >
              <PipelineVariableHelp priorStages={priorStages} />
              {promptField}
            </Disclosure>

            <fieldset className="space-y-3">
              <legend className="text-[13px] font-medium text-foreground">Who can approve?</legend>
              <div className="space-y-2">
                <label className="flex items-start gap-2 text-[13px] text-foreground">
                  <input
                    checked={stage.anyoneCanApprove}
                    className="mt-0.5 size-4 accent-accent"
                    disabled={!canManage}
                    name={approvalPolicyName}
                    onChange={() => onChange({ anyoneCanApprove: true })}
                    type="radio"
                    value="anyone"
                  />
                  <span>Anyone in the workspace</span>
                </label>
                <label className="flex items-start gap-2 text-[13px] text-foreground">
                  <input
                    checked={!stage.anyoneCanApprove}
                    className="mt-0.5 size-4 accent-accent"
                    disabled={!canManage}
                    name={approvalPolicyName}
                    onChange={() => onChange({ anyoneCanApprove: false })}
                    type="radio"
                    value="specific"
                  />
                  <span>Specific members</span>
                </label>
              </div>
              {!stage.anyoneCanApprove ? (
                <>
                  <MultiSelectField
                    description={
                      unnamedMembers.length > 0
                        ? "Members need a name or email before they can be added as approvers. Review unnamed members in workspace settings."
                        : "Choose who can approve this stage before the session advances."
                    }
                    disabled={!canManage}
                    emptyMessage="No human members are available."
                    error={errors.approvers}
                    id={`${fieldPrefix}-approvers`}
                    label="Approvers"
                    onValuesChange={(approverMemberIds) => onChange({ approverMemberIds })}
                    options={approverOptions}
                    summary={approverPreview}
                    values={stage.approverMemberIds}
                  />
                </>
              ) : null}
            </fieldset>
          </div>
        </div>
      </fieldset>
    </li>
  );
}

export function RemoveStageDialog({
  onConfirm,
  onOpenChange,
  open,
  restoreFocusRef,
  requiresPublish = false,
  stageLabel,
}: {
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  restoreFocusRef?: RefObject<HTMLElement | null>;
  requiresPublish?: boolean;
  stageLabel: string;
}) {
  return (
    <DestructiveConfirmationDialog
      actionLabel="Mark for archive"
      description={
        requiresPublish
          ? "After you save and publish, new sessions won’t use this stage. Existing sessions keep it. You can restore it in Settings."
          : "After you save, new sessions won’t use this stage. Existing sessions keep it. You can restore it in Settings."
      }
      onConfirm={onConfirm}
      onOpenChange={onOpenChange}
      open={open}
      pending={false}
      pendingLabel="Archiving…"
      restoreFocusRef={restoreFocusRef}
      title={`Archive ${stageLabel} when you save?`}
    />
  );
}

export function PipelineEditorControls({
  addLabel = "+ Add stage",
  canManage,
  isPending,
  onAddStage,
  onCancel,
  onSave,
  saveDisabled = false,
  saveLabel = "Save pipeline",
  saveVariant = "primary",
  savingLabel = "Saving…",
}: {
  addLabel?: string;
  canManage: boolean;
  isPending: boolean;
  onAddStage: () => void;
  /** Shows a Cancel button before Save. */
  onCancel?: () => void;
  onSave: () => void;
  saveDisabled?: boolean;
  saveLabel?: string;
  /** "secondary" where another control on the page is the primary action. */
  saveVariant?: "primary" | "secondary";
  savingLabel?: string;
}) {
  if (!canManage) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      <Button
        id="pipeline-add-stage"
        type="button"
        className="ui-button"
        disabled={isPending}
        onClick={onAddStage}
      >
        {addLabel}
      </Button>
      <div className="flex flex-wrap items-center gap-2">
        {onCancel ? (
          <Button className="ui-button" disabled={isPending} onClick={onCancel} type="button">
            Cancel
          </Button>
        ) : null}
        <Button
          type="button"
          className={saveVariant === "primary" ? "ui-button-primary" : "ui-button"}
          disabled={isPending || saveDisabled}
          onClick={onSave}
        >
          <ActionButtonLabel idle={saveLabel} pending={isPending} pendingLabel={savingLabel} />
        </Button>
      </div>
    </div>
  );
}

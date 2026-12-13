"use client";

import { useId, useLayoutEffect, useRef, type RefObject, type TextareaHTMLAttributes } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { MultiSelectField } from "@/components/ui/multi-select-field";
import type { PipelineStage } from "@/features/sessions/types";

export type WorkspaceMemberSummary = {
  avatarUrl: string | null;
  id: string;
  fullName: string | null;
  email: string | null;
  role: "owner" | "admin" | "member" | "agent";
};

export type DraftPipelineStage = {
  anyoneCanApprove: boolean;
  approverMemberIds: string[];
  description: string;
  id: string | null;
  /** Stable client key for unsaved rows so slug follow-through does not remount the row. */
  key: string;
  name: string;
  promptTemplateMd: string;
  /**
   * Retained for draft identity. Saved stages never follow name into slug;
   * unsaved stages always do. Users cannot override the derived slug.
   */
  slugManual: boolean;
  slug: string;
};

export type PipelineDraftValidationCode =
  | "duplicate-stage-slug"
  | "empty-stage-list"
  | "invalid-stage-ordering"
  | "invalid-stage-slug"
  | "missing-pipeline-name"
  | "missing-stage-approver"
  | "missing-stage-name"
  | "missing-stage-prompt";

export type PipelineDraftValidationIssue = {
  code: PipelineDraftValidationCode;
  field:
    | "pipeline-name"
    | "stage-approvers"
    | "stage-list"
    | "stage-name"
    | "stage-prompt"
    | "stage-slug";
  message: string;
  stageIndex?: number;
};

export type PipelineDraftValidationResult =
  | { ok: true }
  | {
      code: PipelineDraftValidationCode;
      field: PipelineDraftValidationIssue["field"];
      issues: PipelineDraftValidationIssue[];
      message: string;
      ok: false;
      stageIndex?: number;
    };

export const STAGE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Matches `stageInputSchema.slug.max(64)` on the pipeline API. */
export const STAGE_SLUG_MAX_LENGTH = 64;

export const PIPELINE_TEXTAREA_MIN_HEIGHT_PX = 160;
export const PIPELINE_TEXTAREA_MAX_HEIGHT_PX = 640;
/** Compact editors (onboarding) cap prompt textareas lower; longer text scrolls inside. */
export const PIPELINE_COMPACT_TEXTAREA_MAX_HEIGHT_PX = 320;

export const PIPELINE_SESSION_VARIABLE_HELP = [
  "{{session.title}}",
  "{{session.prompt}}",
  "{{attempt.number}}",
  "{{attempt.feedback}}",
] as const;

export function previousStageArtifactVariable(slug: string): string {
  return `{{artifact.previousStages.${slug}}}`;
}

export function pipelineVariableHelpItems(priorStages: readonly { slug: string }[]): string[] {
  return [
    ...PIPELINE_SESSION_VARIABLE_HELP,
    ...priorStages.map((stage) => previousStageArtifactVariable(stage.slug)),
  ];
}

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

export function slugifyStageName(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
  return truncateSlugBase(slug || "stage", STAGE_SLUG_MAX_LENGTH);
}

/** Trim a slug candidate to `maxLen` without leaving a trailing hyphen. */
export function truncateSlugBase(base: string, maxLen: number): string {
  if (maxLen < 1) return "s";
  if (base.length <= maxLen) return base;
  const truncated = base.slice(0, maxLen).replace(/-+$/, "");
  return truncated || "stage".slice(0, maxLen);
}

export function stageToDraft(stage: PipelineStage): DraftPipelineStage {
  return {
    anyoneCanApprove: stage.anyoneCanApprove,
    approverMemberIds: stage.approverMemberIds,
    description: stage.description,
    id: stage.id,
    key: stage.id,
    name: stage.name,
    promptTemplateMd: stage.promptTemplateMd,
    slug: stage.slug,
    slugManual: true,
  };
}

export function keepKnownApproverIds(
  stages: DraftPipelineStage[],
  workspaceMembers: WorkspaceMemberSummary[],
): DraftPipelineStage[] {
  const knownMemberIds = new Set(workspaceMembers.map((member) => member.id));
  return stages.map((stage) => {
    const approverMemberIds = stage.approverMemberIds.filter((id) => knownMemberIds.has(id));
    if (approverMemberIds.length === stage.approverMemberIds.length) return stage;
    return { ...stage, approverMemberIds };
  });
}

export function nextUniqueSlug(base: string, stages: DraftPipelineStage[]): string {
  const existing = new Set(stages.map((stage) => stage.slug));
  const primary = truncateSlugBase(base, STAGE_SLUG_MAX_LENGTH);
  if (!existing.has(primary)) return primary;
  let index = 2;
  while (true) {
    const suffix = `-${index}`;
    const candidate = `${truncateSlugBase(base, STAGE_SLUG_MAX_LENGTH - suffix.length)}${suffix}`;
    if (!existing.has(candidate)) return candidate;
    index++;
  }
}

export function createDraftStage(stages: DraftPipelineStage[] = []): DraftPipelineStage {
  const name = "New stage";
  return {
    anyoneCanApprove: false,
    approverMemberIds: [],
    description: "",
    id: null,
    key: `new-${crypto.randomUUID()}`,
    name,
    promptTemplateMd: "",
    slug: nextUniqueSlug(slugifyStageName(name), stages),
    slugManual: false,
  };
}

export function appendDraftStage(stages: DraftPipelineStage[]): DraftPipelineStage[] {
  return [...stages, createDraftStage(stages)];
}

export function updateDraftStage(
  stages: DraftPipelineStage[],
  index: number,
  patch: Partial<DraftPipelineStage>,
): DraftPipelineStage[] {
  if (!stages[index]) return stages;
  const next = stages.slice();
  next[index] = { ...next[index], ...patch };
  return next;
}

/** Apply a name change; unsaved stages always derive slug from name. Saved slugs stay put. */
export function updateDraftStageName(
  stages: DraftPipelineStage[],
  index: number,
  name: string,
): DraftPipelineStage[] {
  const stage = stages[index];
  if (!stage) return stages;
  if (stage.id !== null) {
    return updateDraftStage(stages, index, { name });
  }
  const others = stages.filter((_, currentIndex) => currentIndex !== index);
  return updateDraftStage(stages, index, {
    name,
    slug: nextUniqueSlug(slugifyStageName(name), others),
  });
}

export function moveDraftStage(
  stages: DraftPipelineStage[],
  index: number,
  direction: -1 | 1,
): DraftPipelineStage[] {
  const target = index + direction;
  if (target < 0 || target >= stages.length) return stages;
  const next = stages.slice();
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved!);
  return next;
}

export function removeDraftStage(
  stages: DraftPipelineStage[],
  index: number,
): DraftPipelineStage[] {
  return stages.filter((_, currentIndex) => currentIndex !== index);
}

/**
 * Resolve a still-mounted focus target before React unmounts the removed row.
 * Prefer the next surviving row (it will shift into the removed index); else the
 * previous row; else Add stage. Never return the row about to unmount.
 */
export function resolveFocusAfterStageRemoval(
  stageCount: number,
  removedIndex: number,
): HTMLElement | null {
  if (stageCount <= 1) {
    return document.getElementById("pipeline-add-stage");
  }
  const survivorDomIndex = removedIndex < stageCount - 1 ? removedIndex + 1 : removedIndex - 1;
  return (
    document.getElementById(`pipeline-stage-${survivorDomIndex}-name`) ??
    document.getElementById("pipeline-add-stage")
  );
}

export function stageDisplayName(stage: DraftPipelineStage, index: number): string {
  const trimmed = stage.name.trim();
  return trimmed || `Stage ${index + 1}`;
}

export function validatePipelineDraft({
  name,
  stages,
}: {
  name: string;
  stages: DraftPipelineStage[];
}): PipelineDraftValidationResult {
  const issues: PipelineDraftValidationIssue[] = [];

  if (!name.trim()) {
    issues.push({
      code: "missing-pipeline-name",
      field: "pipeline-name",
      message: "Pipeline name is required.",
    });
  }

  if (stages.length === 0) {
    issues.push({
      code: "empty-stage-list",
      field: "stage-list",
      message: "Add at least one stage before saving the pipeline.",
    });
  }

  const seenIds = new Set<string>();
  for (const [index, stage] of stages.entries()) {
    const label = stageDisplayName(stage, index);

    if (stage.id) {
      if (seenIds.has(stage.id)) {
        issues.push({
          code: "invalid-stage-ordering",
          field: "stage-list",
          message: `${label} appears more than once in the pipeline order.`,
          stageIndex: index,
        });
      }
      seenIds.add(stage.id);
    }

    if (!stage.name.trim()) {
      issues.push({
        code: "missing-stage-name",
        field: "stage-name",
        message: `${label} needs a name.`,
        stageIndex: index,
      });
    }

    if (!STAGE_SLUG_PATTERN.test(stage.slug) || stage.slug.length > STAGE_SLUG_MAX_LENGTH) {
      issues.push({
        code: "invalid-stage-slug",
        field: "stage-slug",
        message:
          stage.slug.length > STAGE_SLUG_MAX_LENGTH
            ? `${label} slug must be at most ${STAGE_SLUG_MAX_LENGTH} characters.`
            : `${label} slug must use lowercase letters, numbers, and single hyphens.`,
        stageIndex: index,
      });
    }

    if (!stage.promptTemplateMd.trim()) {
      issues.push({
        code: "missing-stage-prompt",
        field: "stage-prompt",
        message: `${label} needs a prompt template.`,
        stageIndex: index,
      });
    }

    if (!stage.anyoneCanApprove && stage.approverMemberIds.length === 0) {
      issues.push({
        code: "missing-stage-approver",
        field: "stage-approvers",
        message: `${label} needs at least one approver.`,
        stageIndex: index,
      });
    }
  }

  const slugs = new Set<string>();
  for (const [index, stage] of stages.entries()) {
    if (slugs.has(stage.slug)) {
      const label = stageDisplayName(stage, index);
      issues.push({
        code: "duplicate-stage-slug",
        field: "stage-slug",
        message: `${label} slug must be unique; "${stage.slug}" is already used.`,
        stageIndex: index,
      });
    }
    slugs.add(stage.slug);
  }

  const firstIssue = issues[0];
  if (firstIssue) return { ...firstIssue, issues, ok: false };

  return { ok: true };
}

export type StageFieldErrors = Partial<
  Record<"approvers" | "description" | "name" | "prompt", string>
>;

export function pipelineValidationTargetId(issue: PipelineDraftValidationIssue): string | null {
  if (issue.field === "pipeline-name") return "pipeline-name";
  if (issue.field === "stage-list") {
    return issue.stageIndex === undefined
      ? "pipeline-add-stage"
      : `pipeline-stage-${issue.stageIndex}`;
  }
  if (issue.stageIndex === undefined) return null;
  const fieldSuffix =
    issue.field === "stage-name" || issue.field === "stage-slug"
      ? "name"
      : issue.field === "stage-prompt"
        ? "prompt"
        : issue.field === "stage-approvers"
          ? "approvers"
          : "name";
  return `pipeline-stage-${issue.stageIndex}-${fieldSuffix}`;
}

/**
 * Focus a pipeline field, first opening any collapsed disclosure around it: a
 * control inside a closed `<details>` is not rendered and cannot take focus.
 */
export function focusPipelineField(id: string) {
  const target = document.getElementById(id);
  for (
    let details = target?.parentElement?.closest("details");
    details;
    details = details.parentElement?.closest("details")
  ) {
    details.open = true;
  }
  target?.focus();
}

/** Summary meta for a collapsed text field: "Empty" or its line count. */
export function textFieldLineSummary(value: string): string {
  if (!value.trim()) return "Empty";
  const lines = value.trimEnd().split("\n").length;
  return `${lines} line${lines === 1 ? "" : "s"}`;
}

export function fieldErrorsForStage(
  validation: PipelineDraftValidationResult,
  index: number,
): StageFieldErrors | undefined {
  if (validation.ok) return undefined;
  const forStage = validation.issues.filter((issue) => issue.stageIndex === index);
  if (forStage.length === 0) return undefined;
  return {
    approvers: forStage.find((issue) => issue.field === "stage-approvers")?.message,
    name:
      forStage.find((issue) => issue.field === "stage-name")?.message ??
      forStage.find((issue) => issue.field === "stage-slug")?.message,
    prompt: forStage.find((issue) => issue.field === "stage-prompt")?.message,
  };
}

export function serializePipelineDraft(input: {
  name: string;
  operatingRules: string;
  stages: DraftPipelineStage[];
}): string {
  return JSON.stringify({
    name: input.name,
    operatingRules: input.operatingRules,
    stages: input.stages.map((stage) => ({
      anyoneCanApprove: stage.anyoneCanApprove,
      approverMemberIds: stage.approverMemberIds,
      description: stage.description,
      id: stage.id,
      name: stage.name,
      promptTemplateMd: stage.promptTemplateMd,
      slug: stage.slug,
    })),
  });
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

export function PipelineVariableHelp({
  priorStages,
}: {
  priorStages: readonly { slug: string }[];
}) {
  const variables = pipelineVariableHelpItems(priorStages);
  return (
    <Disclosure
      bodyClassName="text-xs text-muted"
      summary="Template variables"
      summaryClassName="text-xs"
    >
      <ul className="space-y-0.5 font-mono">
        {variables.map((variable) => (
          <li key={variable}>{variable}</li>
        ))}
      </ul>
      <p className="mt-2 leading-5">
        Use Mustache-style syntax: <code>{"{{var}}"}</code> for substitution and{" "}
        <code>{"{{#if var}}…{{/if}}"}</code> for conditional blocks.
        {priorStages.length > 0
          ? " Prior-stage artifacts are listed with each earlier stage’s slug."
          : null}
      </p>
    </Disclosure>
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

export function OperatingRulesField({
  canManage,
  compact = false,
  onChange,
  value,
}: {
  canManage: boolean;
  /** Collapse the field behind a disclosure and cap the textarea height. */
  compact?: boolean;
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
        aria-labelledby={compact ? labelId : undefined}
        className="ui-textarea font-mono text-xs"
        disabled={!canManage}
        id={fieldId}
        maxHeight={compact ? PIPELINE_COMPACT_TEXTAREA_MAX_HEIGHT_PX : undefined}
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
  if (compact) {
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
  return (
    <div className="block space-y-1.5">
      <label className="text-[13px] font-medium text-foreground" htmlFor={fieldId}>
        Operating rules
      </label>
      {field}
    </div>
  );
}

export function StageRowEditor({
  canManage,
  compact = false,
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
  compact?: boolean;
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
        aria-labelledby={compact ? `${fieldPrefix}-prompt-label` : undefined}
        className={`ui-textarea font-mono text-xs ${errors.prompt ? "border-danger" : ""}`}
        disabled={!canManage}
        id={`${fieldPrefix}-prompt`}
        maxHeight={compact ? PIPELINE_COMPACT_TEXTAREA_MAX_HEIGHT_PX : undefined}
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
    <li className={`rounded-content border border-border bg-sheet ${compact ? "p-4" : "p-5"}`}>
      <fieldset className="min-w-0 space-y-4" id={fieldPrefix}>
        <legend className="sr-only">
          {displayName}, {positionLabel}
        </legend>
        <div className="flex items-start gap-3">
          <div
            aria-hidden="true"
            className="mt-7 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-control-muted type-annotation font-semibold text-muted"
          >
            {index + 1}
          </div>
          <div className="min-w-0 flex-1 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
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
                <div className="flex shrink-0 gap-1">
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
            </div>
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

            {compact ? (
              <Disclosure
                bodyClassName="space-y-1.5 pt-1"
                // Opens when a save attempt finds no prompt; the person can close it again.
                defaultOpen={Boolean(errors.prompt)}
                meta={textFieldLineSummary(stage.promptTemplateMd)}
                summary={<span id={`${fieldPrefix}-prompt-label`}>Prompt template</span>}
              >
                <PipelineVariableHelp priorStages={priorStages} />
                {promptField}
              </Disclosure>
            ) : (
              <div className="block space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label
                    className="text-[13px] font-medium text-foreground"
                    htmlFor={`${fieldPrefix}-prompt`}
                  >
                    Prompt template
                  </label>
                  <PipelineVariableHelp priorStages={priorStages} />
                </div>
                {promptField}
              </div>
            )}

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

export function PipelineTextField({
  className,
  description,
  disabled,
  error,
  id,
  label,
  maxLength,
  onChange,
  placeholder,
  readOnly = false,
  value,
}: {
  className?: string;
  description: string;
  disabled: boolean;
  error?: string;
  id: string;
  label: string;
  maxLength: number;
  onChange: (value: string) => void;
  placeholder: string;
  readOnly?: boolean;
  value: string;
}) {
  const descriptionId = `${id}-description`;
  const errorId = `${id}-error`;
  return (
    <div className="min-w-0 space-y-1.5">
      <label className="text-[13px] font-medium text-foreground" htmlFor={id}>
        {label}
      </label>
      <input
        aria-describedby={`${descriptionId}${error ? ` ${errorId}` : ""}`}
        aria-invalid={error ? true : undefined}
        aria-readonly={readOnly ? true : undefined}
        className={`ui-input ${className ?? ""} ${error ? "border-danger" : ""} ${readOnly ? "bg-control-muted" : ""}`}
        disabled={disabled}
        id={id}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        readOnly={readOnly}
        type="text"
        value={value}
      />
      <p className="type-annotation text-muted" id={descriptionId}>
        {description}
      </p>
      {error ? (
        <p className="text-xs font-medium text-danger" id={errorId}>
          {error}
        </p>
      ) : null}
    </div>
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
      <button
        id="pipeline-add-stage"
        type="button"
        className="ui-button"
        disabled={isPending}
        onClick={onAddStage}
      >
        {addLabel}
      </button>
      <div className="flex flex-wrap items-center gap-2">
        {onCancel ? (
          <button className="ui-button" disabled={isPending} onClick={onCancel} type="button">
            Cancel
          </button>
        ) : null}
        <button
          type="button"
          className={saveVariant === "primary" ? "ui-button-primary" : "ui-button"}
          disabled={isPending || saveDisabled}
          onClick={onSave}
        >
          <ActionButtonLabel idle={saveLabel} pending={isPending} pendingLabel={savingLabel} />
        </button>
      </div>
    </div>
  );
}

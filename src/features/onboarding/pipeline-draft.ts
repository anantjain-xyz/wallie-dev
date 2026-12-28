import { ownerApprovalReason } from "@/features/pipeline/approver-fallback";
import type { WorkspaceMemberSummary } from "@/features/pipeline/editor-primitives";
import type { PipelineConfiguration, PipelineStage } from "@/features/sessions/types";

/*
 * The onboarding pipeline editor's draft model: stage rows as the person edits
 * them, their validation, and the field ids a validation issue focuses.
 */

export type DraftPipelineStage = {
  anyoneCanApprove: boolean;
  approverMemberIds: string[];
  description: string;
  id: string | null;
  /** Stable client key for unsaved rows so slug follow-through does not remount the row. */
  key: string;
  name: string;
  promptTemplateMd: string;
  /** Unsaved stages derive it from the name; a saved stage's slug never changes. */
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
  | { issues: PipelineDraftValidationIssue[]; ok: false };

export const STAGE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Matches `stageInputSchema.slug.max(64)` on the pipeline API. */
export const STAGE_SLUG_MAX_LENGTH = 64;

const NEW_STAGE_KEY_PREFIX = "new-";

export function slugifyStageName(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return truncateSlugBase(slug || "stage", STAGE_SLUG_MAX_LENGTH);
}

/** Trim a slug candidate to `maxLen` without leaving a trailing hyphen. */
export function truncateSlugBase(base: string, maxLen: number): string {
  return base.slice(0, maxLen).replace(/-+$/, "");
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

/**
 * Slugs a new stage cannot take although no draft row shows them. An archived
 * stage keeps its slug, and a saved stage removed from the draft is archived by
 * the same save.
 */
export function reservedStageSlugs(pipeline: PipelineConfiguration | null): string[] {
  return [...(pipeline?.stages ?? []), ...(pipeline?.archivedStages ?? [])].map(({ slug }) => slug);
}

export function nextUniqueSlug(
  base: string,
  stages: DraftPipelineStage[],
  reservedSlugs: readonly string[] = [],
): string {
  const existing = new Set([...stages.map((stage) => stage.slug), ...reservedSlugs]);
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

export function createDraftStage(
  stages: DraftPipelineStage[] = [],
  reservedSlugs: readonly string[] = [],
): DraftPipelineStage {
  const name = "New stage";
  return {
    anyoneCanApprove: false,
    approverMemberIds: [],
    description: "",
    id: null,
    key: `${NEW_STAGE_KEY_PREFIX}${crypto.randomUUID()}`,
    name,
    promptTemplateMd: "",
    slug: nextUniqueSlug(slugifyStageName(name), stages, reservedSlugs),
  };
}

/**
 * A new stage is stored under the id in its client key, so repeating a save whose response was
 * lost updates that stage instead of colliding with it.
 */
export function submittedStageId(stage: DraftPipelineStage): string {
  return stage.id ?? stage.key.slice(NEW_STAGE_KEY_PREFIX.length);
}

export function appendDraftStage(
  stages: DraftPipelineStage[],
  reservedSlugs: readonly string[] = [],
): DraftPipelineStage[] {
  return [...stages, createDraftStage(stages, reservedSlugs)];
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
  reservedSlugs: readonly string[] = [],
): DraftPipelineStage[] {
  const stage = stages[index];
  if (!stage) return stages;
  if (stage.id !== null) {
    return updateDraftStage(stages, index, { name });
  }
  const others = stages.filter((_, currentIndex) => currentIndex !== index);
  return updateDraftStage(stages, index, {
    name,
    slug: nextUniqueSlug(slugifyStageName(name), others, reservedSlugs),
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

/**
 * The reason to show when a saved stage lists nobody, so owners and admins
 * approve it, and the draft has not changed that. Null for any other stage.
 */
export function unchangedOwnerApprovalReason(
  stage: DraftPipelineStage,
  savedStages: readonly PipelineStage[],
): string | null {
  if (stage.anyoneCanApprove || stage.approverMemberIds.length > 0) return null;
  const saved = savedStages.find(({ id }) => id === stage.id);
  return saved ? ownerApprovalReason(saved) : null;
}

export function validatePipelineDraft({
  name,
  savedStages = [],
  stages,
}: {
  name: string;
  /** The stored stages. One that already lists nobody does not block other edits. */
  savedStages?: readonly PipelineStage[];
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

    if (
      !stage.anyoneCanApprove &&
      stage.approverMemberIds.length === 0 &&
      !unchangedOwnerApprovalReason(stage, savedStages)
    ) {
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

  return issues.length > 0 ? { issues, ok: false } : { ok: true };
}

export type StageFieldErrors = Partial<Record<"approvers" | "name" | "prompt", string>>;

export function pipelineValidationTargetId(issue: PipelineDraftValidationIssue): string | null {
  if (issue.field === "pipeline-name") return "pipeline-name";
  if (issue.field === "stage-list") {
    return issue.stageIndex === undefined
      ? "pipeline-add-stage"
      : `pipeline-stage-${issue.stageIndex}`;
  }
  if (issue.stageIndex === undefined) return null;
  const fieldSuffix =
    issue.field === "stage-prompt"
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

"use client";

import Link from "next/link";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import {
  AGENT_EFFORT_EMPTY_OPTION,
  AGENT_EFFORT_SELECT_OPTIONS,
  AGENT_PROVIDER_LABELS,
} from "@/components/shared/agent-provider-options";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { MultiSelectField } from "@/components/ui/multi-select-field";
import { SelectField } from "@/components/ui/select";
import { ContextDocumentsEditor } from "@/features/factory-definition/context-documents-editor";
import {
  DefinitionSection,
  definitionSectionId,
  definitionSections,
  type DefinitionSectionKey,
} from "@/features/factory-definition/definition-sections";
import { FactoryRepositoryBindingsEditor } from "@/features/factory-definition/repository-bindings-editor";
import { ModelRoutingEditor } from "@/features/factory-definition/model-routing-editor";
import { PipelineTextField, PipelineVariableHelp } from "@/features/pipeline/editor-primitives";
import {
  ModelCatalogPicker,
  ModelCatalogWarning,
  usesOpenRouterCatalog,
} from "@/features/settings/model-catalog-picker";
import {
  AGENT_CONFIG_LIMITS,
  AGENT_PROVIDER_DISPLAY_ORDER,
  STALL_TIMEOUT_MINUTE_LIMITS,
  agentConfigValueSchemas,
  agentProviderSupportsEffort,
  getRecommendedAgentModel,
  stallTimeoutMinutesToMs,
  stallTimeoutMsToMinutes,
} from "@/lib/agent-config/contracts";
import { grantReferenceKey } from "@/lib/factory-definitions/named-reference-contracts";
import type { ContextDocumentReference } from "@/lib/factory-context/contracts";
import type { FactoryEditorSnapshot } from "@/lib/factory-definitions/editor-contracts";
import type { RoutingQualificationStatus } from "@/lib/model-routing/qualification-status";
import {
  FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION,
  MAX_FACTORY_SCORER_REVISIONS,
  type SerialFactoryDefinition,
} from "@/lib/factory-definitions/schema";
import { MAX_MCP_BINDINGS, mcpOperationScopeId } from "@/lib/factory-mcp/manifest";
import { MAX_FACTORY_SKILL_REVISIONS } from "@/lib/factory-skills/contracts";
import { sandboxProviderSchema } from "@/lib/sandbox-connections/contracts";

import type { EditorDiagnostic } from "./editor-requests";

import {
  displayedReference,
  findReference,
  ReferencePicker,
  ReferenceSelectionList,
  type ReferencePickerCatalog,
} from "./named-references";
import {
  initialStageRuntime,
  runtimeLabel,
  runtimeErrors,
  stageRuntimeMatchesDefault,
  stageRuntimeRestriction,
  stageRuntimeRestrictionText,
  withStageRuntime,
  type StageRuntimeErrors,
} from "./stage-runtime";

type ToolBinding = NonNullable<SerialFactoryDefinition["mcpBindings"]>[number];
type Stage = SerialFactoryDefinition["stages"][number];

const sandboxLabels = {
  vercel: "Vercel Sandbox",
  e2b: "E2B",
  daytona: "Daytona",
} satisfies Record<SerialFactoryDefinition["sandboxProvider"], string>;

const referenceFields = {
  pipeline: {
    label: "Pipeline",
    empty: "Choose a pipeline",
    unavailable: "Pipeline unavailable",
  },
  executionPolicy: {
    label: "Execution policy revision",
    empty: "No policy pinned",
    unavailable: "Execution policy revision unavailable",
  },
  deliveryPolicy: {
    label: "Delivery policy revision",
    empty: "No policy pinned",
    unavailable: "Delivery policy revision unavailable",
  },
} as const satisfies Partial<
  Record<keyof SerialFactoryDefinition, { label: string; empty: string; unavailable: string }>
>;

// The agent concurrency limit is a workspace setting (Settings), not part of
// a factory definition, so it is not offered here.
const numericAgentFields = [
  {
    key: "stallTimeoutMs",
    label: "Stall timeout (minutes)",
    ...STALL_TIMEOUT_MINUTE_LIMITS,
  },
  { key: "maxRetries", label: "Maximum retries", ...AGENT_CONFIG_LIMITS.max_retries },
] as const satisfies readonly {
  key: keyof SerialFactoryDefinition["agent"];
  label: string;
  min: number;
  max: number;
}[];

function Field({ children, label }: { children: ReactNode; label: string }) {
  return (
    <label className="block min-w-0 space-y-1.5">
      <span className="text-[13px] font-medium text-foreground">{label}</span>
      {children}
    </label>
  );
}

function TextField({
  describedBy,
  id,
  invalid,
  label,
  maxLength,
  onChange,
  value,
}: {
  describedBy?: string;
  id?: string;
  invalid?: boolean;
  label: string;
  maxLength?: number;
  onChange: (value: string) => void;
  value: string;
}) {
  return (
    <Field label={label}>
      <input
        aria-describedby={describedBy}
        aria-invalid={invalid || undefined}
        className={invalid ? "ui-input border-danger" : "ui-input"}
        id={id}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        type="text"
        value={value}
      />
    </Field>
  );
}

function FieldError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p className="text-xs font-medium text-danger" id={id}>
      {message}
    </p>
  ) : null;
}

type RuntimeValue = Pick<SerialFactoryDefinition["agent"], "provider" | "model" | "effort">;

/**
 * Agent provider, model, and reasoning effort. The definition agent and each
 * stage runtime use these same controls. Stage runtimes hide effort for a
 * harness without it; the definition agent keeps the control and disables it.
 */
function AgentRuntimeFields({
  disabled,
  errors = {},
  hideUnsupportedEffort,
  idPrefix,
  onChange,
  value,
}: {
  disabled?: boolean;
  errors?: StageRuntimeErrors;
  hideUnsupportedEffort?: boolean;
  idPrefix: string;
  onChange: (patch: Partial<RuntimeValue>) => void;
  value: RuntimeValue;
}) {
  const effortSupported = agentProviderSupportsEffort(value.provider);
  const errorId = (key: string) => `${idPrefix}-${key}-error`;
  return (
    <>
      <div className="min-w-0 space-y-1.5">
        <SelectField
          aria-describedby={errors.provider ? errorId("provider") : undefined}
          aria-invalid={errors.provider ? true : undefined}
          id={`${idPrefix}-provider`}
          disabled={disabled}
          label="Agent provider"
          onValueChange={(next) => {
            if (disabled) return;
            const provider = agentConfigValueSchemas.agent_provider.safeParse(next);
            if (!provider.success || provider.data === value.provider) return;
            onChange({
              provider: provider.data,
              model: getRecommendedAgentModel(provider.data),
              effort: agentProviderSupportsEffort(provider.data) ? value.effort : null,
            });
          }}
          options={AGENT_PROVIDER_DISPLAY_ORDER.map((provider) => ({
            label: AGENT_PROVIDER_LABELS[provider],
            value: provider,
          }))}
          value={value.provider}
        />
        <FieldError id={errorId("provider")} message={errors.provider} />
      </div>
      <div className="min-w-0 space-y-1.5">
        <TextField
          describedBy={errors.model ? errorId("model") : undefined}
          id={`${idPrefix}-model`}
          invalid={Boolean(errors.model)}
          label="Model"
          onChange={(model) => onChange({ model })}
          value={value.model}
        />
        <FieldError id={errorId("model")} message={errors.model} />
        <ModelCatalogWarning provider={value.provider} value={value.model} />
        {usesOpenRouterCatalog(value.provider) && !disabled ? (
          <Disclosure summary="Choose from the model catalog">
            <ModelCatalogPicker
              provider={value.provider}
              value={value.model}
              showWarning={false}
              pinNote="Choosing a model pins it in this definition. Activated revisions keep the model they were published with."
              onChange={(model) => onChange({ model })}
            />
          </Disclosure>
        ) : null}
      </div>
      {hideUnsupportedEffort && !effortSupported && value.effort === null ? null : (
        <div className="min-w-0 space-y-1.5">
          <SelectField
            aria-describedby={errors.effort ? errorId("effort") : undefined}
            aria-invalid={errors.effort ? true : undefined}
            id={`${idPrefix}-effort`}
            disabled={disabled || (!effortSupported && value.effort === null)}
            emptyOption={AGENT_EFFORT_EMPTY_OPTION}
            label="Reasoning effort"
            onValueChange={(effort) => {
              if (disabled) return;
              if (!effort) {
                onChange({ effort: null });
                return;
              }
              const parsed = agentConfigValueSchemas.agent_effort.safeParse(effort);
              if (parsed.success) onChange({ effort: parsed.data });
            }}
            options={AGENT_EFFORT_SELECT_OPTIONS}
            value={value.effort ?? ""}
          />
          <FieldError id={errorId("effort")} message={errors.effort} />
        </div>
      )}
    </>
  );
}

function effortLabel(effort: RuntimeValue["effort"]) {
  return AGENT_EFFORT_SELECT_OPTIONS.find((option) => option.value === effort)?.label;
}

function StageRuntimeField({
  agent,
  definition,
  disabled,
  errors,
  index,
  onChange,
  stage,
  stagePrefix,
}: {
  agent: SerialFactoryDefinition["agent"];
  definition: SerialFactoryDefinition;
  disabled?: boolean;
  errors: StageRuntimeErrors;
  index: number;
  onChange: (stage: Stage) => void;
  stage: Stage;
  stagePrefix: string;
}) {
  const stageField = `definition-field-stages-${index}`;
  const runtime = stage.agent;
  const restriction = stageRuntimeRestriction(definition);
  const restrictionText =
    restriction && (restriction.kind === "routing" || runtime)
      ? stageRuntimeRestrictionText(restriction, stage.slug)
      : null;
  const defaultEffort = effortLabel(agent.effort);
  const hintId = `${stageField}-agent-hint`;
  const errorId = `${stageField}-agent-error`;
  const describedBy =
    [restrictionText ? hintId : null, errors.runtime ? errorId : null].filter(Boolean).join(" ") ||
    undefined;
  return (
    <fieldset aria-describedby={describedBy} className="min-w-0 space-y-2">
      <legend className="text-[13px] font-medium">Runtime</legend>
      <label className="flex min-h-9 items-start gap-2 py-2 text-[13px]">
        <input
          checked={!runtime}
          className="mt-0.5 size-4 shrink-0 accent-accent"
          id={`${stageField}-agent-default`}
          name={`${stagePrefix}-runtime`}
          onChange={() => onChange(withStageRuntime(stage, undefined))}
          type="radio"
        />
        <span className="min-w-0">
          Use factory default
          <span className="block text-muted [overflow-wrap:anywhere]">
            {runtimeLabel(agent)}
            {defaultEffort ? ` · ${defaultEffort} effort` : ""}
          </span>
        </span>
      </label>
      <label className="flex min-h-9 items-center gap-2 text-[13px]">
        <input
          checked={Boolean(runtime)}
          className="size-4 shrink-0 accent-accent"
          id={`${stageField}-agent`}
          name={`${stagePrefix}-runtime`}
          onChange={() => {
            if (!runtime) onChange(withStageRuntime(stage, initialStageRuntime(agent)));
          }}
          type="radio"
        />
        Choose a runtime for this stage
      </label>
      {restrictionText ? (
        <p className="type-annotation text-muted" id={hintId}>
          {restrictionText}
        </p>
      ) : null}
      <FieldError id={errorId} message={errors.runtime} />
      {runtime ? (
        <div className="space-y-2 border-l-2 border-border pl-3 sm:pl-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <AgentRuntimeFields
              disabled={disabled}
              errors={errors}
              hideUnsupportedEffort
              idPrefix={`${stageField}-agent`}
              onChange={(patch) => onChange(withStageRuntime(stage, { ...runtime, ...patch }))}
              value={runtime}
            />
          </div>
          {stageRuntimeMatchesDefault(runtime, agent) ? (
            <p className="type-annotation text-muted">
              This matches the factory default. Change the provider, model, or effort to give this
              stage its own runtime.
            </p>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}

export function withImplementationAgent(
  value: SerialFactoryDefinition,
  revisionId: string | undefined,
  previousAgentId: string | undefined,
  agentId: string | undefined,
) {
  const next = { ...value, implementationAgent: revisionId };
  if (!agentId || agentId !== previousAgentId) {
    delete next.credentialBindingId;
    next.mcpBindings = value.mcpBindings?.map((binding) => ({
      ...binding,
      secretBindingId: undefined,
    }));
  }
  return next;
}

export function StructuredFactoryDefinitionEditor({
  agentsHref,
  benchmarksHref,
  contextHref,
  contextProposal,
  governanceHref,
  diagnostics = [],
  disabled,
  extras,
  firstSectionNumber = 1,
  namedReferences,
  onChange,
  onPipelineNameChange,
  pipeline,
  pipelineNameError,
  publishedAgentRevision,
  repositories,
  routingQualification,
  sandboxConnectionsHref,
  enabledSandboxProviders,
  readySandboxProviders,
  workingAgent,
  value,
}: {
  agentsHref?: string;
  benchmarksHref?: string;
  contextHref?: string;
  contextProposal?: ContextDocumentReference;
  governanceHref?: string;
  /** Compiler diagnostics from the last validation, shown by the controls they name. */
  diagnostics?: readonly Pick<EditorDiagnostic, "path" | "message">[];
  disabled?: boolean;
  /** Panels shown under a section's fields: what they resolve to, or a check to run. */
  extras?: Partial<Record<DefinitionSectionKey, ReactNode>>;
  firstSectionNumber?: number;
  namedReferences?: ReferencePickerCatalog;
  onChange: (value: SerialFactoryDefinition) => void;
  onPipelineNameChange?: (name: string) => void;
  pipeline?: FactoryEditorSnapshot["pipeline"];
  pipelineNameError?: string;
  publishedAgentRevision?: string;
  repositories: Parameters<typeof FactoryRepositoryBindingsEditor>[0]["repositories"];
  routingQualification?: RoutingQualificationStatus;
  sandboxConnectionsHref?: string;
  enabledSandboxProviders: readonly SerialFactoryDefinition["sandboxProvider"][];
  readySandboxProviders: readonly SerialFactoryDefinition["sandboxProvider"][];
  workingAgent?: { revisionId: string; agentId: string };
  value: SerialFactoryDefinition;
}) {
  const editorId = useId();
  const focusNext = useRef<string>(null);
  const [stageAnnouncement, setStageAnnouncement] = useState("");
  const { agent, stages, mcpBindings = [], executionGrant } = value;
  const skillOptions = namedReferences?.options.skills ?? [];
  const scorerRevisionIds =
    value.schemaVersion === FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION
      ? value.scorerRevisionIds
      : [];
  const scorerOptions = namedReferences?.options.scorers ?? [];
  const toolOptions = namedReferences?.options.tools ?? [];
  const pipelineOptions = namedReferences?.options.pipeline ?? [];
  const pipelineId = findReference(pipelineOptions, value.pipeline)?.id ?? value.pipeline;
  const pipelinePresentation = pipeline?.id === pipelineId ? pipeline : undefined;
  const activeStageIds = new Set(stages.map(({ id }) => id));
  const archivedStages = pipelinePresentation?.archivedStages.filter(
    ({ id }) => !activeStageIds.has(id),
  );
  const grantOptions = namedReferences?.options.grants ?? [];
  const grantKey = executionGrant
    ? grantReferenceKey(executionGrant.id, executionGrant.version)
    : "";
  const grant = findReference(grantOptions, grantKey);
  const promptChoices = (namedReferences?.options.implementationAgent ?? []).map((option) =>
    option.id === publishedAgentRevision
      ? { ...option, label: `${option.label} · In release` }
      : option,
  );
  const currentAgentId = value.implementationAgent
    ? (findReference(promptChoices, value.implementationAgent)?.agentId ??
      (workingAgent?.revisionId === value.implementationAgent ? workingAgent.agentId : undefined))
    : undefined;
  const approvers = namedReferences?.options.approvers ?? [];
  const agentErrors = runtimeErrors(diagnostics, ["agent"]);
  const stageKeys = new Set<string>();

  useLayoutEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    const element = document.getElementById(target);
    const disclosure = element?.closest<HTMLDetailsElement>("details[data-definition-stage]");
    if (disclosure) disclosure.open = true;
    element?.focus();
  }, [stages]);

  function update<K extends keyof SerialFactoryDefinition>(
    key: K,
    next: SerialFactoryDefinition[K],
  ) {
    onChange({ ...value, [key]: next });
  }

  function updateScorers(ids: string[]) {
    onChange({
      ...value,
      schemaVersion: FACTORY_DEFINITION_SCORERS_SCHEMA_VERSION,
      scorerRevisionIds: ids,
    });
  }

  function updateTool(index: number, patch: Partial<ToolBinding>) {
    update(
      "mcpBindings",
      mcpBindings.map((binding, currentIndex) =>
        currentIndex === index ? { ...binding, ...patch } : binding,
      ),
    );
  }

  function updateAgent(patch: Partial<SerialFactoryDefinition["agent"]>) {
    const next = { ...agent, ...patch };
    // Editing the agent drops the legacy, ignored turn cap from the draft.
    delete next.maxTurns;
    // A service credential belongs to one provider.
    onChange({
      ...value,
      agent: next,
      ...(patch.provider ? { credentialBindingId: undefined } : {}),
    });
  }

  function updateStage(index: number, patch: Partial<Stage>) {
    update(
      "stages",
      stages.map((stage, currentIndex) =>
        currentIndex === index ? { ...stage, ...patch } : stage,
      ),
    );
  }

  function replaceStage(index: number, next: Stage) {
    update(
      "stages",
      stages.map((stage, currentIndex) => (currentIndex === index ? next : stage)),
    );
  }

  function addStage() {
    const id = crypto.randomUUID();
    const stageNumber = stages.length + 1;
    const usedSlugs = new Set([...stages, ...(archivedStages ?? [])].map(({ slug }) => slug));
    let nextSlugNumber = stageNumber;
    while (usedSlugs.has(`stage-${nextSlugNumber}`)) nextSlugNumber += 1;
    focusNext.current = `definition-field-stages-${stages.length}-name`;
    setStageAnnouncement(`Added stage ${stageNumber}.`);
    update("stages", [
      ...stages,
      {
        id,
        name: `Stage ${stageNumber}`,
        slug: `stage-${nextSlugNumber}`,
        description: "",
        promptTemplateMd: "",
        anyoneCanApprove: false,
        approverMemberIds: [],
      },
    ]);
  }

  function moveStage(index: number, offset: -1 | 1) {
    const target = index + offset;
    const stage = stages[index];
    const adjacent = stages[target];
    if (!stage || !adjacent) return;
    const next = stages.slice();
    next[index] = adjacent;
    next[target] = stage;
    focusNext.current = `${editorId}-stage-${target}-title`;
    setStageAnnouncement(`Moved ${stage.name || "stage"} to position ${target + 1}.`);
    update("stages", next);
  }

  function removeStage(index: number) {
    const stage = stages[index];
    if (!stage || stages.length <= 1) return;
    const next = stages.filter((_, currentIndex) => currentIndex !== index);
    const adjacent = Math.min(index, next.length - 1);
    focusNext.current = `${editorId}-stage-${adjacent}-title`;
    setStageAnnouncement(`Removed ${stage.name || "stage"}.`);
    update("stages", next);
  }

  function restoreStage({
    id,
    slug,
    name,
    description,
    promptTemplateMd,
    anyoneCanApprove,
    approverMemberIds,
    agent: runtime,
  }: Stage) {
    focusNext.current = `${editorId}-stage-${stages.length}-title`;
    setStageAnnouncement(`Restored ${name} to the draft.`);
    // A stage keeps the runtime it was archived with. If that runtime is no
    // longer allowed, the compiler reports it on the stage's runtime control.
    update("stages", [
      ...stages,
      withStageRuntime(
        { id, slug, name, description, promptTemplateMd, anyoneCanApprove, approverMemberIds },
        runtime,
      ),
    ]);
  }

  const sandboxAvailable = enabledSandboxProviders.includes(value.sandboxProvider);
  const sandboxOptions = [
    ...enabledSandboxProviders.map((provider) => ({
      label: sandboxLabels[provider],
      value: provider,
    })),
    ...(!sandboxAvailable
      ? [
          {
            disabled: true,
            label: `${sandboxLabels[value.sandboxProvider]} (unavailable)`,
            value: value.sandboxProvider,
          },
        ]
      : []),
  ];

  function referencePicker(key: keyof typeof referenceFields) {
    const { label, empty, unavailable } = referenceFields[key];
    const options = namedReferences?.options[key] ?? [];
    const selected = findReference(options, value[key] ?? "");
    const matchesPipeline =
      key !== "deliveryPolicy" || !selected || selected.pipelineId === pipelineId;
    return (
      <ReferencePicker
        key={key}
        id={`definition-field-${key}`}
        catalog={namedReferences}
        kind={key}
        options={
          key === "deliveryPolicy"
            ? options.filter(
                (option) => option.pipelineId === pipelineId || option.id === value[key],
              )
            : options
        }
        label={label}
        empty={empty}
        unavailable={unavailable}
        selectedAllowed={matchesPipeline}
        onChange={(next) => update(key, key === "pipeline" ? next : next || null)}
        value={value[key] ?? ""}
        disabled={disabled}
      />
    );
  }

  function sectionProps(key: DefinitionSectionKey) {
    const index = definitionSections.findIndex((section) => section.key === key);
    return {
      id: definitionSectionId(key),
      number: firstSectionNumber + index,
      title: definitionSections[index].title,
    };
  }

  return (
    <div className="min-w-0 space-y-10">
      <DefinitionSection
        actions={
          <Button
            className="ui-button"
            disabled={disabled}
            id={`${editorId}-add-stage`}
            onClick={addStage}
            type="button"
          >
            Add stage
          </Button>
        }
        description="Stages run in order. Each stage waits for approval before the next starts."
        headingId="definition-field-stages"
        {...sectionProps("stages")}
      >
        <div className="ui-sheet min-w-0 p-4 sm:p-5">
          <fieldset className="min-w-0 space-y-4" disabled={disabled}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {referencePicker("pipeline")}
              {pipelinePresentation && onPipelineNameChange ? (
                <PipelineTextField
                  description="The name changes when this draft is published."
                  disabled={Boolean(disabled)}
                  error={pipelineNameError}
                  id="definition-field-pipelineName"
                  label="Pipeline name"
                  maxLength={80}
                  onChange={onPipelineNameChange}
                  placeholder="Pipeline name"
                  value={pipelinePresentation.name}
                />
              ) : pipeline ? (
                <p className="type-annotation text-muted">
                  Save the draft with the selected pipeline to rename it or browse its archived
                  stages.
                </p>
              ) : null}
            </div>
            <p className="sr-only" role="status">
              {stageAnnouncement}
            </p>
            <ol aria-label="Stage order" className="ui-sheet divide-y divide-border">
              {stages.map((stage, index) => {
                const stageLabel = stage.name.trim() || `Stage ${index + 1}`;
                const stagePrefix = `${editorId}-stage-${index}`;
                const stageField = `definition-field-stages-${index}`;
                const key = stageKeys.has(stage.id) ? `${stage.id}:${index}` : stage.id;
                stageKeys.add(stage.id);
                return (
                  <li aria-labelledby={`${stagePrefix}-title`} className="min-w-0" key={key}>
                    <details
                      className="group/stage"
                      data-definition-stage=""
                      name={`${editorId}-stages`}
                      open={index === 0}
                    >
                      <summary className="m-1 min-h-9 cursor-pointer rounded-lg pointer-coarse:min-h-11 px-2 py-2 text-muted group-open/stage:bg-accent-soft group-open/stage:text-foreground hover:bg-control-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px]! focus-visible:outline-accent">
                        <h3
                          className="inline break-words text-sm font-semibold text-foreground"
                          id={`${stagePrefix}-title`}
                          tabIndex={-1}
                        >
                          {index + 1}. {stageLabel}
                        </h3>
                      </summary>
                      <div className="min-w-0 space-y-4 px-3 py-4 sm:px-4">
                        <div className="grid gap-4 sm:grid-cols-2">
                          <TextField
                            id={`${stageField}-name`}
                            label="Stage name"
                            maxLength={80}
                            onChange={(name) => updateStage(index, { name })}
                            value={stage.name}
                          />
                          <TextField
                            id={`${stageField}-slug`}
                            label="Stage slug"
                            maxLength={64}
                            onChange={(slug) => updateStage(index, { slug })}
                            value={stage.slug}
                          />
                        </div>
                        <TextField
                          id={`${stageField}-description`}
                          label="Description"
                          maxLength={500}
                          onChange={(description) => updateStage(index, { description })}
                          value={stage.description}
                        />
                        <Field label="Stage prompt">
                          <textarea
                            className="ui-textarea font-mono"
                            id={`${stageField}-promptTemplateMd`}
                            maxLength={20_000}
                            onChange={(event) =>
                              updateStage(index, { promptTemplateMd: event.target.value })
                            }
                            rows={5}
                            value={stage.promptTemplateMd}
                          />
                        </Field>
                        <PipelineVariableHelp priorStages={stages.slice(0, index)} />
                        <StageRuntimeField
                          agent={agent}
                          definition={value}
                          disabled={disabled}
                          errors={runtimeErrors(diagnostics, ["stages", index, "agent"])}
                          index={index}
                          onChange={(next) => replaceStage(index, next)}
                          stage={stage}
                          stagePrefix={stagePrefix}
                        />
                        <fieldset className="space-y-2">
                          <legend className="text-[13px] font-medium">Who can approve?</legend>
                          {[true, false].map((anyone) => (
                            <label
                              key={String(anyone)}
                              className="flex min-h-9 items-center gap-2 text-[13px]"
                            >
                              <input
                                checked={stage.anyoneCanApprove === anyone}
                                className="size-4 accent-accent"
                                id={anyone ? `${stageField}-anyoneCanApprove` : undefined}
                                name={`${stagePrefix}-approval`}
                                onChange={() => updateStage(index, { anyoneCanApprove: anyone })}
                                type="radio"
                              />
                              {anyone ? "Any eligible workspace member" : "Choose approvers"}
                            </label>
                          ))}
                          {!stage.anyoneCanApprove ? (
                            <>
                              <MultiSelectField
                                id={`${stageField}-approverMemberIds`}
                                label="Approvers"
                                disabled={disabled}
                                description="If no members are selected, workspace owners and admins can approve."
                                emptyMessage="No human members are available."
                                onValuesChange={(approverMemberIds) =>
                                  updateStage(index, { approverMemberIds })
                                }
                                options={[
                                  ...new Set([
                                    ...stage.approverMemberIds,
                                    ...approvers
                                      .filter(({ unavailable }) => !unavailable)
                                      .map(({ id }) => id),
                                  ]),
                                ].map((id) => ({
                                  value: id,
                                  label: displayedReference(
                                    findReference(approvers, id),
                                    "Workspace member unavailable",
                                  ),
                                }))}
                                summary={
                                  stage.approverMemberIds.length
                                    ? `${stage.approverMemberIds.length} selected`
                                    : "Choose members"
                                }
                                values={stage.approverMemberIds}
                              />
                              {namedReferences?.hasMore("approvers") ? (
                                <Button
                                  className="ui-button"
                                  disabled={disabled || Boolean(namedReferences.pending)}
                                  onClick={() => namedReferences.loadMore("approvers")}
                                  type="button"
                                >
                                  {namedReferences.pending === "approvers"
                                    ? "Loading members…"
                                    : "Show more members"}
                                </Button>
                              ) : null}
                            </>
                          ) : null}
                        </fieldset>
                        <div className="flex min-w-0 flex-wrap gap-2">
                          <Button
                            className="ui-button"
                            aria-label={`Move ${stageLabel} up`}
                            disabled={index === 0}
                            onClick={() => moveStage(index, -1)}
                            type="button"
                          >
                            Move up
                          </Button>
                          <Button
                            className="ui-button"
                            aria-label={`Move ${stageLabel} down`}
                            disabled={index === stages.length - 1}
                            onClick={() => moveStage(index, 1)}
                            type="button"
                          >
                            Move down
                          </Button>
                          <Button
                            className="ui-button"
                            aria-label={`Remove stage ${stageLabel} from draft`}
                            disabled={stages.length === 1}
                            onClick={() => removeStage(index)}
                            type="button"
                          >
                            Remove stage
                          </Button>
                        </div>
                      </div>
                    </details>
                  </li>
                );
              })}
            </ol>
            <div className="space-y-2 pt-2">
              <h3 className="text-sm font-semibold text-foreground">Pipeline-wide rules</h3>
              <Field label="Operating rules">
                <textarea
                  className="ui-textarea font-mono"
                  id="definition-field-operatingRulesMd"
                  maxLength={20_000}
                  onChange={(event) => update("operatingRulesMd", event.target.value)}
                  rows={4}
                  value={value.operatingRulesMd}
                />
              </Field>
            </div>
            {archivedStages?.length ? (
              <details>
                <summary className="w-fit cursor-pointer py-1 text-sm font-medium">
                  Archived stages ({archivedStages.length})
                </summary>
                <ul className="divide-y divide-border">
                  {archivedStages.map((stage) => {
                    const { archivedAt } = stage;
                    const slugInUse = stages.some(({ slug }) => slug === stage.slug);
                    return (
                      <li
                        className="flex flex-wrap items-center justify-between gap-2 py-2"
                        key={stage.id}
                      >
                        <div className="min-w-0 break-words text-sm">
                          <p className="font-medium">{stage.name}</p>
                          <p className="text-muted">
                            {stage.slug} ·{" "}
                            <time dateTime={archivedAt}>{archivedAt.slice(0, 10)}</time>
                          </p>
                          {slugInUse ? (
                            <p className="text-muted">
                              Change the active stage’s slug before restoring.
                            </p>
                          ) : null}
                        </div>
                        <Button
                          aria-label={`Restore ${stage.name} to draft`}
                          className="ui-button"
                          disabled={slugInUse}
                          onClick={() => restoreStage(stage)}
                          type="button"
                        >
                          Restore
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </details>
            ) : null}
          </fieldset>
        </div>
        {extras?.stages}
      </DefinitionSection>

      <DefinitionSection
        headingId="definition-field-repositories"
        {...sectionProps("repositories")}
      >
        <div className="ui-sheet min-w-0 p-4 sm:p-5">
          <fieldset className="min-w-0" disabled={disabled}>
            <FactoryRepositoryBindingsEditor
              onChange={(patch) => onChange({ ...value, ...patch })}
              repositories={repositories}
              value={value}
            />
          </fieldset>
        </div>
        {extras?.repositories}
      </DefinitionSection>

      <DefinitionSection headingId="definition-runtime" {...sectionProps("runtime")}>
        <div className="ui-sheet min-w-0 p-4 sm:p-5">
          <fieldset className="min-w-0 space-y-4" disabled={disabled}>
            {sandboxConnectionsHref ? (
              <p className="type-secondary text-muted">
                The sandbox provider applies to new sessions after publication. Manage workspace
                connections in{" "}
                <Link className="underline" href={sandboxConnectionsHref}>
                  Sandbox connections
                </Link>
                .
              </p>
            ) : null}
            {!sandboxAvailable || !readySandboxProviders.includes(value.sandboxProvider) ? (
              <p className="type-secondary text-warning">
                {sandboxAvailable
                  ? `Connect ${sandboxLabels[value.sandboxProvider]} before running the factory check.`
                  : "The saved sandbox provider isn’t enabled in this deployment. Choose an enabled provider to save the draft."}
              </p>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField
                id="definition-field-sandboxProvider"
                disabled={disabled || !enabledSandboxProviders.length}
                label="Sandbox provider"
                onValueChange={(next) => {
                  if (disabled) return;
                  const provider = sandboxProviderSchema.safeParse(next);
                  if (provider.success && enabledSandboxProviders.includes(provider.data)) {
                    update("sandboxProvider", provider.data);
                  }
                }}
                options={sandboxOptions}
                value={value.sandboxProvider}
              />
              <AgentRuntimeFields
                disabled={disabled}
                errors={agentErrors}
                idPrefix="definition-field-agent"
                onChange={updateAgent}
                value={agent}
              />
              {numericAgentFields.map(({ key, label, min, max }) => {
                const number =
                  key === "stallTimeoutMs" ? stallTimeoutMsToMinutes(agent[key]) : agent[key];
                return (
                  <Field key={key} label={label}>
                    <input
                      className="ui-input"
                      id={`definition-field-agent-${key}`}
                      max={max}
                      min={min}
                      onChange={(event) => {
                        const next = event.target.valueAsNumber;
                        updateAgent({
                          [key]: key === "stallTimeoutMs" ? stallTimeoutMinutesToMs(next) : next,
                        });
                      }}
                      step={key === "stallTimeoutMs" ? "any" : 1}
                      type="number"
                      value={Number.isFinite(number) ? number : ""}
                    />
                  </Field>
                );
              })}
            </div>
          </fieldset>
        </div>
        {extras?.runtime}
      </DefinitionSection>

      <DefinitionSection headingId="definition-agent" {...sectionProps("agent")}>
        <div className="ui-sheet min-w-0 p-4 sm:p-5">
          <fieldset className="min-w-0 space-y-6" disabled={disabled}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <ReferencePicker
                  catalog={namedReferences}
                  kind="implementationAgent"
                  id="definition-field-implementationAgent"
                  label="Implementation agent prompt revision"
                  onChange={(next) =>
                    onChange(
                      withImplementationAgent(
                        value,
                        next || undefined,
                        currentAgentId,
                        findReference(promptChoices, next)?.agentId,
                      ),
                    )
                  }
                  empty="Use factory default"
                  unavailable="Agent prompt revision unavailable"
                  options={promptChoices}
                  value={value.implementationAgent ?? ""}
                  disabled={disabled}
                />
                <p className="type-annotation text-muted">
                  Agent instructions are fixed text. Template variables stay literal.
                  {agentsHref ? (
                    <>
                      {" "}
                      <Link
                        className="text-accent underline underline-offset-2"
                        href={agentsHref}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Browse agents (new tab)
                      </Link>
                      .
                    </>
                  ) : null}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-x-4 gap-y-6 border-t border-border pt-6 sm:grid-cols-2">
              <div className="min-w-0 space-y-3">
                <h3 className="text-sm font-semibold text-foreground">Skills</h3>
                <ReferenceSelectionList
                  id="definition-field-skills"
                  catalog={namedReferences}
                  kind="skills"
                  label="Skills"
                  addLabel="Add a skill revision"
                  empty="No skill revisions selected."
                  unavailable="Skill revision unavailable"
                  onChange={(next) => {
                    if (next.length <= MAX_FACTORY_SKILL_REVISIONS) update("skills", next);
                  }}
                  values={value.skills}
                  options={skillOptions}
                  disabled={disabled}
                  limit={MAX_FACTORY_SKILL_REVISIONS}
                />
              </div>
              <div className="min-w-0 space-y-3">
                <h3 className="text-sm font-semibold text-foreground">Scorers</h3>
                <ReferenceSelectionList
                  id="definition-field-scorerRevisionIds"
                  catalog={namedReferences}
                  kind="scorers"
                  label="Scorers"
                  addLabel="Add a scorer revision"
                  empty="No scorer revisions selected."
                  unavailable="Scorer revision unavailable"
                  onChange={(next) => {
                    if (next.length <= MAX_FACTORY_SCORER_REVISIONS) updateScorers(next);
                  }}
                  values={scorerRevisionIds}
                  options={scorerOptions}
                  disabled={disabled}
                  limit={MAX_FACTORY_SCORER_REVISIONS}
                />
              </div>
            </div>
          </fieldset>
        </div>
        {extras?.agent}
      </DefinitionSection>

      <DefinitionSection headingId="definition-tools" {...sectionProps("tools")}>
        <div className="ui-sheet min-w-0 p-4 sm:p-5">
          <fieldset className="min-w-0 space-y-6" disabled={disabled}>
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <ReferencePicker
                  catalog={namedReferences}
                  kind="grants"
                  id="definition-field-executionGrant"
                  label="Execution grant"
                  options={grantOptions}
                  onChange={(key) => {
                    if (key === grantKey) return;
                    const next = findReference(grantOptions, key);
                    if (key && (!next?.grantId || !next.version)) return;
                    onChange({
                      ...value,
                      credentialBindingId: undefined,
                      executionGrant:
                        next?.grantId && next.version
                          ? { id: next.grantId, version: next.version }
                          : undefined,
                      mcpBindings: value.mcpBindings?.map((binding) => ({
                        ...binding,
                        secretBindingId: undefined,
                      })),
                    });
                  }}
                  empty="Use session creator"
                  unavailable={`Grant unavailable${executionGrant ? ` · v${executionGrant.version}` : ""}`}
                  value={grantKey}
                  disabled={disabled}
                />
              </div>
              <p className="type-annotation text-muted">
                Save the grant in the draft to attach its service credential. Secret values stay in
                Settings.
                {governanceHref ? (
                  <>
                    {" "}
                    <Link
                      className="text-accent underline underline-offset-2"
                      href={governanceHref}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Review execution grants (new tab)
                    </Link>
                    .
                  </>
                ) : null}
              </p>
            </div>
            <section
              aria-labelledby="definition-field-mcpBindings"
              className="min-w-0 space-y-4 border-t border-border pt-6"
            >
              <h3
                className="text-sm font-semibold text-foreground"
                id="definition-field-mcpBindings"
                tabIndex={-1}
              >
                Tool bindings
              </h3>
              {mcpBindings.length ? (
                <ol className="space-y-4">
                  {mcpBindings.map((binding, index) => {
                    const tool = findReference(toolOptions, binding.toolRevisionId);
                    const permittedOperations =
                      tool?.unavailable || grant?.unavailable
                        ? []
                        : (tool?.operations?.filter((operation) =>
                            grant?.toolIds?.includes(
                              mcpOperationScopeId(binding.toolRevisionId, operation),
                            ),
                          ) ?? []);
                    const credentials = namedReferences?.options.bindings ?? [];
                    const eligibleBinding = (option: (typeof credentials)[number]) =>
                      Boolean(
                        tool?.authKind === "bearer" &&
                        grant &&
                        !grant.unavailable &&
                        permittedOperations.length &&
                        currentAgentId &&
                        option.agentId === currentAgentId &&
                        option.grantId === executionGrant?.id &&
                        option.principalId === grant.principalId &&
                        option.toolId === binding.toolRevisionId,
                      );
                    const selectedBinding = findReference(
                      credentials,
                      binding.secretBindingId ?? "",
                    );
                    return (
                      <li
                        className="min-w-0 space-y-4 rounded-content border border-border p-4"
                        key={index}
                      >
                        <div className="grid gap-4 sm:grid-cols-2">
                          <ReferencePicker
                            catalog={namedReferences}
                            kind="tools"
                            id={`definition-field-mcpBindings-${index}-toolRevisionId`}
                            label={`Tool revision ${index + 1}`}
                            options={toolOptions.filter(
                              ({ id }) =>
                                id === binding.toolRevisionId ||
                                !mcpBindings.some((other) => other.toolRevisionId === id),
                            )}
                            onChange={(toolRevisionId) => {
                              if (toolRevisionId === binding.toolRevisionId) return;
                              updateTool(index, {
                                toolRevisionId,
                                operations: [],
                                secretBindingId: undefined,
                              });
                            }}
                            empty="Choose an approved tool revision"
                            unavailable="Tool revision unavailable"
                            disabled={disabled}
                            value={binding.toolRevisionId}
                          />
                          {tool?.authKind === "bearer" || binding.secretBindingId ? (
                            <ReferencePicker
                              catalog={namedReferences}
                              kind="bindings"
                              id={`definition-field-mcpBindings-${index}-secretBindingId`}
                              label="MCP secret binding"
                              options={credentials.filter(
                                (option) =>
                                  eligibleBinding(option) || option.id === binding.secretBindingId,
                              )}
                              selectedAllowed={!selectedBinding || eligibleBinding(selectedBinding)}
                              onChange={(id) =>
                                updateTool(index, { secretBindingId: id || undefined })
                              }
                              empty="Credential required · choose a saved binding"
                              unavailable="Credential binding unavailable"
                              value={binding.secretBindingId ?? ""}
                              disabled={disabled}
                            />
                          ) : tool?.authKind === "none" ? (
                            <p className="type-secondary self-end text-muted">
                              No authentication required.
                            </p>
                          ) : null}
                        </div>
                        <MultiSelectField
                          description="Choose operations approved by both this tool revision and the execution grant."
                          disabled={disabled}
                          emptyMessage="Choose a tool revision and a grant with approved operations."
                          id={`definition-field-mcpBindings-${index}-operations`}
                          label="Allowed operations"
                          options={[
                            ...new Set([...permittedOperations, ...binding.operations]),
                          ].map((name) => ({
                            value: name,
                            label: permittedOperations.includes(name)
                              ? name
                              : `${name} · Unavailable`,
                          }))}
                          summary={
                            binding.operations.length
                              ? `${binding.operations.length} selected`
                              : "Choose operations"
                          }
                          onValuesChange={(operations) => updateTool(index, { operations })}
                          values={binding.operations}
                        />
                        <Button
                          aria-label={`Remove tool binding ${index + 1}`}
                          className="ui-button"
                          onClick={() => {
                            const remaining = mcpBindings.filter(
                              (_, position) => position !== index,
                            );
                            update("mcpBindings", remaining.length ? remaining : undefined);
                          }}
                          type="button"
                        >
                          Remove binding
                        </Button>
                      </li>
                    );
                  })}
                </ol>
              ) : null}
              <Button
                className="ui-button"
                disabled={mcpBindings.length >= MAX_MCP_BINDINGS}
                onClick={() =>
                  update("mcpBindings", [...mcpBindings, { toolRevisionId: "", operations: [] }])
                }
                type="button"
              >
                Add tool binding
              </Button>
            </section>
            <ContextDocumentsEditor
              catalog={namedReferences}
              contextHref={contextHref}
              grant={executionGrant}
              value={value.contextDocuments}
              proposal={contextProposal}
              disabled={disabled}
              onChange={(next) => update("contextDocuments", next)}
            />
          </fieldset>
        </div>
        {extras?.tools}
      </DefinitionSection>

      <DefinitionSection headingId="definition-policies" {...sectionProps("policies")}>
        <div className="ui-sheet min-w-0 p-4 sm:p-5">
          <fieldset className="min-w-0" disabled={disabled}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {referencePicker("executionPolicy")}
              {referencePicker("deliveryPolicy")}
            </div>
          </fieldset>
        </div>
        {extras?.policies}
      </DefinitionSection>

      <DefinitionSection headingId="definition-field-modelRouting" {...sectionProps("routing")}>
        <div className="ui-sheet min-w-0 p-4 sm:p-5">
          <fieldset className="min-w-0" disabled={disabled}>
            <ModelRoutingEditor
              benchmarksHref={benchmarksHref}
              catalog={namedReferences}
              diagnostics={diagnostics}
              qualification={routingQualification}
              disabled={disabled}
              stages={value.stages.map(({ name, slug }) => ({ name, slug }))}
              onChange={(next) => update("modelRouting", next)}
              value={value.modelRouting}
            />
          </fieldset>
        </div>
        {extras?.routing}
      </DefinitionSection>
    </div>
  );
}

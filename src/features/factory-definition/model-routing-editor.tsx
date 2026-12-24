import Link from "next/link";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import {
  routingConfigurationKey,
  type NamedReference,
} from "@/lib/factory-definitions/named-reference-contracts";
import {
  modelRoutingPolicySchema,
  type ModelRoutingConfiguration,
  type ModelRoutingPolicy,
} from "@/lib/model-routing/contracts";
import type { RoutingQualificationStatus } from "@/lib/model-routing/qualification-status";

import {
  displayedReference,
  findReference,
  ReferencePicker,
  type ReferencePickerCatalog,
} from "./named-references";
import { modelRoutingClassSlugFieldId } from "./validation-fields";

type RoutingRule = ModelRoutingPolicy["rules"][number];
type Constraints = RoutingRule["constraints"];
type FailureKind = RoutingRule["onUnavailable"]["kind"];

const policyFields = modelRoutingPolicySchema.innerType().shape;
const emptyPolicy: ModelRoutingPolicy = {
  version: 1,
  taskClasses: [],
  rules: [],
  onUnmatched: { kind: "escalate" },
};
const emptyConfiguration: ModelRoutingConfiguration = {
  agentId: "",
  definitionRevisionId: "",
  experimentId: "",
  qualificationId: "",
  modelKey: "",
  harness: "codex",
  workerRuntime: "workerd",
};
const initialConstraints: Constraints = {
  qualityFloorBps: 8_000,
  minResolvedTrials: 2,
  maxMeanCostUsd: null,
  maxLatencyMs: null,
  minConfidenceBps: null,
};
const thresholdFields = [
  {
    key: "qualityFloorBps",
    label: "Quality floor (%)",
    min: 0,
    max: 100,
    step: 0.01,
    scale: 100,
    required: true,
  },
  {
    key: "minResolvedTrials",
    label: "Minimum resolved trials",
    min: 2,
    max: 10_000,
    step: 1,
    scale: 1,
    required: true,
  },
  {
    key: "maxMeanCostUsd",
    label: "Maximum mean cost (USD)",
    min: 0,
    max: 1_000_000,
    step: "any",
    scale: 1,
    required: false,
  },
  {
    key: "maxLatencyMs",
    label: "Maximum p95 wall latency (ms)",
    min: 1,
    max: 86_400_000,
    step: 1,
    scale: 1,
    required: false,
  },
  {
    key: "minConfidenceBps",
    label: "Minimum confidence (%)",
    min: 0,
    max: 100,
    step: 0.01,
    scale: 100,
    required: false,
  },
] as const;

function RoutingField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block min-w-0 space-y-1.5">
      <span className="text-[13px] font-medium text-foreground">{label}</span>
      {children}
    </label>
  );
}

function FailureChoice({
  label,
  value,
  onChange,
}: {
  label: string;
  value: FailureKind;
  onChange: (kind: FailureKind) => void;
}) {
  return (
    <SelectField
      label={label}
      onValueChange={(next) => {
        const mapped: FailureKind = next === "fallback" ? "fallback" : "escalate";
        if (mapped !== value) onChange(mapped);
      }}
      options={[
        { label: "Escalate", value: "escalate" },
        { label: "Use fallback", value: "fallback" },
      ]}
      value={value}
    />
  );
}

function ConfigurationFields({
  picker,
  title,
  value,
  onChange,
}: {
  picker: RoutingPicker;
  title: string;
  value: ModelRoutingConfiguration;
  onChange: (configuration: ModelRoutingConfiguration) => void;
}) {
  const { benchmarksHref, catalog, disabled, options } = picker;
  const key = value.experimentId ? routingConfigurationKey(value) : "";
  const selected = findReference(options, key);
  return (
    <fieldset className="min-w-0 rounded-content border border-border p-3">
      <legend className="px-1 text-sm font-medium">{title}</legend>
      <div className="space-y-2">
        <ReferencePicker
          catalog={catalog}
          kind="routing"
          disabled={disabled}
          label={title}
          options={options}
          value={key}
          empty="Choose a qualified configuration"
          unavailable="Qualification no longer available"
          onChange={(id) => {
            const option = findReference(options, id);
            if (option?.configuration && !option.labelOnly && !option.unavailable)
              onChange(option.configuration);
            if (!id) onChange(emptyConfiguration);
          }}
        />
        {key && (!selected || selected.unavailable) && benchmarksHref ? (
          <p className="type-annotation text-muted">
            Qualification no longer available. Choose a different configuration or{" "}
            <Link
              className="text-accent underline underline-offset-2"
              href={benchmarksHref}
              target="_blank"
              rel="noreferrer"
            >
              requalify in Benchmarks (new tab)
            </Link>
            .
          </p>
        ) : null}
      </div>
    </fieldset>
  );
}

function ThresholdFields({
  value,
  onChange,
}: {
  value: Constraints;
  onChange: (constraints: Constraints) => void;
}) {
  return (
    <fieldset className="min-w-0 rounded-content border border-border p-3">
      <legend className="px-1 text-sm font-medium">Evidence requirements</legend>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {thresholdFields.map(({ key, label, min, max, step, scale, required }) => {
          const threshold = value[key];
          return (
            <RoutingField key={key} label={label}>
              <input
                className="ui-input"
                type="number"
                min={min}
                max={max}
                step={step}
                required={required}
                value={threshold !== null && Number.isFinite(threshold) ? threshold / scale : ""}
                onChange={(event) => {
                  const number = event.target.valueAsNumber;
                  const next = scale === 100 ? Math.round(number * scale) : number;
                  onChange({
                    ...value,
                    [key]: required || event.target.value !== "" ? next : null,
                  });
                }}
              />
            </RoutingField>
          );
        })}
      </div>
    </fieldset>
  );
}

type RoutingPicker = {
  options: NamedReference[];
  catalog?: ReferencePickerCatalog;
  benchmarksHref?: string;
  disabled?: boolean;
};

function RuleFields({
  picker,
  value,
  onChange,
}: {
  picker: RoutingPicker;
  value: RoutingRule;
  onChange: (rule: RoutingRule) => void;
}) {
  const { onUnavailable } = value;
  return (
    <div className="space-y-3">
      <ConfigurationFields
        picker={picker}
        title="Primary configuration"
        value={value.configuration}
        onChange={(configuration) => onChange({ ...value, configuration })}
      />
      <ThresholdFields
        value={value.constraints}
        onChange={(constraints) => onChange({ ...value, constraints })}
      />
      <FailureChoice
        label="When the primary is unavailable"
        value={onUnavailable.kind}
        onChange={(kind) =>
          onChange({
            ...value,
            onUnavailable:
              kind === "fallback" ? { kind, configuration: emptyConfiguration } : { kind },
          })
        }
      />
      {onUnavailable.kind === "fallback" ? (
        <ConfigurationFields
          picker={picker}
          title="Rule fallback configuration"
          value={onUnavailable.configuration}
          onChange={(configuration) =>
            onChange({ ...value, onUnavailable: { ...onUnavailable, configuration } })
          }
        />
      ) : null}
    </div>
  );
}

function ItemOrder({
  name,
  index,
  count,
  move,
}: {
  name: string;
  index: number;
  count: number;
  move: (offset: -1 | 1) => void;
}) {
  return (
    <>
      <Button
        aria-label={"Move " + name + " up"}
        className="ui-button"
        disabled={index === 0}
        onClick={() => move(-1)}
        type="button"
      >
        Move up
      </Button>
      <Button
        aria-label={"Move " + name + " down"}
        className="ui-button"
        disabled={index + 1 === count}
        onClick={() => move(1)}
        type="button"
      >
        Move down
      </Button>
    </>
  );
}

type RoutingStage = { slug: string; name: string };

const scopeOptions = [
  { label: "One decision per session, from its first stage", value: "1" },
  { label: "One decision per stage, from each stage’s slug", value: "2" },
];

/** Under per-stage routing, the stage a task class slug routes, if any. */
function stageForSlug(stages: readonly RoutingStage[], slug: string) {
  return stages.find((stage) => stage.slug === slug);
}

function moveItem<T>(items: T[], index: number, offset: -1 | 1) {
  const target = index + offset;
  const next = items.slice();
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function ModelRoutingEditor({
  benchmarksHref,
  catalog,
  diagnostics = [],
  disabled,
  qualification,
  stages = [],
  value,
  onChange,
}: {
  benchmarksHref?: string;
  catalog?: ReferencePickerCatalog;
  /** Compiler diagnostics from the last validation; slug errors show by their class. */
  diagnostics?: readonly { path: readonly (string | number)[]; message: string }[];
  disabled?: boolean;
  qualification?: RoutingQualificationStatus;
  /** The definition's stages, in order. Per-stage routing matches classes to their slugs. */
  stages?: readonly RoutingStage[];
  value: ModelRoutingPolicy | undefined;
  onChange: (policy: ModelRoutingPolicy | undefined) => void;
}) {
  const id = useId();
  const stale = new Set(
    qualification?.targets
      .filter(({ reasons }) => reasons.length)
      .map(({ configuration }) => routingConfigurationKey(configuration)),
  );
  const picker: RoutingPicker = {
    catalog,
    benchmarksHref,
    disabled,
    options: (catalog?.options.routing ?? []).map((option) =>
      stale.has(option.id) ? { ...option, unavailable: true } : option,
    ),
  };
  const [expandedRule, setExpandedRule] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const focusNext = useRef<string>(null);
  const { taskClasses, rules, onUnmatched } = value ?? emptyPolicy;
  const perStage = value?.version === 2;
  // Name a stage that one of the classes actually routes, when there is one.
  const exampleStage =
    stages.find(({ slug }) => taskClasses.some((entry) => entry.slug === slug)) ?? stages[0];
  const usedClasses = new Set(rules.map(({ taskClassId }) => taskClassId));
  const unassigned = taskClasses.find(({ id }) => !usedClasses.has(id));

  useLayoutEffect(() => {
    if (!focusNext.current) return;
    document.getElementById(focusNext.current)?.focus();
    focusNext.current = null;
  }, [value]);

  const classInputId = (taskClassId: string) => id + "-class-" + taskClassId;
  const ruleToggleId = (ruleId: string) => id + "-rule-" + ruleId;
  const slugError = (index: number) =>
    diagnostics.find(
      ({ path }) =>
        path[0] === "modelRouting" &&
        path[1] === "taskClasses" &&
        path[2] === index &&
        path[3] === "slug",
    )?.message;

  function update(patch: Partial<ModelRoutingPolicy>) {
    onChange({ ...emptyPolicy, ...value, ...patch });
  }

  function addClass() {
    const next = policyFields.taskClasses.element.shape.id.parse(crypto.randomUUID());
    focusNext.current = classInputId(next);
    update({ taskClasses: [...taskClasses, { id: next, name: "", slug: "" }] });
  }

  function addRule() {
    if (!unassigned) return;
    const next = policyFields.rules.element.shape.id.parse(crypto.randomUUID());
    focusNext.current = ruleToggleId(next);
    setExpandedRule(next);
    update({
      rules: [
        ...rules,
        {
          id: next,
          taskClassId: unassigned.id,
          configuration: emptyConfiguration,
          constraints: initialConstraints,
          onUnavailable: { kind: "escalate" },
        },
      ],
    });
  }

  function updateRule(index: number, rule: RoutingRule) {
    update({ rules: rules.map((current, position) => (position === index ? rule : current)) });
  }

  return (
    <div className="min-w-0 space-y-4">
      {!value ? (
        <Button
          className="ui-button"
          id={id + "-add-policy"}
          onClick={() => {
            focusNext.current = id + "-add-class";
            onChange(emptyPolicy);
          }}
          type="button"
        >
          Add routing policy
        </Button>
      ) : (
        <>
          <SelectField
            label="Routing decisions"
            onValueChange={(next) => {
              const version = next === "2" ? 2 : 1;
              if (version === (value.version ?? 1)) return;
              // A per-stage policy always escalates a stage without a rule.
              update(version === 2 ? { version, onUnmatched: { kind: "escalate" } } : { version });
            }}
            options={scopeOptions}
            value={String(value.version)}
            wrap
          />
          <p className="type-secondary text-muted">
            {perStage
              ? `Each stage is routed by the rule for the task class with the same slug${
                  exampleStage
                    ? `: the ${exampleStage.name} stage by the rule for class ${exampleStage.slug}`
                    : ""
                }. A stage without a rule runs unrouted.`
              : "Match each task class to the slug of its first selected stage."}
            {benchmarksHref ? (
              <>
                {" "}
                Use{" "}
                <Link
                  className="text-accent underline underline-offset-2"
                  href={benchmarksHref}
                  prefetch={false}
                  rel="noreferrer"
                  target="_blank"
                >
                  Benchmarks (opens in a new tab)
                </Link>{" "}
                to apply a qualified configuration.
              </>
            ) : null}
          </p>
          <p className="sr-only" role="status">
            {announcement}
          </p>
          <fieldset className="min-w-0 space-y-3">
            <legend className="mb-2 text-sm font-medium">Task classes</legend>
            <ol className="space-y-3">
              {taskClasses.map((entry, index) => {
                const classLabel = entry.name || "task class " + (index + 1);
                const slugFieldId = modelRoutingClassSlugFieldId(index);
                const slugErrorId = slugFieldId + "-error";
                const slugMessage = slugError(index);
                return (
                  <li
                    className="min-w-0 space-y-3 rounded-content border border-border p-3"
                    key={entry.id}
                  >
                    <div className="grid gap-3 sm:grid-cols-2">
                      <RoutingField label="Task class name">
                        <input
                          className="ui-input"
                          id={classInputId(entry.id)}
                          maxLength={120}
                          onChange={(event) =>
                            update({
                              taskClasses: taskClasses.map((item) =>
                                item.id === entry.id ? { ...item, name: event.target.value } : item,
                              ),
                            })
                          }
                          value={entry.name}
                        />
                      </RoutingField>
                      <div className="min-w-0 space-y-1.5">
                        {perStage ? (
                          <SelectField
                            aria-describedby={slugMessage ? slugErrorId : undefined}
                            aria-invalid={slugMessage ? true : undefined}
                            emptyOption={{ label: "Choose a stage", value: "" }}
                            id={slugFieldId}
                            label="Stage routed by this class"
                            onValueChange={(slug) => {
                              const stage = stageForSlug(stages, slug);
                              if (!stage) return;
                              update({
                                taskClasses: taskClasses.map((item) =>
                                  item.id === entry.id
                                    ? { ...item, slug, name: item.name || stage.name }
                                    : item,
                                ),
                              });
                            }}
                            options={[
                              ...(entry.slug && !stageForSlug(stages, entry.slug)
                                ? [
                                    {
                                      disabled: true,
                                      label: `${entry.slug} (no stage uses this slug)`,
                                      value: entry.slug,
                                    },
                                  ]
                                : []),
                              ...stages.map(({ name, slug }) => ({
                                disabled: taskClasses.some(
                                  (item) => item.id !== entry.id && item.slug === slug,
                                ),
                                label: `${name} (${slug})`,
                                value: slug,
                              })),
                            ]}
                            value={entry.slug}
                            wrap
                          />
                        ) : (
                          <RoutingField label="Task class slug">
                            <input
                              aria-describedby={slugMessage ? slugErrorId : undefined}
                              aria-invalid={slugMessage ? true : undefined}
                              className="ui-input font-mono"
                              id={slugFieldId}
                              maxLength={64}
                              onChange={(event) =>
                                update({
                                  taskClasses: taskClasses.map((item) =>
                                    item.id === entry.id
                                      ? { ...item, slug: event.target.value }
                                      : item,
                                  ),
                                })
                              }
                              value={entry.slug}
                            />
                          </RoutingField>
                        )}
                        {slugMessage ? (
                          <p className="text-xs font-medium text-danger" id={slugErrorId}>
                            {slugMessage}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <ItemOrder
                        name={classLabel}
                        index={index}
                        count={taskClasses.length}
                        move={(offset) => {
                          focusNext.current = classInputId(entry.id);
                          setAnnouncement(
                            "Moved " + classLabel + " to position " + (index + offset + 1) + ".",
                          );
                          update({ taskClasses: moveItem(taskClasses, index, offset) });
                        }}
                      />
                      <Button
                        aria-label={
                          "Remove " +
                          classLabel +
                          (usedClasses.has(entry.id) ? " and its rule" : "")
                        }
                        className="ui-button"
                        onClick={() => {
                          focusNext.current = id + "-add-class";
                          update({
                            taskClasses: taskClasses.filter(({ id }) => id !== entry.id),
                            rules: rules.filter(({ taskClassId }) => taskClassId !== entry.id),
                          });
                        }}
                        type="button"
                      >
                        {usedClasses.has(entry.id) ? "Remove class and rule" : "Remove class"}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ol>
            <Button
              className="ui-button"
              disabled={taskClasses.length >= 100}
              id={id + "-add-class"}
              onClick={addClass}
              type="button"
            >
              Add task class
            </Button>
          </fieldset>
          <fieldset className="min-w-0 space-y-3">
            <legend className="mb-2 text-sm font-medium">Routing rules</legend>
            <ol className="space-y-3">
              {rules.map((rule, index) => {
                const expanded = expandedRule === rule.id;
                const className = taskClasses.find(({ id }) => id === rule.taskClassId)?.name;
                const ruleLabel = className ? className + " rule" : "routing rule " + (index + 1);
                const detailsId = ruleToggleId(rule.id) + "-details";
                return (
                  <li
                    className="min-w-0 space-y-3 rounded-content border border-border p-3"
                    key={rule.id}
                  >
                    <div className="grid gap-3 sm:grid-cols-2">
                      <SelectField
                        label="Rule task class"
                        onValueChange={(next) => {
                          const match = taskClasses.find(({ id }) => id === next);
                          if (match && match.id !== rule.taskClassId) {
                            updateRule(index, { ...rule, taskClassId: match.id });
                          }
                        }}
                        options={taskClasses
                          .filter(({ id }) => id === rule.taskClassId || !usedClasses.has(id))
                          .map(({ id, name, slug }) => {
                            const label = name || slug || "Unnamed task class";
                            if (!perStage) return { label, value: id };
                            const stage = stageForSlug(stages, slug);
                            return {
                              label: stage
                                ? `${label} · routes the ${stage.name} stage`
                                : `${label} · matches no stage`,
                              value: id,
                            };
                          })}
                        value={rule.taskClassId}
                        wrap
                      />
                      {rule.configuration.modelKey ? (
                        <p className="type-secondary min-w-0 self-end break-words text-muted">
                          {displayedReference(
                            findReference(
                              picker.options,
                              routingConfigurationKey(rule.configuration),
                            ),
                            "Qualification no longer available",
                          )}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        aria-controls={expanded ? detailsId : undefined}
                        aria-expanded={expanded}
                        aria-label={(expanded ? "Hide " : "Edit ") + ruleLabel}
                        className="ui-button"
                        id={ruleToggleId(rule.id)}
                        onClick={() => setExpandedRule(expanded ? null : rule.id)}
                        type="button"
                      >
                        {expanded ? "Hide rule details" : "Edit rule details"}
                      </Button>
                      <ItemOrder
                        name={ruleLabel}
                        index={index}
                        count={rules.length}
                        move={(offset) => {
                          focusNext.current = ruleToggleId(rule.id);
                          setAnnouncement(
                            "Moved " + ruleLabel + " to position " + (index + offset + 1) + ".",
                          );
                          update({ rules: moveItem(rules, index, offset) });
                        }}
                      />
                      <Button
                        aria-label={"Remove " + ruleLabel}
                        className="ui-button"
                        onClick={() => {
                          focusNext.current = id + "-add-rule";
                          update({ rules: rules.filter(({ id }) => id !== rule.id) });
                        }}
                        type="button"
                      >
                        Remove rule
                      </Button>
                    </div>
                    {expanded ? (
                      <div id={detailsId}>
                        <RuleFields
                          picker={picker}
                          value={rule}
                          onChange={(next) => updateRule(index, next)}
                        />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>
            <Button
              className="ui-button"
              disabled={!unassigned}
              id={id + "-add-rule"}
              onClick={addRule}
              type="button"
            >
              Add routing rule
            </Button>
          </fieldset>
          {perStage ? (
            <p className="type-secondary text-muted">
              A stage without a rule, or whose rule escalates, runs unrouted on the definition
              agent. Run Inspector shows why an escalated stage ran unrouted; a stage without a rule
              records no routing decision.
            </p>
          ) : (
            <FailureChoice
              label="When no rule matches"
              value={onUnmatched.kind}
              onChange={(kind) =>
                update({
                  onUnmatched:
                    kind === "fallback"
                      ? { kind, configuration: emptyConfiguration, constraints: initialConstraints }
                      : { kind },
                })
              }
            />
          )}
          {!perStage && onUnmatched.kind === "fallback" ? (
            <>
              <ConfigurationFields
                picker={picker}
                title="Unmatched-task fallback configuration"
                value={onUnmatched.configuration}
                onChange={(configuration) =>
                  update({ onUnmatched: { ...onUnmatched, configuration } })
                }
              />
              <ThresholdFields
                value={onUnmatched.constraints}
                onChange={(constraints) => update({ onUnmatched: { ...onUnmatched, constraints } })}
              />
            </>
          ) : null}
          <Button
            className="ui-button"
            onClick={() => {
              focusNext.current = id + "-add-policy";
              onChange(undefined);
            }}
            type="button"
          >
            Remove routing policy
          </Button>
        </>
      )}
    </div>
  );
}

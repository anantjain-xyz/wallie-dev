"use client";

import { useEffect, useState, type ReactNode } from "react";

import { ContentSection } from "@/components/ui/page-sections";
import { EditableCombobox } from "@/components/ui/editable-combobox";
import { SelectField } from "@/components/ui/select";
import {
  factoryAutomationDefinitionSchema,
  type FactoryAutomationDefinition,
} from "@/lib/factory-automations/contracts";
import {
  automationTriggerKindSchema,
  type AutomationSetupOptions,
  type AutomationTriggerKind,
} from "@/lib/factory-automations/operator-contracts";

import { automationPullRequestActionOptions, automationTriggerLabels } from "./automation-labels";
import {
  AutomationLinearMapping,
  linearKinds,
  useAutomationLinearCatalog,
} from "./automation-linear-catalog";
import { AutomationLinearFilter, AutomationRepositoryField } from "./automation-resource-fields";

const triggerOptions = automationTriggerKindSchema.options.map((value) => ({
  value,
  label: automationTriggerLabels[value],
}));

const scheduleOptions = [
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Weekdays" },
  { value: "hourly", label: "Every hour" },
  { value: "custom", label: "Custom cron" },
];

const timeZoneOptions = [
  "Etc/UTC",
  "America/Los_Angeles",
  "America/New_York",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Kolkata",
  "Asia/Tokyo",
  "Australia/Sydney",
].map((zone) => ({ value: zone, label: zone }));

function scheduleDefaults(cron: string | undefined) {
  if (!cron) return { cadence: "daily", time: "09:00" };
  if (cron === "0 * * * *") return { cadence: "hourly", time: "09:00" };
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5)$/.exec(cron);
  if (!match) return { cadence: "custom", time: "09:00" };
  const [, minute, hour, days] = match;
  return {
    cadence: days === "*" ? "daily" : "weekdays",
    time: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`,
  };
}

function ScheduleFields({
  initial,
  changed,
  disabled,
}: {
  initial: Extract<FactoryAutomationDefinition["trigger"], { kind: "schedule" }> | undefined;
  changed: () => void;
  disabled: boolean;
}) {
  const defaults = scheduleDefaults(initial?.cron);
  const [cadence, setCadence] = useState(defaults.cadence);
  const [localTime, setLocalTime] = useState(defaults.time);
  const [customCron, setCustomCron] = useState(initial?.cron ?? "");
  const [timeZone, setTimeZone] = useState(initial?.timeZone ?? "Etc/UTC");
  const [filterTimeZones, setFilterTimeZones] = useState(false);
  const timeZoneQuery = filterTimeZones ? timeZone.trim().toLowerCase() : "";

  return (
    <>
      <SelectField
        name="cadence"
        label="Schedule"
        required
        disabled={disabled}
        options={scheduleOptions}
        value={cadence}
        onValueChange={(value) => {
          setCadence(value);
          changed();
        }}
      />
      {cadence === "custom" ? (
        <label className="block min-w-0 space-y-1.5">
          <span className="ui-label">Cron expression</span>
          <input
            className="ui-input font-mono"
            name="cron"
            required
            maxLength={120}
            placeholder="0 9 * * 1-5"
            value={customCron}
            onChange={(event) => setCustomCron(event.currentTarget.value)}
          />
          <span className="block text-xs text-muted">
            Five fields: minute, hour, day of month, month, day of week.
          </span>
        </label>
      ) : cadence !== "hourly" ? (
        <label className="block min-w-0 space-y-1.5">
          <span className="ui-label">Scheduled time</span>
          <input
            className="ui-input"
            name="localTime"
            type="time"
            required
            value={localTime}
            onChange={(event) => setLocalTime(event.currentTarget.value)}
          />
        </label>
      ) : null}
      <label className="block min-w-0 space-y-1.5">
        <span className="ui-label">Time zone</span>
        <EditableCombobox
          listboxLabel="Time zone suggestions"
          name="timeZone"
          maxLength={80}
          required
          disabled={disabled}
          value={timeZone}
          selectedValue={timeZone}
          options={
            timeZoneQuery
              ? timeZoneOptions.filter(({ value }) => value.toLowerCase().includes(timeZoneQuery))
              : timeZoneOptions
          }
          onOpenChange={(open) => {
            if (!open) setFilterTimeZones(false);
          }}
          onValueChange={(value) => {
            if (value === timeZone) return;
            setTimeZone(value);
            setFilterTimeZones(true);
            changed();
          }}
        />
      </label>
    </>
  );
}

function LineField({
  name,
  label,
  initial,
  required,
}: {
  name: string;
  label: string;
  initial?: string[];
  required?: boolean;
}) {
  return (
    <label className="block min-w-0 space-y-1.5">
      <span className="ui-label">{label}</span>
      <textarea
        className="ui-input min-h-20 w-full"
        name={name}
        rows={2}
        maxLength={3900}
        required={required}
        defaultValue={initial?.join("\n")}
      />
      <span className="block text-xs text-muted">
        {required ? "One per line." : "One per line. Leave blank for any."}
      </span>
    </label>
  );
}

function assignmentFor(
  value: string,
  setup: AutomationSetupOptions | null,
  initial?: FactoryAutomationDefinition,
) {
  if (value === "saved" && initial) {
    const { target, executionGrant, servicePrincipalId, budgetPayerMemberId, credentialBindingId } =
      initial;
    return { target, executionGrant, servicePrincipalId, budgetPayerMemberId, credentialBindingId };
  }
  const assignment = setup?.assignment;
  if (!assignment) return null;
  const {
    definitionRevisionId,
    agentId,
    executionGrant,
    servicePrincipalId,
    budgetPayerMemberId,
    credentialBindingId,
  } = assignment;
  const workflow = setup.workflows.find(({ id }) => id === value);
  if (value !== "agent" && !workflow) return null;
  const target = workflow
    ? ({
        kind: "workflow",
        definitionRevisionId,
        agentId,
        workflowId: workflow.id,
        workflowActivationId: workflow.activationId,
      } as const)
    : ({ kind: "agent", definitionRevisionId, agentId } as const);
  return { target, executionGrant, servicePrincipalId, budgetPayerMemberId, credentialBindingId };
}

export function readAutomationDraft(
  form: HTMLFormElement,
  setup: AutomationSetupOptions | null,
  initial?: FactoryAutomationDefinition,
) {
  const fields = new FormData(form);
  const get = (name: string) => String(fields.get(name) ?? "").trim();
  const list = (name: string) =>
    get(name)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  const assignment = assignmentFor(get("assignment"), setup, initial);
  const kind = get("trigger");
  const shared = { name: get("ruleName"), ...assignment };
  switch (kind) {
    case "schedule": {
      const [hour, minute] = get("localTime").split(":");
      const cadence = get("cadence");
      const cron =
        cadence === "hourly"
          ? "0 * * * *"
          : cadence === "custom"
            ? get("cron")
            : `${Number(minute)} ${Number(hour)} * * ${cadence === "weekdays" ? "1-5" : "*"}`;
      return factoryAutomationDefinitionSchema.safeParse({
        ...shared,
        trigger: { kind, cron, timeZone: get("timeZone") },
        filters: {},
      });
    }
    case "pull-request":
      return factoryAutomationDefinitionSchema.safeParse({
        ...shared,
        trigger: { kind, repositoryId: get("repositoryId") },
        filters: { actions: fields.getAll("actions"), baseBranches: list("baseBranches") },
      });
    default:
      return factoryAutomationDefinitionSchema.safeParse({
        ...shared,
        trigger: { kind },
        filters: {
          stateIds: list("stateIds"),
          teamIds: list("teamIds"),
          projectIds: list("projectIds"),
        },
      });
  }
}

export function AutomationEditorFields({
  initial,
  setup,
  savedRepositoryName,
  disabled,
  changed,
  assignmentPanel,
  schedulePanel,
  targetBlocked = false,
  targetNotice,
}: {
  initial?: FactoryAutomationDefinition;
  setup: AutomationSetupOptions | null;
  savedRepositoryName?: string | null;
  disabled: boolean;
  changed: () => void;
  /** Read-only "Assignment for this draft" under step 2's sheet. */
  assignmentPanel?: ReactNode;
  /** Read-only "Next scheduled times" under step 1's sheet, shown for schedules. */
  schedulePanel?: ReactNode;
  /** No agent or workflow can be chosen: step 2 shows `targetNotice` instead of the field. */
  targetBlocked?: boolean;
  targetNotice?: ReactNode;
}) {
  const [kind, setKind] = useState<AutomationTriggerKind>(initial?.trigger.kind ?? "schedule");
  const { canDiscover, setEditorEnabled } = useAutomationLinearCatalog();
  useEffect(() => {
    if (kind !== "issue-state") return;
    setEditorEnabled(true);
    return () => setEditorEnabled(false);
  }, [kind, setEditorEnabled]);
  const trigger = initial?.trigger;
  const filters = initial?.filters;
  const schedule = trigger?.kind === "schedule" ? trigger : undefined;
  const pullRequest = filters && "actions" in filters ? filters : undefined;
  const linear = filters && "stateIds" in filters ? filters : undefined;
  const savedRepository = trigger?.kind === "pull-request" ? trigger.repositoryId : undefined;
  const selectedAssignment = setup?.assignment;
  const activeTarget =
    initial?.target.kind === "workflow"
      ? setup?.workflows.find(
          ({ id, activationId }) =>
            initial.target.kind === "workflow" &&
            initial.target.workflowId === id &&
            initial.target.workflowActivationId === activationId,
        )
      : undefined;
  const assignmentMatches =
    selectedAssignment &&
    initial?.target.definitionRevisionId === selectedAssignment.definitionRevisionId &&
    initial.target.agentId === selectedAssignment.agentId &&
    initial.executionGrant.id === selectedAssignment.executionGrant.id &&
    initial.executionGrant.version === selectedAssignment.executionGrant.version &&
    initial.servicePrincipalId === selectedAssignment.servicePrincipalId &&
    initial.budgetPayerMemberId === selectedAssignment.budgetPayerMemberId &&
    initial.credentialBindingId === selectedAssignment.credentialBindingId;
  const matchesCurrent = assignmentMatches && (initial.target.kind === "agent" || activeTarget);
  const assignments = [
    ...(initial && !matchesCurrent ? [{ value: "saved", label: "Saved assignment" }] : []),
    ...(selectedAssignment
      ? [{ value: "agent", label: `Agent: ${selectedAssignment.agentName}` }]
      : []),
    ...(setup?.workflows.map(({ id, name }) => ({ value: id, label: `Workflow: ${name}` })) ?? []),
  ];

  return (
    <fieldset className="min-w-0 space-y-10" disabled={disabled}>
      <legend className="sr-only">Automation fields</legend>
      <ContentSection
        description="Name the automation, choose the event that starts a session, and say which events count."
        headingId="automation-trigger-h"
        id="automation-trigger"
        number={1}
        title="Trigger"
      >
        <div className="ui-sheet min-w-0 space-y-5 p-4 sm:p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block min-w-0 space-y-1.5">
              <span className="ui-label">Automation name</span>
              <input
                className="ui-input w-full"
                maxLength={120}
                name="ruleName"
                required
                defaultValue={initial?.name}
              />
            </label>
            <SelectField
              name="trigger"
              label="Trigger"
              required
              disabled={disabled}
              options={triggerOptions.map((option) => ({
                ...option,
                disabled: option.value === "issue-state" && !canDiscover && !linear,
              }))}
              value={kind}
              onValueChange={(value) => {
                setKind(automationTriggerKindSchema.parse(value));
                changed();
              }}
              wrap
            />
            {!canDiscover && !linear ? (
              <p className="text-xs text-muted sm:col-span-2">
                Ask a workspace owner or admin to set up a Linear issue-state automation.
              </p>
            ) : null}
          </div>
          {kind === "schedule" ? (
            <div className="grid gap-4 border-t border-border pt-5 sm:grid-cols-2">
              <ScheduleFields initial={schedule} changed={changed} disabled={disabled} />
            </div>
          ) : null}
          {kind === "pull-request" ? (
            <>
              <div className="grid gap-4 border-t border-border pt-5 sm:grid-cols-2">
                <AutomationRepositoryField
                  label="Trigger repository"
                  disabled={disabled}
                  repositories={setup?.repositories ?? []}
                  initial={savedRepository}
                  savedName={savedRepositoryName}
                  changed={changed}
                />
              </div>
              <ConditionsBlock>
                <fieldset className="min-w-0 space-y-2">
                  <legend className="ui-label">Pull request actions</legend>
                  <div className="flex flex-wrap gap-x-5 gap-y-2 pt-1.5">
                    {automationPullRequestActionOptions.map(({ value, label }) => (
                      <label className="inline-flex items-center gap-2 text-sm" key={value}>
                        <input
                          name="actions"
                          type="checkbox"
                          value={value}
                          defaultChecked={pullRequest?.actions.includes(value)}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                  <p className="text-xs text-muted">Leave all unchecked for any action.</p>
                </fieldset>
                <div className="grid gap-4 sm:grid-cols-2">
                  <LineField
                    name="baseBranches"
                    label="Base branches"
                    initial={pullRequest?.baseBranches}
                  />
                </div>
              </ConditionsBlock>
            </>
          ) : null}
          {kind === "issue-state" ? (
            <>
              <div className="border-t border-border pt-5">
                <AutomationLinearMapping />
              </div>
              <ConditionsBlock>
                <div className="grid gap-4 sm:grid-cols-2">
                  {linearKinds.map((kind) => (
                    <AutomationLinearFilter
                      key={kind}
                      kind={kind}
                      initial={linear?.[`${kind}Ids`]}
                      disabled={disabled}
                      changed={changed}
                    />
                  ))}
                </div>
              </ConditionsBlock>
            </>
          ) : null}
        </div>
        {kind === "schedule" ? schedulePanel : null}
      </ContentSection>
      <ContentSection
        description="What each matching event starts. The choices come from the published runtime release."
        headingId="automation-target-h"
        id="automation-target"
        number={2}
        title="Agent or workflow"
      >
        <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
          {targetNotice}
          {targetBlocked ? null : (
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField
                name="assignment"
                label="Agent or workflow"
                required
                disabled={disabled}
                options={assignments}
                defaultValue={
                  matchesCurrent ? (activeTarget?.id ?? "agent") : initial ? "saved" : undefined
                }
                fallbackLabel={
                  assignments.length
                    ? "Choose an agent or workflow"
                    : "No approved agent or workflow available"
                }
                onValueChange={changed}
                wrap
              />
            </div>
          )}
        </div>
        {assignmentPanel}
      </ContentSection>
    </fieldset>
  );
}

function ConditionsBlock({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-4 border-t border-border pt-5">
      <div>
        <h3 className="text-sm font-semibold text-foreground">Conditions</h3>
        <p className="type-annotation text-muted">
          An event starts a session only when it matches every condition.
        </p>
      </div>
      {children}
    </div>
  );
}

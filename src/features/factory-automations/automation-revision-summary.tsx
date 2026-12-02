"use client";

import { SectionPanel } from "@/components/ui/page-sections";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import type { FactoryAutomationDefinition } from "@/lib/factory-automations/contracts";

import { automationPullRequestActionOptions, automationTriggerLabels } from "./automation-labels";
import {
  AutomationLinearMapping,
  linearKinds,
  useAutomationLinearCatalog,
} from "./automation-linear-catalog";
import { linearLabel, linearValueLabel } from "./automation-resource-fields";

export function AutomationRevisionSummary({
  trigger,
  filters,
  target,
  grantVersion,
  names,
}: Pick<FactoryAutomationDefinition, "trigger" | "filters" | "target"> & {
  grantVersion: number;
  names: { agent: string | null; workflow: string | null; repository: string | null };
}) {
  const linear = useAutomationLinearCatalog();
  return (
    <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
      <MetadataList className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <MetadataItem label="Trigger" value={automationTriggerLabels[trigger.kind]} />
        {trigger.kind === "schedule" ? (
          <>
            <MetadataItem label="Cron expression" value={trigger.cron} monospace />
            <MetadataItem label="Time zone" value={trigger.timeZone} />
            <MetadataItem label="Filters" value="None" />
          </>
        ) : null}
        {trigger.kind === "pull-request" && "actions" in filters ? (
          <>
            <MetadataItem
              label="Repository"
              value={names.repository ?? "Saved repository name unavailable"}
            />
            <MetadataItem
              label="Pull request actions"
              value={
                filters.actions
                  .map(
                    (action) =>
                      automationPullRequestActionOptions.find(({ value }) => value === action)
                        ?.label ?? action,
                  )
                  .join(", ") || "Any action"
              }
            />
            <MetadataItem
              label="Base branches"
              value={
                <span className="break-words">
                  {filters.baseBranches.join(", ") || "Any branch"}
                </span>
              }
            />
          </>
        ) : null}
        {trigger.kind === "issue-state" && "stateIds" in filters
          ? linearKinds.map((kind) => {
              const ids = filters[`${kind}Ids`];
              return (
                <MetadataItem
                  key={kind}
                  label={`${linearLabel[kind]}s`}
                  value={
                    <span className="break-words">
                      {ids.map((id) => linearValueLabel(linear, kind, id)).join(", ") ||
                        `Any ${kind}`}
                    </span>
                  }
                />
              );
            })
          : null}
      </MetadataList>
      <MetadataList className="grid gap-x-6 gap-y-3 border-t border-border pt-4 sm:grid-cols-2">
        <MetadataItem label="Assigned agent" value={names.agent ?? "Agent name unavailable"} />
        {target.kind === "workflow" ? (
          <MetadataItem
            label="Assigned workflow"
            value={names.workflow ?? "Workflow name unavailable"}
          />
        ) : null}
        <MetadataItem label="Target kind" value={target.kind === "agent" ? "Agent" : "Workflow"} />
        <MetadataItem label="Execution grant" value={`Version ${grantVersion}`} />
      </MetadataList>
      {linear.mapping ? (
        <div className="border-t border-border pt-4">
          <AutomationLinearMapping />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Step 2's read-only panel: what the saved draft starts. Shows the saved
 * revision, not unsaved edits.
 */
export function AutomationAssignmentPanel({
  grantVersion,
  names,
  revision,
  target,
}: {
  grantVersion: number;
  names: { agent: string | null; workflow: string | null };
  revision: number;
  target: FactoryAutomationDefinition["target"];
}) {
  return (
    <SectionPanel
      readOnly
      tagline={`Saved draft · Revision ${revision}`}
      title="Assignment for this draft"
    >
      <div className="ui-sheet min-w-0 p-4 sm:p-5">
        <MetadataList className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <MetadataItem label="Agent" value={names.agent ?? "Agent name unavailable"} />
          {target.kind === "workflow" ? (
            <MetadataItem label="Workflow" value={names.workflow ?? "Workflow name unavailable"} />
          ) : null}
          <MetadataItem label="Execution grant" value={`Version ${grantVersion}`} />
        </MetadataList>
      </div>
    </SectionPanel>
  );
}

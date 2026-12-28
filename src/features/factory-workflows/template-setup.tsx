"use client";

import { Button } from "@/components/ui/button";
import type { WorkflowEditorCatalog } from "@/lib/factory-workflows/authoring-contracts";
import {
  materializeWorkflowTemplate,
  workflowCodeTemplateDefaultAttempts,
  type WorkflowTemplateRevision,
  type WorkflowTemplateRole,
} from "@/lib/factory-workflows/workflow-templates";

import { defaultDelegationPolicy, type WorkflowGraphDraft } from "./editor-graph";
import { foremanModelsDescription, WorkflowOptions } from "./editor-fields";
import type { TemplateRoles } from "./editor-recovery";

const reviewRuleIds = ["scope", "validation"];
const roleDescriptions: Partial<Record<keyof TemplateRoles, string>> = {
  foreman: foremanModelsDescription,
  reviewer: `The prompt must explain the rule keys ${reviewRuleIds.map((rule) => `“${rule}”`).join(" and ")}. You can change the keys in the review step.`,
};

type Profile = WorkflowEditorCatalog["profiles"][number];

function resolveRole(profile: Profile | undefined): WorkflowTemplateRole | undefined {
  if (!profile?.templateRole) return undefined;
  return {
    promptRevisionId: profile.templateRole.promptRevisionId,
    profile: { definitionRevisionId: profile.id, definitionDigest: profile.digest },
  };
}

/** The Template roles sheet: the role pickers and "Use template in draft". The editor titles it. */
export function TemplateSetup({
  template,
  choices,
  disabled,
  roles,
  setRoles,
  settingsHref,
  loadMore,
  apply,
}: {
  template: WorkflowTemplateRevision;
  choices: WorkflowEditorCatalog;
  disabled: boolean;
  roles: TemplateRoles;
  setRoles: (roles: TemplateRoles) => void;
  settingsHref?: string;
  loadMore: (catalog: "profiles" | "prompts") => void;
  apply: (graph: WorkflowGraphDraft) => void;
}) {
  const { id } = template;
  const needsForeman = id !== "scoped-fix";
  const needsReview = id !== "incident-analysis";
  const { templateSource, grant } = choices;
  const blocked =
    !templateSource || !grant
      ? "Publish a definition with a named agent, repository, and execution grant."
      : id === "product-delivery" && !templateSource.canDraftProductScope
        ? "Product delivery requires one specification stage and a delivery policy compatible with that stage."
        : needsReview && !templateSource.hasRequiredEvidence
          ? "Pin a delivery policy with required validation evidence before using this template."
          : null;
  const eligibleProfiles = choices.profiles.filter(({ templateRole }) => !!templateRole);
  const foremanProfiles = eligibleProfiles.filter(
    ({ templateRole }) => templateRole?.canRunForeman,
  );
  const foreman = resolveRole(foremanProfiles.find((profile) => profile.id === roles.foreman));
  const implementation = resolveRole(
    eligibleProfiles.find((profile) => profile.id === roles.implementation),
  );
  const supporting = resolveRole(eligibleProfiles.find((profile) => profile.id === roles.support));
  const reviewer = choices.prompts.find((prompt) => prompt.id === roles.reviewer);
  const canApply =
    !blocked &&
    (!needsForeman || !!foreman) &&
    (!needsReview || (!!implementation && !!supporting && !!reviewer));

  function build() {
    if (!canApply || !templateSource || !grant) return;
    const base = {
      grant,
      budget:
        id === "incident-analysis"
          ? { ...defaultDelegationPolicy, maxChildren: 1, maxConcurrentChildren: 1 }
          : {
              ...defaultDelegationPolicy,
              maxAttempts: workflowCodeTemplateDefaultAttempts[id],
            },
      finalApprovers: {
        anyoneCanApprove: templateSource.anyoneCanApprove,
        memberIds: templateSource.approverMemberIds,
      },
    };
    if (id === "incident-analysis" && foreman) {
      apply(materializeWorkflowTemplate({ ...base, templateId: id, foreman }));
      return;
    }
    if (!implementation || !supporting || !reviewer) return;
    const code = {
      ...base,
      implementation,
      supporting,
      reviewer: { promptRevisionId: reviewer.id, ruleIds: reviewRuleIds },
    };
    if (id === "product-delivery" && foreman) {
      apply(materializeWorkflowTemplate({ ...code, templateId: id, foreman }));
    } else if (id === "scoped-fix") {
      apply(materializeWorkflowTemplate({ ...code, templateId: id }));
    }
  }

  const settings = settingsHref ? (
    <a className="underline underline-offset-4" href={settingsHref}>
      Open Runtime &amp; Releases
    </a>
  ) : null;
  const roleOptions = [
    ...(needsForeman
      ? [
          {
            key: "foreman" as const,
            label: "Foreman profile",
            empty: "Choose an activated Codex or OpenCode + OpenRouter profile",
            options: foremanProfiles,
          },
        ]
      : []),
    ...(needsReview
      ? [
          {
            key: "implementation" as const,
            label: "Implementation profile",
            empty: "Choose a required branch profile",
            options: eligibleProfiles,
          },
          {
            key: "support" as const,
            label: "Support profile",
            empty: "Choose an optional branch profile",
            options: eligibleProfiles,
          },
          {
            key: "reviewer" as const,
            label: "Reviewer prompt revision",
            empty: "Choose a reviewer prompt",
            options: choices.prompts,
          },
        ]
      : []),
  ];

  return (
    <div className="ui-sheet grid min-w-0 gap-4 p-4 sm:p-5">
      {templateSource ? (
        <p className="type-secondary text-muted">
          Preparation and approval policy · {templateSource.label}
        </p>
      ) : null}
      {blocked ? (
        <p className="text-sm text-muted">
          {blocked}{" "}
          {settings ??
            "Ask a workspace owner or admin to update the definition in Runtime & Releases."}
        </p>
      ) : null}
      {!blocked ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            {roleOptions.map(({ key, label, empty, options }) => (
              <WorkflowOptions
                key={key}
                label={label}
                description={roleDescriptions[key]}
                path={["template", key]}
                diagnostics={[]}
                options={options}
                empty={empty}
                disabled={disabled}
                value={roles[key]}
                change={(value) => setRoles({ ...roles, [key]: value })}
                reference={{
                  hasMore: !!choices.nextCursors[key === "reviewer" ? "prompts" : "profiles"],
                }}
              />
            ))}
          </div>
          {eligibleProfiles.length === 0 || (needsForeman && foremanProfiles.length === 0) ? (
            <p className="text-sm text-muted">
              {choices.nextCursors.profiles ? (
                "No compatible profiles are loaded. Load more execution profiles."
              ) : (
                <>
                  No compatible profiles are available.{" "}
                  {settings ?? "Ask a workspace owner or admin to configure one."}
                </>
              )}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {choices.nextCursors.profiles ? (
              <Button
                type="button"
                className="ui-button"
                disabled={disabled}
                onClick={() => loadMore("profiles")}
              >
                Load more execution profiles
              </Button>
            ) : null}
            {needsReview && choices.nextCursors.prompts ? (
              <Button
                type="button"
                className="ui-button"
                disabled={disabled}
                onClick={() => loadMore("prompts")}
              >
                Load more prompt revisions
              </Button>
            ) : null}
            <Button
              type="button"
              className={canApply ? "ui-button-primary" : "ui-button"}
              disabled={disabled || !canApply}
              onClick={build}
            >
              Use template in draft
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

import Link from "next/link";
import type { ReactNode } from "react";

import { AGENT_PROVIDER_LABELS } from "@/components/shared/agent-provider-options";
import { PageContainer, PageHeader, PageSection } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import type { FactoryOverviewData } from "@/features/factories/factory-overview-data";
import {
  workspaceAgentsPath,
  workspaceAutomationPreviewPath,
  workspaceContextPath,
  workspaceFactoryDefinitionPath,
  workspaceGovernancePath,
  workspaceMemoryPath,
  workspaceScorersPath,
  workspaceWorkflowDetailPath,
  workspaceWorkflowsPath,
} from "@/lib/routes";

const sandboxLabels: Record<string, string> = {
  vercel: "Vercel Sandbox",
  e2b: "E2B",
  daytona: "Daytona",
};

function countLabel(count: number | null, singular: string, plural: string, hasMore = false) {
  if (count === null) return "Unavailable";
  const suffix = hasMore ? "+" : "";
  return `${count}${suffix} ${count === 1 && !hasMore ? singular : plural}`;
}

function formatProvider(provider: string) {
  return provider in AGENT_PROVIDER_LABELS
    ? AGENT_PROVIDER_LABELS[provider as keyof typeof AGENT_PROVIDER_LABELS]
    : provider;
}

function BlueprintStep({
  detail,
  href,
  meta,
  step,
  title,
}: {
  detail: string;
  href?: string;
  meta: string;
  step: string;
  title: string;
}) {
  const inner = (
    <>
      <span className="type-annotation text-muted">{step}</span>
      <span className="mt-1 block text-sm font-semibold text-foreground">{title}</span>
      <span className="type-secondary mt-1 block text-muted">{detail}</span>
      <span className="type-annotation mt-2 block font-medium text-foreground">{meta}</span>
    </>
  );

  if (!href) {
    return <div className="min-w-0 p-4">{inner}</div>;
  }

  return (
    <Link
      className="block min-w-0 p-4 transition-colors hover:bg-control-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
      href={href}
      prefetch={false}
    >
      {inner}
    </Link>
  );
}

function AssetRow({
  description,
  href,
  meta,
  title,
}: {
  description: string;
  href?: string;
  meta: string;
  title: string;
}) {
  const content = (
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <div className="min-w-0">
        <span className="font-medium text-foreground">{title}</span>
        <p className="type-secondary mt-0.5 text-muted">{description}</p>
      </div>
      <span className="type-secondary shrink-0 text-muted">{meta}</span>
    </div>
  );

  if (!href) {
    return <li className="px-4 py-3.5">{content}</li>;
  }

  return (
    <li>
      <Link
        className="block px-4 py-3.5 transition-colors hover:bg-control-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
        href={href}
        prefetch={false}
      >
        {content}
      </Link>
    </li>
  );
}

export function FactoryOverviewView({
  canManageDefinition,
  data,
  factory,
  factorySelector,
  workspaceSlug,
}: {
  canManageDefinition: boolean;
  data: FactoryOverviewData;
  factory: FactorySelectionOption;
  factorySelector?: ReactNode;
  workspaceSlug: string;
}) {
  const factoryQuery = { factory: factory.id };
  const runtimeHref = canManageDefinition
    ? workspaceFactoryDefinitionPath(workspaceSlug, factoryQuery)
    : undefined;
  const stagesHref = runtimeHref ? `${runtimeHref}#definition-field-stages` : undefined;
  const workflowsHref = factory.canManage
    ? workspaceWorkflowsPath(workspaceSlug, factoryQuery)
    : undefined;
  const automationsHref = factory.canManage
    ? workspaceAutomationPreviewPath(workspaceSlug, factoryQuery)
    : undefined;
  const agentsHref = workspaceAgentsPath(workspaceSlug, factoryQuery);
  const contextHref = factory.canManage
    ? workspaceContextPath(workspaceSlug, factoryQuery)
    : undefined;
  const memoryHref = factory.canManage
    ? workspaceMemoryPath(workspaceSlug, factoryQuery)
    : undefined;
  const scorersHref = workspaceScorersPath(workspaceSlug, factoryQuery);
  const accessHref = factory.canManage
    ? workspaceGovernancePath(workspaceSlug, factoryQuery)
    : undefined;

  const { published } = data;
  const stageSummary = data.defaultStageNames.length
    ? data.defaultStageNames.join(" → ")
    : "Stages not configured";

  const triggerMeta = !factory.canManage
    ? "Manual launch"
    : data.automations === null
      ? "Manual launch"
      : data.automations.activeCount > 0
        ? `${countLabel(data.automations.activeCount, "active rule", "active rules", data.automations.hasMore)}`
        : data.automations.total > 0
          ? `${countLabel(data.automations.total, "draft rule", "draft rules", data.automations.hasMore)}`
          : "Manual launch · No rules yet";

  const workflowMeta = !factory.canManage
    ? stageSummary
    : data.workflows === null
      ? stageSummary
      : data.workflows.total > 0
        ? `Default linear + ${countLabel(data.workflows.total, "custom workflow", "custom workflows", data.workflows.hasMore)}`
        : `Default linear (${stageSummary})`;

  const buildingBlocksParts = [
    countLabel(data.agentsCount, "agent", "agents"),
    countLabel(data.scorersCount, "scorer", "scorers"),
    ...(factory.canManage && data.contextCount !== null
      ? [countLabel(data.contextCount, "context doc", "context docs")]
      : []),
  ];

  const runtimeMeta = published
    ? [
        published.repositoryName ?? "Repository pinned",
        sandboxLabels[published.sandboxProvider] ?? published.sandboxProvider,
        `Release #${published.activationNumber}`,
      ].join(" · ")
    : data.hasDraft
      ? "Draft saved · Not published yet"
      : "Not published yet";

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        actions={
          <>
            {factorySelector}
            <Status
              value={published ? "healthy" : "needs_attention"}
              label={published ? `Release #${published.activationNumber}` : "Not published"}
              description={
                published
                  ? "This factory has an active published runtime release for new sessions."
                  : "Publish a factory definition in Runtime & Releases to activate sessions and workflows."
              }
            />
          </>
        }
        actionsRightOnDesktop
        description="How this factory turns issues into reviewed pull requests — explore each layer or jump in from the menu."
        eyebrow="Factory overview"
        title={factory.name}
      />

      <div className="space-y-8">
        {!published ? (
          <section
            aria-labelledby="factory-getting-started"
            className="ui-sheet space-y-3 border-s-[3px] border-s-warning p-4 sm:p-5"
          >
            <div className="space-y-1">
              <h2 className="type-section-title" id="factory-getting-started">
                Getting started
              </h2>
              <p className="type-secondary max-w-[68ch] text-muted">
                {canManageDefinition
                  ? data.hasDraft
                    ? "A draft is saved for this factory. Review, run the configuration check, and publish it in Runtime & Releases to activate sessions and custom workflows."
                    : "Configure a repository, sandbox, and default stages in Runtime & Releases, then publish the first release to start sessions and edit custom workflows."
                  : "This factory doesn’t have a published runtime release yet. Ask a workspace owner or admin to publish one in Runtime & Releases."}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {runtimeHref ? (
                <Link className="ui-button-primary" href={runtimeHref} prefetch={false}>
                  {data.hasDraft ? "Review & publish runtime" : "Configure & publish runtime"}
                </Link>
              ) : null}
              {workflowsHref ? (
                <Link className="ui-button" href={workflowsHref} prefetch={false}>
                  Open Workflows
                </Link>
              ) : null}
            </div>
          </section>
        ) : null}

        <PageSection
          tagline="Click any layer to inspect or configure how sessions run in this factory."
          title="How a session runs here"
        >
          <div className="ui-sheet grid divide-y divide-border sm:grid-cols-2 sm:divide-x lg:grid-cols-4 lg:divide-y-0">
            <BlueprintStep
              detail="Start manually or automatically from Linear, GitHub, or schedules."
              href={automationsHref}
              meta={triggerMeta}
              step="1. Trigger"
              title="Automations"
            />
            <BlueprintStep
              detail="Default linear stages or custom multi-step workflows."
              href={workflowsHref ?? stagesHref}
              meta={workflowMeta}
              step="2. Execution flow"
              title="Workflows"
            />
            <BlueprintStep
              detail="Reusable prompts, repo docs, learned notes, and rubrics."
              href={agentsHref}
              meta={buildingBlocksParts.join(" · ")}
              step="3. Building blocks"
              title="Agents & knowledge"
            />
            <BlueprintStep
              detail="Shared repository, sandbox, default model, grants, and releases."
              href={runtimeHref ?? accessHref}
              meta={runtimeMeta}
              step="4. Foundation"
              title="Runtime & Access"
            />
          </div>
        </PageSection>

        <div className="grid gap-8 lg:grid-cols-2">
          <PageSection
            actions={
              workflowsHref ? (
                <Link className="ui-button" href={workflowsHref} prefetch={false}>
                  Manage workflows
                </Link>
              ) : undefined
            }
            tagline="Execution flows available for new sessions in this factory."
            title="Workflows"
          >
            <div className="ui-sheet divide-y divide-border">
              <div className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">Default linear workflow</span>
                    <Status
                      value={published ? "healthy" : "not_started"}
                      label={published ? "Default" : "Not published"}
                    />
                  </div>
                  <p className="type-secondary text-muted">{stageSummary}</p>
                </div>
                {stagesHref ? (
                  <Link className="ui-button shrink-0" href={stagesHref} prefetch={false}>
                    Edit stages
                  </Link>
                ) : null}
              </div>

              {factory.canManage ? (
                data.workflows?.items.length ? (
                  <ul className="divide-y divide-border">
                    {data.workflows.items.map((workflow) => (
                      <li
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                        key={workflow.workflowId}
                      >
                        <div className="min-w-0">
                          <Link
                            className="font-medium text-foreground underline underline-offset-4 hover:text-accent wrap-anywhere"
                            href={workspaceWorkflowDetailPath(workspaceSlug, workflow.workflowId, {
                              factory: factory.id,
                            })}
                            prefetch={false}
                          >
                            {workflow.displayName}
                          </Link>
                        </div>
                        <Status
                          value={
                            workflow.publishedNumber
                              ? workflow.intake === "eligible"
                                ? "healthy"
                                : "needs_attention"
                              : "not_started"
                          }
                          label={
                            workflow.publishedNumber
                              ? `Published v${workflow.publishedNumber}`
                              : "Draft"
                          }
                        />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="type-secondary px-4 py-3.5 text-muted">
                    No custom workflows yet. Sessions use the default linear workflow unless you
                    publish a custom workflow.
                  </p>
                )
              ) : (
                <p className="type-secondary px-4 py-3.5 text-muted">
                  Custom workflows require factory manager access.
                </p>
              )}
            </div>
          </PageSection>

          <PageSection
            tagline="Versioned factory assets pinned by releases and workflows."
            title="Building blocks"
          >
            <ul className="ui-sheet divide-y divide-border">
              <AssetRow
                description="Reusable system prompts and agent personas."
                href={agentsHref}
                meta={
                  published
                    ? `${countLabel(data.agentsCount, "agent", "agents")} · ${published.pinnedImplementationAgent ? "Custom pinned" : "Using default"}`
                    : countLabel(data.agentsCount, "agent", "agents")
                }
                title="Agents"
              />
              {factory.canManage ? (
                <AssetRow
                  description="Repository documents synced from GitHub and pinned into runs."
                  href={contextHref}
                  meta={
                    published
                      ? `${countLabel(data.contextCount, "source", "sources")} · ${published.pinnedContextCount} pinned`
                      : countLabel(data.contextCount, "source", "sources")
                  }
                  title="Context"
                />
              ) : null}
              {factory.canManage ? (
                <AssetRow
                  description="Curated team notes learned across runs and approved for future sessions."
                  href={memoryHref}
                  meta={
                    data.memory
                      ? data.memory.pendingReviewCount > 0
                        ? `${data.memory.approvedCount} approved · ${data.memory.pendingReviewCount} awaiting review`
                        : `${countLabel(data.memory.approvedCount, "approved note", "approved notes")}`
                      : "Unavailable"
                  }
                  title="Memory"
                />
              ) : null}
              <AssetRow
                description="Evaluation rubrics that score run diffs, artifacts, and validation evidence."
                href={scorersHref}
                meta={
                  published
                    ? `${countLabel(data.scorersCount, "scorer", "scorers")} · ${published.pinnedScorersCount} pinned`
                    : countLabel(data.scorersCount, "scorer", "scorers")
                }
                title="Scorers"
              />
            </ul>
          </PageSection>
        </div>

        <PageSection
          actions={
            <div className="flex flex-wrap gap-2">
              {runtimeHref ? (
                <Link className="ui-button" href={runtimeHref} prefetch={false}>
                  Runtime &amp; Releases
                </Link>
              ) : null}
              {accessHref ? (
                <Link className="ui-button" href={accessHref} prefetch={false}>
                  Access
                </Link>
              ) : null}
            </div>
          }
          tagline="Shared execution environment and security boundaries for this factory."
          title="Environment"
        >
          <div className="ui-sheet grid divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
            <div className="min-w-0 p-4">
              <p className="type-label text-muted">Active release</p>
              <p className="mt-1 font-medium text-foreground">
                {published ? `#${published.activationNumber}` : "Not published"}
              </p>
              <p className="type-secondary mt-0.5 text-muted">
                {published
                  ? `${published.repositoryName ?? "Repository configured"} · ${sandboxLabels[published.sandboxProvider] ?? published.sandboxProvider}`
                  : data.hasDraft
                    ? "Draft ready to test and publish."
                    : "No definition draft saved yet."}
              </p>
            </div>
            <div className="min-w-0 p-4">
              <p className="type-label text-muted">Default model &amp; tools</p>
              <p className="mt-1 font-medium text-foreground wrap-anywhere">
                {published
                  ? `${formatProvider(published.agentProvider)} · ${published.agentModel}`
                  : "Not configured"}
              </p>
              <p className="type-secondary mt-0.5 text-muted">
                {published
                  ? `${countLabel(published.pinnedSkillsCount, "skill", "skills")} · ${countLabel(published.pinnedMcpCount, "MCP tool", "MCP tools")}`
                  : "Configured in Runtime & Releases."}
              </p>
            </div>
            <div className="min-w-0 p-4">
              <p className="type-label text-muted">Execution authority</p>
              <p className="mt-1 font-medium text-foreground">
                {published
                  ? published.hasExecutionGrant
                    ? "Service execution grant"
                    : "Session creator"
                  : "Not published"}
              </p>
              <p className="type-secondary mt-0.5 text-muted">
                {factory.canManage
                  ? countLabel(data.activeGrantsCount, "active grant", "active grants")
                  : "Managed by factory managers."}
              </p>
            </div>
          </div>
        </PageSection>
      </div>
    </PageContainer>
  );
}

import { WorkspaceResourceScope } from "@/components/app-shell/workspace-factory-page.server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { BackLink } from "@/components/ui/back-link";
import { ContentSection, SectionPanel } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import { AgentBindings } from "@/features/factory-agents/agent-bindings";
import { AgentFactoryRecovery } from "@/features/factory-agents/agent-factory-recovery";
import {
  agentIdParam,
  agentListQuery,
  agentPromptPath,
  agentRevisionRunsPath,
} from "@/features/factory-agents/agent-navigation";
import { loadAgentDetail, loadAgentPageScope } from "@/features/factory-agents/agent-pages-data";
import { AgentPromptForm } from "@/features/factory-agents/agent-prompt-form";
import { formatRevisionDate } from "@/features/factory-agents/agent-revision-labels";
import { AgentUseStatus, type AgentReleaseState } from "@/features/factory-agents/agent-use-status";
import { inReleaseLabel, releaseLabel } from "@/lib/factory-definitions/release-labels";
import {
  workspaceAgentDetailPath,
  workspaceAgentsPath,
  workspaceFactoryDefinitionPath,
  workspaceGovernancePath,
  workspaceWorkflowsPath,
} from "@/lib/routes";

const revisionNumber = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.number().int().safe());

export default async function AgentDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string; agentId: string }>;
  searchParams: Promise<{
    factory?: string | string[];
    revision?: string | string[];
    before?: string | string[];
    q?: string | string[];
    after?: string | string[];
  }>;
}) {
  const [{ workspaceSlug, agentId }, query] = await Promise.all([params, searchParams]);
  const agentKey = agentIdParam.safeParse(agentId);
  const selectedKey = agentIdParam.optional().safeParse(query.revision);
  const before = revisionNumber.optional().safeParse(query.before);
  if (!agentKey.success || !selectedKey.success || !before.success) notFound();

  const { scope, selection, factories } = await loadAgentPageScope(
    workspaceSlug,
    query.factory,
    true,
  );
  if (!scope)
    return (
      <AgentFactoryRecovery
        choose={selection === "choose"}
        factories={factories}
        workspaceSlug={workspaceSlug}
      />
    );
  const data = await loadAgentDetail(scope, {
    agentId: agentKey.data,
    revisionId: selectedKey.data,
    before: before.data,
  });
  if (!data) notFound();

  const {
    agent,
    bindings,
    hasPublishedDefinition,
    releaseNumber,
    usesFactoryDefault,
    publishedPrompt,
    latest,
    selected,
    revisions,
    nextBeforeRevisionNumber,
  } = data;
  const { factory, canEditDefinition, canEditPrompt } = scope;
  const archived = factory.status === "archived";
  const factoryQuery = { factory: factory.id };
  const listQuery = agentListQuery(query);
  const detailQuery = { ...factoryQuery, ...listQuery };
  const revisionHref = (revisionId: string) =>
    agentPromptPath(workspaceSlug, agent.id, {
      ...detailQuery,
      before: before.data,
      revision: revisionId,
    });
  const pinHref = (revisionId: string) =>
    canEditDefinition
      ? `${workspaceFactoryDefinitionPath(workspaceSlug, {
          ...factoryQuery,
          implementationAgent: revisionId,
        })}#definition-section-agent`
      : null;
  const readinessHref =
    bindings && canEditDefinition
      ? `${workspaceFactoryDefinitionPath(workspaceSlug, { ...factoryQuery, revision: bindings.revisionId })}#execution-profile`
      : null;
  const authority = bindings?.profile.credentialAuthority;
  const grantHref =
    factory.canManage && authority?.kind === "service" && bindings?.grant
      ? workspaceGovernancePath(workspaceSlug, { ...factoryQuery, grant: authority.grantId })
      : null;
  const runsHref =
    selected && factory.status === "active"
      ? agentRevisionRunsPath(workspaceSlug, factory.id, agent.id, selected.id)
      : null;
  // The release pins this agent when it has bindings for it (explicitly or as the factory default).
  const inRelease = bindings
    ? {
        revision: publishedPrompt?.revision_number ?? null,
        href: publishedPrompt ? revisionHref(publishedPrompt.id) : null,
      }
    : null;
  const release: AgentReleaseState = {
    releaseNumber: hasPublishedDefinition ? releaseNumber : null,
    inRelease,
    pinHref: latest ? pinHref(latest.id) : null,
    canPin: canEditDefinition,
    archived,
    isDefault: agent.is_default,
    workflowsHref: workspaceWorkflowsPath(workspaceSlug, factoryQuery),
  };
  const releaseSettings = (
    <AgentBindings
      bindings={bindings}
      archived={archived}
      grantHref={grantHref}
      publishedPromptNumber={publishedPrompt?.revision_number}
      readinessHref={readinessHref}
      releaseNumber={release.releaseNumber}
      usesFactoryDefault={usesFactoryDefault}
    />
  );
  const latestState = latest
    ? { revision: latest.revision_number, empty: latest.prompt_md === "" }
    : null;

  const selectedPinHref =
    selected &&
    !archived &&
    selected.id !== latest?.id &&
    selected.id !== publishedPrompt?.id &&
    !(selected.prompt_md === "" && selected.revision_number === 1)
      ? pinHref(selected.id)
      : null;
  const selectedState = selected
    ? selected.id === publishedPrompt?.id
      ? release.releaseNumber === null
        ? "in the release"
        : `in ${releaseLabel(release.releaseNumber)}`
      : "not in the release"
    : null;

  const history = (
    <ContentSection
      headingId="agent-history-heading"
      id="revision-history"
      title="Revision history"
    >
      <div className="grid min-w-0 items-start gap-x-6 gap-y-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3">
          {revisions.length ? (
            <ul aria-label="Prompt revisions" className="ui-sheet divide-y divide-border">
              {revisions.map((revision) => {
                const current = revision.id === selected?.id;
                return (
                  <li
                    className={
                      current
                        ? "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 bg-accent-soft px-4 py-3"
                        : "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3"
                    }
                    key={revision.id}
                  >
                    <div className="min-w-0">
                      <Link
                        aria-current={current ? "true" : undefined}
                        className="font-semibold text-foreground underline-offset-4 hover:underline"
                        href={revisionHref(revision.id)}
                      >
                        Revision {revision.revision_number}
                      </Link>
                      <p className="type-annotation text-muted">
                        <time dateTime={revision.created_at}>
                          {formatRevisionDate(revision.created_at)}
                        </time>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {revision.id === latest?.id ? (
                        <Status compact label="Latest" value="not_started" />
                      ) : null}
                      {revision.id === publishedPrompt?.id ? (
                        <Status
                          compact
                          label={inReleaseLabel(release.releaseNumber)}
                          value="complete"
                        />
                      ) : null}
                      {agent.is_default && revision.revision_number === 1 ? (
                        <Status compact label="Default fallback" value="not_started" />
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="ui-sheet type-secondary p-4 text-muted sm:p-5">
              No prompt revisions on this page.
            </p>
          )}
          {before.data || nextBeforeRevisionNumber ? (
            <div className="flex flex-wrap gap-2">
              {before.data && (
                <Link
                  className="ui-button"
                  href={workspaceAgentDetailPath(workspaceSlug, agent.id, {
                    ...detailQuery,
                    revision: selected?.id,
                  })}
                >
                  Latest revisions
                </Link>
              )}
              {nextBeforeRevisionNumber && (
                <Link
                  className="ui-button"
                  href={workspaceAgentDetailPath(workspaceSlug, agent.id, {
                    ...detailQuery,
                    before: nextBeforeRevisionNumber,
                    revision: selected?.id,
                  })}
                >
                  Older revisions
                </Link>
              )}
            </div>
          ) : null}
        </div>
        <div className="min-w-0 scroll-mt-20" id="prompt-revision" tabIndex={-1}>
          {selected ? (
            <SectionPanel
              actions={
                <>
                  {selectedPinHref ? (
                    <Link className="ui-button" href={selectedPinHref}>
                      Pin this revision in Runtime &amp; Releases
                    </Link>
                  ) : null}
                  {runsHref ? (
                    <Link className="ui-button" href={runsHref}>
                      View runs for this revision
                    </Link>
                  ) : null}
                </>
              }
              readOnly
              tagline={`Saved ${formatRevisionDate(selected.created_at)} · ${selectedState}`}
              title={`Prompt revision ${selected.revision_number}`}
            >
              <div className="ui-sheet min-w-0 p-4 sm:p-5">
                {selected.prompt_md ? (
                  <pre className="whitespace-pre-wrap font-mono text-[13px] leading-relaxed text-foreground wrap-anywhere">
                    {selected.prompt_md}
                  </pre>
                ) : (
                  <p className="type-secondary text-muted">Empty prompt.</p>
                )}
              </div>
            </SectionPanel>
          ) : (
            <p className="ui-sheet type-secondary p-4 text-muted sm:p-5">
              No prompt revisions on this page.
            </p>
          )}
        </div>
      </div>
    </ContentSection>
  );

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <WorkspaceResourceScope
        factoryId={factory.id}
        pathname={workspaceAgentDetailPath(workspaceSlug, agentId)}
        workspaceSlug={workspaceSlug}
      />
      <PageHeader
        title={agent.name}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="type-code text-muted">{agent.slug}</span>
            {agent.is_default ? (
              <Status compact label="Factory default" value="not_started" />
            ) : null}
          </span>
        }
        eyebrow={
          <BackLink
            className="hover:text-foreground"
            href={workspaceAgentsPath(workspaceSlug, detailQuery)}
          >
            Back to agents
          </BackLink>
        }
        eyebrowAsPlain
      />
      <div className="min-w-0 space-y-10">
        {canEditPrompt && latest ? (
          <AgentPromptForm
            factoryId={factory.id}
            form={{
              kind: "revise",
              agentId: agent.id,
              prompt: latest.prompt_md,
              revision: latest.revision_number,
            }}
            key={`${factory.id}:${agent.id}`}
            latestHref={revisionHref(latest.id)}
            listQuery={listQuery}
            release={release}
            releaseSettings={releaseSettings}
            workspaceId={scope.workspaceId}
            workspaceSlug={workspaceSlug}
          />
        ) : (
          <ContentSection
            description="What new sessions run. Workflow steps pin their own revisions."
            headingId="agent-in-use-heading"
            id="put-into-use"
            title="In use"
          >
            <AgentUseStatus latest={latestState} state={release} />
            {releaseSettings}
          </ContentSection>
        )}
        {history}
      </div>
    </PageContainer>
  );
}

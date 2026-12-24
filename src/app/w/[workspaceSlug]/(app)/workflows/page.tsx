import Form from "next/form";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import { sessionLaunchHref } from "@/components/app-shell/shell-navigation";
import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { Button, ButtonLink } from "@/components/ui/button";
import { ContentSection, EmptyState, ListRow, ListSheet } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import { loadDefaultWorkflowStageNames } from "@/features/factories/factory-overview-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import { PhoneDisclosure } from "@/features/factory-overview/phone-disclosure";
import { loadWorkflowAuthoringScope } from "@/features/factory-workflows/authoring-page-data";
import { CreateWorkflowDialog } from "@/features/factory-workflows/create-workflow-form";
import { DeleteWorkflowDraftButton } from "@/features/factory-workflows/delete-workflow-draft";
import {
  workflowCardPublishBlockers,
  workflowDirectoryAvailability,
  workflowDirectoryEmptyMessage,
  workflowNextStep,
  workflowStartingPoints,
  workflowStatusLabel,
  workflowTemplateSummary,
} from "@/features/factory-workflows/workflow-directory-state";
import { loadWorkflowDirectoryCardNotes } from "@/lib/factory-workflows/directory-notes";
import { shouldShowOnboardingResumeCta } from "@/features/onboarding/resume";
import { isWorkspaceOperator } from "@/features/workspaces/authenticated-context";
import { loadWorkspaceLayoutContext } from "@/features/workspaces/workspace-layout-data";
import { selectStoredFactoryDefinition } from "@/lib/factory-definitions/storage";
import { readVerifiedFactoryDefinition } from "@/lib/factory-definitions/stored-definition";
import {
  loadWorkflowDirectory,
  parseWorkflowDirectoryQuery,
} from "@/lib/factory-workflows/directory";
import { loadWorkflowTemplatePrerequisites } from "@/lib/factory-workflows/reference-catalog";
import { workflowTemplates } from "@/lib/factory-workflows/workflow-templates";
import {
  workflowAuthoringApiPath,
  workspaceFactoryDefinitionPath,
  workspaceOnboardingPath,
  workspaceSessionsPath,
  workspaceWorkflowDetailPath,
  workspaceWorkflowsPath,
} from "@/lib/routes";

const createdDate = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

type Props = {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<{
    factory?: string | string[];
    after?: string | string[];
    q?: string | string[];
  }>;
};

export default scopeFactoryIndex(WorkflowsPage, {
  resetParams: ["after"],
  route: "workflows",
  title: "Workflows",
});

function WorkflowsPage(props: Props) {
  return (
    <Suspense
      fallback={
        <PageContainer className="pt-5 sm:pt-10">
          <PageHeader title="Workflows" />
          <p className="type-secondary text-muted" role="status">
            Loading workflows…
          </p>
        </PageContainer>
      }
    >
      <WorkflowDirectory {...props} />
    </Suspense>
  );
}

async function WorkflowDirectory({ params, searchParams }: Props) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  const scope = await loadWorkflowAuthoringScope(workspaceSlug, query.factory);
  const { factory, factories, workspaceId, supabase, currentMember } = scope;
  const selector = factories.length ? (
    <FactorySelector
      factories={factories}
      selectedValue={factory?.id ?? ""}
      resetParams={["after"]}
    />
  ) : undefined;
  const { q, after, needsReset } = parseWorkflowDirectoryQuery(query);
  if (factory && needsReset) {
    redirect(workspaceWorkflowsPath(workspaceSlug, { factory: factory.id, q: q || undefined }));
  }

  const directory = factory
    ? await loadWorkflowDirectory(supabase, { workspaceId, factoryId: factory.id }, { q, after })
    : null;
  if (!factory || !directory) {
    return (
      <PageContainer className="pt-5 sm:pt-10">
        <PageHeader title="Workflows" actions={selector} actionsRightOnDesktop />

        <section className="ui-sheet space-y-3 p-5" aria-labelledby="workflow-scope">
          <h2 id="workflow-scope" className="type-section-title">
            Factory unavailable
          </h2>
          <p className="type-secondary text-muted">
            {factories.length
              ? "Choose an active factory you manage to see its workflows."
              : "You need to manage an active factory to view and edit its workflows."}
          </p>
          <ButtonLink
            className="ui-button w-fit"
            href={workspaceSessionsPath(workspaceSlug, { factory: "all" })}
          >
            View accessible sessions
          </ButtonLink>
        </section>
      </PageContainer>
    );
  }

  const { id: factoryId, name: factoryName, isDefault } = factory;
  const directoryScope = { workspaceId, factoryId, supabase };
  // Card notes depend only on the directory, so read them alongside the
  // prerequisites and stage names instead of after them.
  const cardNotesRead = loadWorkflowDirectoryCardNotes(
    directoryScope,
    directory.baseDefinition,
    directory.workflows,
  ).catch(() => new Map<string, { runtimeMessages: string[]; graphMessages: string[] }>());
  const [prerequisites, { onboarding }, publishedRevision] = await Promise.all([
    loadWorkflowTemplatePrerequisites(directoryScope, directory.baseDefinition),
    loadWorkspaceLayoutContext(workspaceSlug),
    directory.baseDefinition
      ? selectStoredFactoryDefinition(supabase, workspaceId, factoryId, {
          kind: "revision",
          id: directory.baseDefinition.revisionId,
        }).then(
          ({ data }) =>
            data
              ? readVerifiedFactoryDefinition(data.definition_json, data.canonical_digest)
              : null,
          () => null,
        )
      : Promise.resolve(null),
  ]);
  const defaultStageNames = await loadDefaultWorkflowStageNames(
    supabase,
    workspaceId,
    { id: factoryId, is_default: isDefault },
    publishedRevision?.stages,
  ).catch(() => []);

  const setupRequired = shouldShowOnboardingResumeCta(onboarding);
  const directoryHref = workspaceWorkflowsPath(workspaceSlug, {
    factory: factoryId,
    ...(q ? { q } : {}),
    after,
  });
  const firstHref = workspaceWorkflowsPath(workspaceSlug, {
    factory: factoryId,
    q: q || undefined,
  });
  const clearHref = workspaceWorkflowsPath(workspaceSlug, { factory: factoryId });
  const setupHref = isWorkspaceOperator(currentMember)
    ? workspaceFactoryDefinitionPath(workspaceSlug, { factory: factoryId })
    : undefined;
  const cardNotes = await cardNotesRead;
  const empty = !directory.workflows.length && !directory.cursorUnavailable && !q && !after;
  const showSearch = directory.workflows.length > 1 || Boolean(q) || Boolean(after);
  const released = Boolean(directory.baseDefinition);
  const stageSummary = defaultStageNames.length
    ? defaultStageNames.join(" → ")
    : "Stages not configured";
  const newWorkflow = (
    <CreateWorkflowDialog
      key={factoryId}
      endpoint={workflowAuthoringApiPath(workspaceId, factoryId)}
      factoryId={factoryId}
      factoryName={factoryName}
      workspaceSlug={workspaceSlug}
      prerequisites={prerequisites}
      primary={released && empty}
      setupHref={setupHref}
    />
  );
  const search = showSearch ? (
    <Form
      action={workspaceWorkflowsPath(workspaceSlug)}
      className="flex flex-wrap items-center gap-2"
      role="search"
      aria-label="Factory workflows"
    >
      <input type="hidden" name="factory" value={factoryId} />
      <label className="sr-only" htmlFor="workflow-search">
        Search workflows by name
      </label>
      <input
        key={q ?? ""}
        id="workflow-search"
        name="q"
        type="search"
        className="ui-input w-auto min-w-0 flex-1 sm:max-w-sm"
        maxLength={120}
        placeholder="Search workflows by name"
        defaultValue={q}
      />
      <Button type="submit" className="ui-button">
        Search
      </Button>
      {q ? (
        <ButtonLink className="ui-button" href={clearHref}>
          Clear search
        </ButtonLink>
      ) : null}
    </Form>
  ) : null;
  const pagination =
    (after && !directory.cursorUnavailable) || directory.nextAfterId ? (
      <nav aria-label="Workflow pagination" className="flex flex-wrap gap-2">
        {after && !directory.cursorUnavailable ? (
          <ButtonLink className="ui-button" href={firstHref}>
            First page
          </ButtonLink>
        ) : null}
        {directory.nextAfterId ? (
          <ButtonLink
            className="ui-button"
            href={workspaceWorkflowsPath(workspaceSlug, {
              factory: factoryId,
              q: q || undefined,
              after: directory.nextAfterId,
            })}
          >
            Next workflows
          </ButtonLink>
        ) : null}
      </nav>
    ) : null;

  return (
    <PageContainer>
      <PageHeader title="Workflows" />
      <div className="min-w-0 space-y-10">
        <ContentSection
          description="Every session runs these stages in order unless a custom workflow is picked in New session."
          headingId="default-workflow-heading"
          id="default-workflow"
          title="Default workflow"
        >
          <ListSheet>
            <ListRow
              name="Default linear workflow"
              status={
                <Status
                  value={released ? "healthy" : "not_started"}
                  label={released ? "Published" : "Not published"}
                />
              }
              details={
                released
                  ? [
                      <span className="text-foreground" key="stages">
                        {stageSummary} · Each stage waits for approval before the next starts.
                      </span>,
                      "Stages are edited in Runtime & Releases.",
                    ]
                  : [
                      <span className="text-foreground" key="blocked">
                        Sessions can’t start until this factory publishes its first runtime release.
                      </span>,
                      setupHref
                        ? "A release sets the repository, the sandbox and the stages. It is published in Runtime & Releases."
                        : "A release sets the repository, the sandbox and the stages. Ask a workspace owner or admin to publish one in Runtime & Releases.",
                    ]
              }
              trailing={
                !setupHref ? undefined : released ? (
                  <ButtonLink
                    className="ui-button"
                    href={`${setupHref}#definition-field-stages`}
                    prefetch={false}
                  >
                    Edit stages
                  </ButtonLink>
                ) : (
                  <ButtonLink
                    className="ui-button ui-button-primary"
                    href={setupHref}
                    prefetch={false}
                  >
                    Open Runtime &amp; Releases
                  </ButtonLink>
                )
              }
            />
          </ListSheet>
        </ContentSection>

        <ContentSection
          actions={newWorkflow}
          description="Workflows with routing, parallel branches and review. A published workflow can be picked in New session."
          headingId="custom-workflows-heading"
          id="custom-workflows"
          title="Custom workflows"
        >
          {directory.workflows.length && !directory.cursorUnavailable ? (
            <ListSheet footer={pagination} header={search} label="Workflow directory">
              {directory.workflows.map((workflow) => {
                const { workflowId, displayName, createdAt, publication, draftRevision, template } =
                  workflow;
                const editHref = workspaceWorkflowDetailPath(workspaceSlug, workflowId, {
                  factory: factoryId,
                });
                const availability = workflowDirectoryAvailability(publication?.intake, {
                  isDefault,
                  setupRequired,
                });
                const notes = cardNotes.get(workflowId);
                const next = workflowNextStep({
                  publication,
                  draftRevision,
                  template,
                  availability,
                  released,
                  publishBlockers: workflowCardPublishBlockers({
                    published: publication !== null,
                    draftSaved: draftRevision !== null,
                    runtimeMessages: notes?.runtimeMessages,
                    graphMessages: notes?.graphMessages,
                  }),
                });
                const canLaunch = publication !== null && availability.canLaunch;
                return (
                  <ListRow
                    key={workflowId}
                    id={`workflow-${workflowId}`}
                    href={editHref}
                    name={displayName}
                    status={
                      <Status
                        value={
                          publication ? (canLaunch ? "healthy" : "needs_attention") : "not_started"
                        }
                        label={workflowStatusLabel(publication, draftRevision)}
                      />
                    }
                    details={[
                      <span
                        className={next.tone === "warning" ? "text-warning" : "text-foreground"}
                        key="next"
                      >
                        <span className="sr-only">Next step: </span>
                        {next.text}
                        {publication ? (
                          <>
                            {" "}
                            <Link
                              href={workspaceWorkflowDetailPath(workspaceSlug, workflowId, {
                                factory: factoryId,
                                draft: publication.draftId,
                              })}
                              className="text-accent underline underline-offset-2"
                              aria-label={`View published version: ${displayName}, version ${publication.number}`}
                            >
                              View published version
                            </Link>
                          </>
                        ) : null}
                        {publication?.intake === "eligible" && isDefault && setupRequired ? (
                          <>
                            {" "}
                            <Link
                              className="text-accent underline underline-offset-2"
                              href={workspaceOnboardingPath(workspaceSlug)}
                            >
                              Resume workspace setup
                            </Link>
                          </>
                        ) : null}
                      </span>,
                      `${template ? workflowTemplates.find(({ id }) => id === template.id)?.label : "Blank workflow"} · ${workflowTemplateSummary(template)}`,
                      <span className="type-annotation" key="meta">
                        {template ? `Template v${template.version} · ` : null}Created{" "}
                        <time dateTime={createdAt}>{createdDate.format(new Date(createdAt))}</time>
                      </span>,
                    ]}
                    trailing={
                      <>
                        {canLaunch ? (
                          <ButtonLink
                            className="ui-button"
                            href={sessionLaunchHref(
                              workspaceSlug,
                              factoryId,
                              `${directoryHref}#workflow-${workflowId}`,
                              publication.activationId,
                            )}
                            aria-label={`New session in ${factoryName}: ${displayName}`}
                            prefetch={false}
                          >
                            New session in {factoryName}
                          </ButtonLink>
                        ) : (
                          <ButtonLink
                            className="ui-button"
                            href={editHref}
                            aria-label={`Edit draft: ${displayName}`}
                          >
                            Edit draft
                          </ButtonLink>
                        )}
                        {publication ? null : (
                          <DeleteWorkflowDraftButton
                            className="ui-button border-transparent bg-transparent text-muted hover:text-foreground"
                            displayName={displayName}
                            endpoint={workflowAuthoringApiPath(workspaceId, factoryId, workflowId)}
                          />
                        )}
                      </>
                    }
                  />
                );
              })}
            </ListSheet>
          ) : (
            <section
              aria-label="Workflow directory"
              className="ui-sheet min-w-0 divide-y divide-border"
            >
              {search ? <div className="px-4 py-4 sm:px-5">{search}</div> : null}
              {directory.cursorUnavailable ? (
                <div className="p-4 sm:p-5">
                  <p className="type-secondary text-muted">
                    This page of results is no longer available.{" "}
                    <Link href={firstHref} className="underline underline-offset-4">
                      First page
                    </Link>
                  </p>
                </div>
              ) : (
                <EmptyState
                  description={
                    empty
                      ? "Sessions use the default workflow until you publish a custom one. New workflow asks for a name and one of these starting points."
                      : "Try a different search, or start a new workflow from a starting point below."
                  }
                  headingAs="h2"
                  illustration={empty ? "blueprint" : "search-empty"}
                  surface="embedded"
                  title={workflowDirectoryEmptyMessage({ q, after })}
                />
              )}
              {empty ? (
                <StartingPointsDisclosure collapseOnPhone={prerequisites.state === "no-definition"}>
                  <ul aria-label="Starting points" className="divide-y divide-border">
                    {workflowStartingPoints(prerequisites).map(({ id, label, summary, note }) => (
                      <li
                        className="grid gap-x-6 gap-y-0.5 px-4 py-3 sm:grid-cols-[180px_minmax(0,1fr)] sm:px-5"
                        key={id || "blank"}
                      >
                        <span className="text-[13px] font-medium text-foreground">{label}</span>
                        <span className="type-secondary text-muted">
                          {summary}
                          {note ? (
                            <>
                              {" "}
                              <span
                                className={note.tone === "warning" ? "text-warning" : undefined}
                              >
                                {note.text}
                              </span>
                            </>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                </StartingPointsDisclosure>
              ) : null}
              {pagination ? (
                <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                  {pagination}
                </div>
              ) : null}
            </section>
          )}
        </ContentSection>
      </div>
    </PageContainer>
  );
}

/**
 * Until the first release only Product delivery can be drafted, so phones keep
 * the starting points behind one line. From sm up the list is always written out.
 */
function StartingPointsDisclosure({
  children,
  collapseOnPhone,
}: {
  children: ReactNode;
  collapseOnPhone: boolean;
}) {
  if (!collapseOnPhone) return children;
  return (
    <PhoneDisclosure
      summary="Product delivery can be drafted now; the rest open after the first release."
      title="Starting points"
    >
      {children}
    </PhoneDisclosure>
  );
}

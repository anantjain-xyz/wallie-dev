import Form from "next/form";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { sessionLaunchHref } from "@/components/app-shell/shell-navigation";
import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { PageContainer, PageHeader, PageSection } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import { loadDefaultWorkflowStageNames } from "@/features/factories/factory-overview-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import { loadWorkflowAuthoringScope } from "@/features/factory-workflows/authoring-page-data";
import { CreateWorkflowDialog } from "@/features/factory-workflows/create-workflow-form";
import { DeleteWorkflowDraftButton } from "@/features/factory-workflows/delete-workflow-draft";
import {
  workflowCardPublishBlockers,
  workflowDirectoryAvailability,
  workflowDirectoryEmptyMessage,
  workflowTemplateLabel,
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
          <Link
            className="ui-button w-fit"
            href={workspaceSessionsPath(workspaceSlug, { factory: "all" })}
          >
            View accessible sessions
          </Link>
        </section>
      </PageContainer>
    );
  }

  const { id: factoryId, name: factoryName, isDefault } = factory;
  const directoryScope = { workspaceId, factoryId, supabase };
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
  const cardNotes = await loadWorkflowDirectoryCardNotes(
    directoryScope,
    directory.baseDefinition,
    directory.workflows,
  ).catch(() => new Map<string, { runtimeMessages: string[]; graphMessages: string[] }>());
  const empty = !directory.workflows.length && !directory.cursorUnavailable && !q && !after;
  const showSearch = directory.workflows.length > 1 || Boolean(q) || Boolean(after);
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
      setupHref={setupHref}
    />
  );

  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        title="Workflows"
        description="Define how sessions execute in this factory — start with the default linear workflow, or publish custom multi-step workflows."
        actions={
          <>
            {selector}
            {!empty ? newWorkflow : null}
          </>
        }
        actionsRightOnDesktop
      />
      <div className="grid min-w-0 gap-8">
        {!directory.baseDefinition ? (
          <section
            aria-labelledby="workflows-runtime-required"
            className="ui-sheet space-y-2.5 border-s-[3px] border-s-warning p-4 sm:p-5"
          >
            <h2 className="type-section-title" id="workflows-runtime-required">
              Publish a factory runtime release first
            </h2>
            <p className="type-secondary max-w-[68ch] text-muted">
              {setupHref
                ? "Workflows run on top of your factory’s published runtime (repository, sandbox, and model defaults). Publish a release in Runtime & Releases to activate sessions and edit custom workflows."
                : "Workflows run on top of a published factory runtime release. Ask a workspace owner or admin to publish one in Runtime & Releases."}
            </p>
            {setupHref ? (
              <div className="pt-1">
                <Link className="ui-button-primary" href={setupHref} prefetch={false}>
                  Open Runtime &amp; Releases
                </Link>
              </div>
            ) : null}
          </section>
        ) : null}

        <PageSection
          tagline="Used when starting a session without picking a custom workflow."
          title="Default workflow"
        >
          <div className="ui-sheet flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold text-foreground">Default linear workflow</h3>
                <Status
                  value={directory.baseDefinition ? "healthy" : "not_started"}
                  label={directory.baseDefinition ? "Published" : "Not published"}
                />
              </div>
              <p className="type-secondary text-muted">
                {stageSummary} · Runs stages in order with human approval between stages.
              </p>
            </div>
            {setupHref ? (
              <Link
                className="ui-button shrink-0"
                href={`${setupHref}#definition-field-stages`}
                prefetch={false}
              >
                Edit stages
              </Link>
            ) : null}
          </div>
        </PageSection>

        <PageSection
          tagline="Multi-step and branching workflows published on top of this factory’s runtime."
          title="Custom workflows"
        >
          <section
            className="ui-sheet grid min-w-0 gap-4 p-4 sm:p-5"
            aria-label="Workflow directory"
          >
            {showSearch ? (
              <Form
                action={workspaceWorkflowsPath(workspaceSlug)}
                className="grid max-w-xl gap-2"
                role="search"
                aria-label="Factory workflows"
              >
                <input type="hidden" name="factory" value={factoryId} />
                <label className="type-label" htmlFor="workflow-search">
                  Search workflows by name
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    key={q ?? ""}
                    id="workflow-search"
                    name="q"
                    type="search"
                    className="ui-input w-auto min-w-0 flex-1"
                    maxLength={120}
                    defaultValue={q}
                  />
                  <button type="submit" className="ui-button">
                    Search
                  </button>
                  {q ? (
                    <Link className="ui-button" href={clearHref}>
                      Clear search
                    </Link>
                  ) : null}
                </div>
              </Form>
            ) : null}
            {directory.cursorUnavailable ? (
              <p className="type-secondary text-muted">
                This page of results is no longer available.{" "}
                <Link href={firstHref} className="underline underline-offset-4">
                  First page
                </Link>
              </p>
            ) : directory.workflows.length ? (
              <ul className="divide-y divide-border rounded-md border border-border">
                {directory.workflows.map((workflow) => {
                  const {
                    workflowId,
                    displayName,
                    createdAt,
                    publication,
                    draftRevision,
                    template,
                  } = workflow;
                  const editHref = workspaceWorkflowDetailPath(workspaceSlug, workflowId, {
                    factory: factoryId,
                  });
                  const availability = workflowDirectoryAvailability(publication?.intake, {
                    isDefault,
                    setupRequired,
                  });
                  const notes = cardNotes.get(workflowId);
                  const publishBlockers = workflowCardPublishBlockers({
                    published: publication !== null,
                    draftSaved: draftRevision !== null,
                    runtimeMessages: notes?.runtimeMessages,
                    graphMessages: notes?.graphMessages,
                  });
                  const statusValue = publication
                    ? availability.canLaunch
                      ? "healthy"
                      : "needs_attention"
                    : "not_started";
                  const statusLabel = publication
                    ? `Published v${publication.number}`
                    : draftRevision === null
                      ? "Draft · Unsaved"
                      : `Draft ${draftRevision}`;
                  return (
                    <li
                      key={workflowId}
                      id={`workflow-${workflowId}`}
                      className="flex min-w-0 scroll-mt-20 flex-col gap-4 px-4 py-4 lg:flex-row lg:items-center lg:justify-between"
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-semibold text-foreground wrap-anywhere">
                            <Link
                              href={editHref}
                              className="rounded-sm underline underline-offset-4 hover:text-accent"
                              aria-describedby={`workflow-meta-${workflowId}`}
                            >
                              {displayName}
                            </Link>
                          </h3>
                          <Status value={statusValue} label={statusLabel} />
                        </div>
                        <p id={`workflow-meta-${workflowId}`} className="type-secondary text-muted">
                          {workflowTemplateLabel(template)} · Created{" "}
                          <time dateTime={createdAt}>
                            {createdDate.format(new Date(createdAt))}
                          </time>
                          {draftRevision !== null
                            ? ` · Saved draft ${draftRevision}`
                            : " · No saved draft yet"}
                        </p>
                        <p className="type-secondary text-muted">
                          {workflowTemplateSummary(template)}
                        </p>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span
                            className={
                              availability.canLaunch
                                ? "type-secondary text-success"
                                : "type-secondary text-muted"
                            }
                          >
                            <span className="sr-only">New sessions: </span>
                            {availability.message}
                          </span>
                          {publication ? (
                            <Link
                              href={workspaceWorkflowDetailPath(workspaceSlug, workflowId, {
                                factory: factoryId,
                                draft: publication.draftId,
                              })}
                              className="type-secondary text-accent underline underline-offset-4"
                              aria-label={`View published version: ${displayName}, version ${publication.number}`}
                            >
                              View published version
                            </Link>
                          ) : null}
                          {publication?.intake === "eligible" && isDefault && setupRequired ? (
                            <Link
                              className="type-secondary text-accent underline underline-offset-4"
                              href={workspaceOnboardingPath(workspaceSlug)}
                            >
                              Resume workspace setup
                            </Link>
                          ) : null}
                        </div>
                        {publishBlockers.length ? (
                          <ul
                            aria-label={`Before publishing ${displayName}`}
                            className="type-secondary list-disc space-y-0.5 ps-5 text-muted"
                          >
                            {publishBlockers.map((message) => (
                              <li key={message}>{message}</li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {publication && availability.canLaunch ? (
                          <Link
                            className="ui-button"
                            href={sessionLaunchHref(
                              workspaceSlug,
                              factoryId,
                              `${directoryHref}#workflow-${workflowId}`,
                              publication.activationId,
                            )}
                            aria-label={`New session in ${factoryName}: ${displayName}`}
                            aria-describedby={`workflow-meta-${workflowId}`}
                            prefetch={false}
                          >
                            New session in {factoryName}
                          </Link>
                        ) : null}
                        {publication ? null : (
                          <DeleteWorkflowDraftButton
                            displayName={displayName}
                            endpoint={workflowAuthoringApiPath(workspaceId, factoryId, workflowId)}
                          />
                        )}
                        <Link
                          className="ui-button"
                          href={editHref}
                          aria-label={`Edit draft: ${displayName}`}
                        >
                          Edit draft
                        </Link>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="space-y-3">
                <p className="type-secondary text-muted">
                  {workflowDirectoryEmptyMessage({ q, after })}
                </p>
                {empty ? newWorkflow : null}
              </div>
            )}
            {(after && !directory.cursorUnavailable) || directory.nextAfterId ? (
              <nav aria-label="Workflow pagination" className="flex flex-wrap gap-2">
                {after && !directory.cursorUnavailable ? (
                  <Link className="ui-button" href={firstHref}>
                    First page
                  </Link>
                ) : null}
                {directory.nextAfterId ? (
                  <Link
                    className="ui-button"
                    href={workspaceWorkflowsPath(workspaceSlug, {
                      factory: factoryId,
                      q: q || undefined,
                      after: directory.nextAfterId,
                    })}
                  >
                    Next workflows
                  </Link>
                ) : null}
              </nav>
            ) : null}
          </section>
        </PageSection>
      </div>
    </PageContainer>
  );
}

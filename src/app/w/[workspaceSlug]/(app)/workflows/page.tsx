import Form from "next/form";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { sessionLaunchHref } from "@/components/app-shell/shell-navigation";
import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { FactorySelector } from "@/features/factories/factory-selector";
import { loadWorkflowAuthoringScope } from "@/features/factory-workflows/authoring-page-data";
import { CreateWorkflowDialog } from "@/features/factory-workflows/create-workflow-form";
import {
  workflowDirectoryAvailability,
  workflowDirectoryEmptyMessage,
  workflowTemplateLabel,
} from "@/features/factory-workflows/workflow-directory-state";
import { shouldShowOnboardingResumeCta } from "@/features/onboarding/resume";
import { isWorkspaceOperator } from "@/features/workspaces/authenticated-context";
import { loadWorkspaceLayoutContext } from "@/features/workspaces/workspace-layout-data";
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
  title: "Graph workflows",
});

function WorkflowsPage(props: Props) {
  return (
    <Suspense
      fallback={
        <PageContainer>
          <PageHeader title="Graph workflows" />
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
      <PageContainer>
        <PageHeader title="Graph workflows" actions={selector} actionsRightOnDesktop />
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
  const [prerequisites, { onboarding }] = await Promise.all([
    loadWorkflowTemplatePrerequisites(directoryScope, directory.baseDefinition),
    loadWorkspaceLayoutContext(workspaceSlug),
  ]);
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
  const empty = !directory.workflows.length && !directory.cursorUnavailable && !q && !after;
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
    <PageContainer>
      <PageHeader
        title="Graph workflows"
        actions={
          <>
            {selector}
            {!empty ? newWorkflow : null}
          </>
        }
        actionsRightOnDesktop
      />
      <div className="grid min-w-0 gap-8">
        <section className="ui-sheet grid min-w-0 gap-4 p-4 sm:p-5" aria-label="Workflow directory">
          {!empty && (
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
          )}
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
                const { workflowId, displayName, createdAt, publication, draftRevision, template } =
                  workflow;
                const editHref = workspaceWorkflowDetailPath(workspaceSlug, workflowId, {
                  factory: factoryId,
                });
                const availability = workflowDirectoryAvailability(publication?.intake, {
                  isDefault,
                  setupRequired,
                });
                return (
                  <li
                    key={workflowId}
                    id={`workflow-${workflowId}`}
                    className="grid min-w-0 scroll-mt-20 gap-3 px-3 py-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:gap-5"
                  >
                    <div className="min-w-0 space-y-1">
                      <h2 className="font-medium wrap-anywhere">
                        <Link
                          href={editHref}
                          className="inline-flex flex-wrap items-baseline gap-x-2 rounded-sm underline-offset-4 hover:text-accent"
                          aria-describedby={`workflow-meta-${workflowId}`}
                        >
                          <span className="min-w-0 underline">{displayName}</span>
                          <span className="type-secondary text-muted underline">Edit draft</span>
                        </Link>
                      </h2>
                      <p id={`workflow-meta-${workflowId}`} className="type-secondary text-muted">
                        {workflowTemplateLabel(template)} · Created{" "}
                        <time dateTime={createdAt}>{createdDate.format(new Date(createdAt))}</time>
                      </p>
                    </div>
                    <dl className="grid min-w-0 gap-x-5 gap-y-3 border-s border-border ps-3 text-sm sm:grid-cols-[minmax(0,0.55fr)_minmax(0,1fr)] lg:border-s-0 lg:ps-0">
                      <div>
                        <dt className="type-label text-muted">Saved draft</dt>
                        <dd className="font-medium">
                          {draftRevision === null ? "Not saved yet" : `Draft ${draftRevision}`}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="type-label text-muted">Published version</dt>
                        <dd className="font-medium">
                          {publication
                            ? `Version ${publication.number} · Draft ${publication.draftRevision}`
                            : "Not published"}
                        </dd>
                        {publication ? (
                          <dd className="mt-1">
                            <Link
                              href={workspaceWorkflowDetailPath(workspaceSlug, workflowId, {
                                factory: factoryId,
                                draft: publication.draftId,
                              })}
                              className="underline underline-offset-4"
                              aria-label={`View published version: ${displayName}, version ${publication.number}`}
                            >
                              View published version
                            </Link>
                          </dd>
                        ) : null}
                        <dd
                          className={
                            availability.canLaunch
                              ? "mt-1 text-success"
                              : "type-secondary mt-1 text-muted"
                          }
                        >
                          <span className="sr-only">New sessions: </span>
                          {availability.message}
                        </dd>
                        {publication && availability.canLaunch ? (
                          <dd className="mt-2">
                            <Link
                              className="ui-button max-w-full text-left whitespace-normal wrap-anywhere"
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
                          </dd>
                        ) : publication?.intake === "eligible" && isDefault && setupRequired ? (
                          <dd className="mt-2">
                            <Link
                              className="underline underline-offset-4"
                              href={workspaceOnboardingPath(workspaceSlug)}
                            >
                              Resume workspace setup
                            </Link>
                          </dd>
                        ) : null}
                      </div>
                    </dl>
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
        {setupHref ? (
          <Link
            className="w-fit text-sm text-muted underline underline-offset-4"
            href={`${setupHref}#definition-field-stages`}
          >
            Edit serial pipeline
          </Link>
        ) : null}
      </div>
    </PageContainer>
  );
}

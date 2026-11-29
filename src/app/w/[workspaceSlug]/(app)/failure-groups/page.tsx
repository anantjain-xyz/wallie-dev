import Link from "next/link";

import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { FailureGroupFilters } from "@/features/factory-failures/failure-group-filters";
import { loadFailureGroupScope } from "@/features/factory-failures/failure-group-scope";
import {
  FailureGroupCounts,
  FailureGroupLimits,
  FailureGroupStatus,
  failureGroupTask,
  failureGroupTitle,
} from "@/features/factory-failures/failure-group-summary";
import {
  failureCohortIdSchema,
  parseFailureCohortQuery,
} from "@/lib/factory-failures/cohort-contracts";
import {
  listFailureCohorts,
  listFailureRevisionPage,
  loadFailureActivation,
  loadFailureAgentNames,
  loadFailureRevisionOptions,
} from "@/lib/factory-failures/cohorts";
import {
  workspaceFailureGroupPath,
  workspaceFailureGroupsPath,
  workspaceRunsPath,
} from "@/lib/routes";

const FAILURE_GROUPS_FACTORY_RESET_PARAMS = ["revision"] as const;

function UnavailableFactory({ factories }: { factories: FactorySelectionOption[] }) {
  return (
    <PageContainer>
      <PageHeader
        title="Failure groups"
        actionsRightOnDesktop
        actions={
          factories.length ? (
            <FactorySelector
              factories={factories}
              resetParams={FAILURE_GROUPS_FACTORY_RESET_PARAMS}
              selectedValue="unavailable"
            />
          ) : undefined
        }
      />
      <section className="ui-sheet space-y-3 p-5">
        <h2 className="type-label">
          {factories.length ? "Factory unavailable" : "No active factories available to you"}
        </h2>
        <p className="type-secondary text-muted">
          {factories.length
            ? "Choose another factory."
            : "Ask a workspace admin to check setup or access."}
        </p>
      </section>
    </PageContainer>
  );
}

async function FailureGroupsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceSlug }, search] = await Promise.all([params, searchParams]);
  const malformedRevision = Boolean(
    search.revision && !failureCohortIdSchema.safeParse(search.revision).success,
  );
  const query = parseFailureCohortQuery(
    malformedRevision ? { ...search, revision: undefined, after: undefined } : search,
  );
  const [scope, factories] = await Promise.all([
    loadFailureGroupScope(workspaceSlug, search.factory),
    loadActiveWorkspaceFactoryOptions(workspaceSlug),
  ]);
  if (!scope || scope.factory.status !== "active")
    return <UnavailableFactory factories={factories} />;
  const factorySelector = (
    <FactorySelector
      factories={factories}
      resetParams={FAILURE_GROUPS_FACTORY_RESET_PARAMS}
      selectedValue={scope.factoryId}
    />
  );
  const base = workspaceFailureGroupsPath(workspaceSlug);
  const reset = workspaceFailureGroupsPath(workspaceSlug, { factory: scope.factoryId });
  if (!query.success) {
    return (
      <PageContainer>
        <PageHeader actions={factorySelector} actionsRightOnDesktop title="Failure groups" />
        <div className="ui-sheet space-y-3 p-5">
          <p className="type-body">Check the failure group filters and try again.</p>
          <Link className="ui-button" href={reset}>
            Reset filters
          </Link>
        </div>
      </PageContainer>
    );
  }
  const { after, ...filters } = query.data;
  const preserved = { ...filters, factory: scope.factoryId, order: "failures" };
  const filtered = Boolean(filters.symptom || filters.revision || filters.disposition);
  const [page, active] = await Promise.all([
    listFailureCohorts(scope.supabase, scope, query.data),
    loadFailureActivation(scope.supabase, scope),
  ]);
  if (!page) return <UnavailableFactory factories={factories} />;
  const [revisions, pinned, agentNames] = await Promise.all([
    listFailureRevisionPage(scope.supabase, scope, active),
    loadFailureRevisionOptions(
      scope.supabase,
      scope,
      [active, filters.revision].filter((id): id is string => Boolean(id)),
      active,
    ),
    loadFailureAgentNames(
      scope.supabase,
      scope,
      page.cohorts.map((cohort) => cohort.agent_id),
    ),
  ]);
  const missingRevision = Boolean(filters.revision && !pinned.has(filters.revision));
  if (filters.revision && missingRevision) {
    pinned.set(filters.revision, {
      id: filters.revision,
      label: "Revision unavailable",
      detail: "",
    });
  }
  const revisionProblem = missingRevision ? "missing" : malformedRevision ? "malformed" : undefined;
  const empty = !after && !filtered && !revisionProblem && !page.cohorts.length;

  return (
    <PageContainer>
      <PageHeader
        actions={factorySelector}
        actionsRightOnDesktop
        className="mb-6 sm:mb-6"
        title="Failure groups"
      />
      <section aria-label="Failure groups" className="ui-sheet">
        {!empty ? (
          <FailureGroupFilters
            applied={{
              symptom: filters.symptom ?? "",
              revision: filters.revision ?? "",
              disposition: filters.disposition ?? "",
            }}
            clearHref={reset}
            factoryId={scope.factoryId}
            key={scope.factoryId}
            path={base}
            pinned={[...pinned.values()]}
            revisionProblem={revisionProblem}
            revisions={revisions ?? { options: [], next: null }}
          />
        ) : null}
        {page.cohorts.length ? (
          <>
            <div
              aria-hidden="true"
              className="type-label hidden grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-5 border-b border-border bg-control-hover px-5 py-2 text-muted md:grid"
            >
              <span>Failure group</span>
              <span>Run evidence</span>
            </div>
            <ul className="divide-y divide-border">
              {page.cohorts.map((cohort) => (
                <li
                  className="grid min-w-0 gap-3 p-4 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] md:gap-5 md:p-5"
                  key={cohort.id}
                >
                  <div className="min-w-0 space-y-1.5">
                    <Link
                      className="rounded-sm font-semibold underline decoration-border-strong underline-offset-4 [overflow-wrap:anywhere] hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      href={workspaceFailureGroupPath(workspaceSlug, cohort.id, preserved)}
                      prefetch={false}
                    >
                      {failureGroupTitle(cohort)}
                      <span className="sr-only">
                        {" "}
                        · {agentNames.get(cohort.agent_id) ?? "Agent unavailable"} ·{" "}
                        {failureGroupTask(cohort)}
                      </span>
                    </Link>
                    <FailureGroupStatus cohort={cohort} compact />
                    <p className="type-secondary break-words text-muted">
                      {agentNames.get(cohort.agent_id) ?? "Agent unavailable"}
                      {" · "}
                      {failureGroupTask(cohort)} ·{" "}
                      {cohort.symptom_kind === "scorer" ? "Scorer failure" : "Validation failure"}
                    </p>
                    <FailureGroupLimits cohort={cohort} />
                  </div>
                  <div className="min-w-0 border-t border-border pt-2 md:border-t-0 md:pt-0">
                    <FailureGroupCounts cohort={cohort} />
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="space-y-2 px-4 py-6 sm:px-5">
            <h2 className="type-section-title">
              {page.cursor_unavailable
                ? "This page of results is unavailable"
                : after
                  ? "No more failure groups"
                  : filtered
                    ? "No failure groups match these filters"
                    : "No failure groups yet"}
            </h2>
            {!filtered && !after ? (
              <>
                <p className="type-secondary text-muted">
                  Groups form when Wallie records related scorer or validation failures.
                </p>
                <Link
                  className="ui-button"
                  href={workspaceRunsPath(workspaceSlug, { factory: scope.factoryId })}
                >
                  Browse runs
                </Link>
              </>
            ) : null}
          </div>
        )}
        {after || page.next_cohort_id ? (
          <nav
            aria-label="Failure group pages"
            className="flex flex-wrap gap-2 border-t border-border p-4"
          >
            {after ? (
              <Link
                className="ui-button"
                href={workspaceFailureGroupsPath(workspaceSlug, preserved)}
              >
                View first page
              </Link>
            ) : null}
            {page.next_cohort_id ? (
              <Link
                className="ui-button"
                href={workspaceFailureGroupsPath(workspaceSlug, {
                  ...preserved,
                  after: page.next_cohort_id,
                })}
              >
                More groups
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </PageContainer>
  );
}

export default scopeFactoryIndex(FailureGroupsPage, {
  route: "failures",
  title: "Failure groups",
  resetParams: FAILURE_GROUPS_FACTORY_RESET_PARAMS,
});

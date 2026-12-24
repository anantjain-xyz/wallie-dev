import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import type { FactorySelectionOption } from "@/features/factories/factory-selection";
import { FailureGroupFilters } from "@/features/factory-failures/failure-group-filters";
import { loadFailureGroupScope } from "@/features/factory-failures/failure-group-scope";
import { summarizeFailureGroupList } from "@/features/factory-failures/failure-group-insights";
import { FailureGroupListView } from "@/features/factory-failures/failure-group-list-view";
import { loadPendingProposals } from "@/features/factory-failures/failure-group-proposals";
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
  workspaceImprovementsPath,
  workspaceRunsPath,
} from "@/lib/routes";

const FAILURE_GROUPS_FACTORY_RESET_PARAMS = ["revision"] as const;
const FAILURE_GROUPS_DESCRIPTION =
  "What keeps going wrong in this factory, how big each problem is, and which one to look at first. A group is every failed run where the same agent failed the same check or scorer on the same task class.";

function UnavailableFactory({ factories }: { factories: FactorySelectionOption[] }) {
  return (
    <PageContainer>
      <PageHeader
        title="Failure groups"
        description={FAILURE_GROUPS_DESCRIPTION}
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
          <ButtonLink className="ui-button" href={reset}>
            Reset filters
          </ButtonLink>
        </div>
      </PageContainer>
    );
  }
  const { after, ...filters } = query.data;
  const preserved = { ...filters, factory: scope.factoryId, order: "failures" };
  const filtered = Boolean(filters.symptom || filters.revision || filters.disposition);
  const [page, active, pending] = await Promise.all([
    listFailureCohorts(scope.supabase, scope, query.data),
    loadFailureActivation(scope.supabase, scope),
    // Every page needs it for the row status; totals use it on the first page only.
    loadPendingProposals(scope.supabase, scope),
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
  const overview = summarizeFailureGroupList(page, { after });
  const groupHref = (cohortId: string) =>
    workspaceFailureGroupPath(workspaceSlug, cohortId, preserved);
  const improvementsHref = workspaceImprovementsPath(workspaceSlug, {
    factory: scope.factoryId,
    reviewState: "open",
  });

  return (
    <PageContainer>
      <PageHeader
        actions={factorySelector}
        actionsRightOnDesktop
        className="mb-6 sm:mb-6"
        description={FAILURE_GROUPS_DESCRIPTION}
        title="Failure groups"
      />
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
        <FailureGroupListView
          agentNames={agentNames}
          disposition={filters.disposition}
          firstPage={!after}
          groupHref={groupHref}
          improvementsHref={improvementsHref}
          overview={overview}
          pages={{
            first: after ? workspaceFailureGroupsPath(workspaceSlug, preserved) : undefined,
            next: page.next_cohort_id
              ? workspaceFailureGroupsPath(workspaceSlug, {
                  ...preserved,
                  after: page.next_cohort_id,
                })
              : undefined,
          }}
          pending={pending}
        />
      ) : page.cursor_unavailable ? (
        <section aria-label="Failure groups" className="ui-sheet space-y-3 px-4 py-6 sm:px-5">
          <h2 className="type-section-title">This page of results is unavailable</h2>
          <p className="type-secondary text-muted">The list changed since this page was opened.</p>
          <ButtonLink
            className="ui-button"
            href={workspaceFailureGroupsPath(workspaceSlug, preserved)}
          >
            View first page
          </ButtonLink>
        </section>
      ) : (
        <EmptyState
          action={
            filtered || after ? (
              <ButtonLink
                className="ui-button"
                href={filtered ? reset : workspaceFailureGroupsPath(workspaceSlug, preserved)}
              >
                {filtered ? "Clear filters" : "View first page"}
              </ButtonLink>
            ) : (
              <ButtonLink
                className="ui-button"
                href={workspaceRunsPath(workspaceSlug, { factory: scope.factoryId })}
              >
                Browse runs
              </ButtonLink>
            )
          }
          description={
            filtered
              ? "Groups that don’t match the failure type, factory revision or state are hidden. Try clearing a filter."
              : after
                ? "You’ve seen every failure group in this list."
                : "When the same agent hits the same check or scorer failure across runs, Wallie groups them here for investigation."
          }
          headingAs="h2"
          illustration={filtered ? "search-empty" : after ? "page-end" : "all-clear"}
          title={
            filtered
              ? "No failure groups match these filters"
              : after
                ? "No more failure groups"
                : "Smooth sailing—no failure groups yet"
          }
        />
      )}
    </PageContainer>
  );
}

export default scopeFactoryIndex(FailureGroupsPage, {
  route: "failures",
  title: "Failure groups",
  resetParams: FAILURE_GROUPS_FACTORY_RESET_PARAMS,
});

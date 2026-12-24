import type { ReactNode } from "react";
import { z } from "zod";

import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { Freshness } from "@/components/insights/filter-bar";
import { formatUtcDateTime } from "@/components/insights/format";
import { Verdict } from "@/components/insights/verdict";
import { ButtonLink } from "@/components/ui/button";
import { ContentSection, EmptyState } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import { BenchmarkCatalogEditor } from "@/features/factory-benchmarks/benchmark-catalog-editor";
import { BenchmarkCatalogFilters } from "@/features/factory-benchmarks/benchmark-catalog-filters";
import {
  BeforeYouStart,
  BenchmarkSuitesTable,
  BenchmarkWorkflow,
  catalogVerdict,
  RecentRunsForCapture,
} from "@/features/factory-benchmarks/benchmark-catalog-view";
import { catalogWorkflowSteps } from "@/features/factory-benchmarks/benchmark-insights";
import {
  hasBenchmarkTasks,
  loadBenchmarkComparisonHistory,
  loadBenchmarkScope,
  loadBenchmarkSuites,
  loadBenchmarkTaskChoices,
} from "@/features/factory-benchmarks/suites-data";
import { loadWorkspaceRunCatalogPage } from "@/features/wallie/run-catalog";
import {
  workspaceBenchmarkComparisonPath,
  workspaceBenchmarksPath,
  workspaceRunsPath,
} from "@/lib/routes";

const PAGE_DESCRIPTION =
  "Replay finished runs under a different model, harness or factory revision to see whether switching is worth it.";

async function BenchmarksPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceSlug }, query] = await Promise.all([params, searchParams]);
  const after = z.string().uuid().optional().safeParse(query.after);
  const name = typeof query.q === "string" ? query.q.trim().slice(0, 120) : "";
  const purpose =
    query.purpose === "holdout" || query.purpose === "regression" ? query.purpose : undefined;
  const [scope, factories] = await Promise.all([
    loadBenchmarkScope(workspaceSlug, query.factory),
    loadActiveWorkspaceFactoryOptions(workspaceSlug),
  ]);
  if (!scope) {
    return (
      <PageContainer className="pt-5 sm:pt-10">
        <PageHeader
          title="Benchmarks"
          actionsRightOnDesktop
          actions={
            factories.length ? (
              <FactorySelector
                factories={factories}
                resetParams={["newSuite"]}
                selectedValue="unavailable"
              />
            ) : undefined
          }
        />
        <section className="ui-sheet space-y-2 px-4 py-5 sm:px-5">
          <h2 className="type-section-title">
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

  const { factory, workspaceId, canEdit } = scope;
  const factoryQuery = { factory: factory.id };
  const filters = { ...factoryQuery, q: name || undefined, purpose };
  const catalogPath = workspaceBenchmarksPath(workspaceSlug);
  const firstPage = workspaceBenchmarksPath(workspaceSlug, filters);
  const currentPage = workspaceBenchmarksPath(workspaceSlug, { ...filters, after: after.data });
  const filtered = Boolean(name || purpose);
  if (canEdit && query.newSuite === "1") {
    const choices = await loadBenchmarkTaskChoices(scope);
    return (
      <PageContainer className="pt-5 sm:pt-10">
        <BenchmarkCatalogEditor
          catalogHref={currentPage}
          factories={factories}
          factoryId={factory.id}
          key={factory.id}
          taskChoices={choices}
          workspaceId={workspaceId}
          workspaceSlug={workspaceSlug}
        />
      </PageContainer>
    );
  }

  const firstUnfilteredPage = after.success && !filtered && !after.data;
  const [{ suites, nextAfter }, anySuites, hasTasks] = await Promise.all([
    after.success
      ? loadBenchmarkSuites(scope, { after: after.data, name, purpose })
      : { suites: [], nextAfter: undefined },
    // A filtered or paged list cannot say whether the factory has any suite.
    // The probe is optional: a failure is unknown, never a reason to drop the
    // list the search did load.
    firstUnfilteredPage
      ? null
      : loadBenchmarkSuites(scope, {}).then(
          ({ suites: first }) => first.length > 0,
          (error: unknown) => {
            console.error("[benchmarks] could not check whether the factory has suites", error);
            return null;
          },
        ),
    hasBenchmarkTasks(scope),
  ]);
  // Rows on this page prove a suite exists; otherwise only a probe that read
  // an empty catalog shows first-run guidance, and an unknown probe does not.
  const hasSuites = suites.length > 0 || (!firstUnfilteredPage && anySuites !== false);
  // For the tracker only a row or a probe that found suites proves one exists;
  // a failed probe stays unknown rather than marking Curate suites done.
  const suitesKnown =
    suites.length > 0 || anySuites === true
      ? true
      : anySuites === null && !firstUnfilteredPage
        ? null
        : false;
  // Capture accepts runs that finished in success, error or cancelation, and the
  // runs list filters one status at a time, so browsing is left unfiltered.
  const completedRunsHref = workspaceRunsPath(workspaceSlug, factoryQuery);
  const newSuiteHref = `${workspaceBenchmarksPath(workspaceSlug, { ...filters, after: after.data, newSuite: "1" })}#new-suite`;
  const header = (action?: ReactNode) => (
    <PageHeader
      className="mb-6 sm:mb-6"
      title="Benchmarks"
      description={PAGE_DESCRIPTION}
      actionsRightOnDesktop
      actions={
        <>
          <FactorySelector
            factories={factories}
            resetParams={["newSuite"]}
            selectedValue={factory.id}
          />
          {action}
        </>
      }
    />
  );

  // An invalid page link keeps its recovery message even in an empty factory.
  if (!hasSuites && after.success) {
    // A failed run read leaves the guidance in place and says the list is unavailable.
    const recentRuns =
      canEdit && hasTasks === false
        ? await loadWorkspaceRunCatalogPage({
            supabase: scope.supabase,
            workspaceId,
            workspaceSlug,
            factoryId: factory.id,
            query: { status: "success", limit: 5 },
          }).then(
            ({ runs }) => ({ runs }),
            (error: unknown) => {
              console.error("[benchmarks] could not load recent runs", error);
              return { runs: null };
            },
          )
        : null;
    return (
      <PageContainer className="pt-5 sm:pt-10">
        {header()}
        <div className="space-y-8">
          {!canEdit ? (
            <Verdict
              detail={
                factory.status === "archived"
                  ? "This factory is archived, so no suite can be created."
                  : "A factory manager can create a suite to compare configurations on the same work."
              }
              headline={`${factory.name} has no benchmark suites yet.`}
            />
          ) : hasTasks === null ? (
            <Verdict
              action={
                <ButtonLink className="ui-button ui-button-primary" href={newSuiteHref}>
                  New suite
                </ButtonLink>
              }
              detail="Could not check whether this factory has captured tasks. Reload the page to try again, or start a suite and pick from the tasks it lists."
              headline={`${factory.name} has no benchmark suites yet.`}
              tone="warn"
            />
          ) : hasTasks ? (
            <Verdict
              action={
                <ButtonLink className="ui-button ui-button-primary" href={newSuiteHref}>
                  New suite
                </ButtonLink>
              }
              count={2}
              detail="A suite freezes a set of tasks so that every comparison replays the same work."
              headline={`${factory.name} has captured tasks, but no suite groups them yet.`}
            />
          ) : (
            <Verdict
              action={
                <span className="flex flex-wrap gap-2">
                  <ButtonLink className="ui-button ui-button-primary" href={completedRunsHref}>
                    Browse runs
                  </ButtonLink>
                  <ButtonLink className="ui-button" href={newSuiteHref}>
                    New suite
                  </ButtonLink>
                </span>
              }
              count={1}
              detail="A benchmark replays work this factory already finished, so the first step happens on a run, not here."
              headline={`${factory.name} has no benchmark yet. Start by saving a few finished runs as tasks.`}
            />
          )}
          <BenchmarkWorkflow
            description="Five steps, in order. Each one unlocks the next."
            steps={catalogWorkflowSteps({
              comparisons: factory.canManage ? { items: [], complete: true } : null,
              hasSuites: false,
              hasTasks,
              suiteCount: 0,
            })}
          />
          {recentRuns ? (
            <RecentRunsForCapture
              browseHref={completedRunsHref}
              runs={recentRuns.runs}
              workspaceId={workspaceId}
              workspaceSlug={workspaceSlug}
            />
          ) : null}
          <BeforeYouStart />
        </div>
      </PageContainer>
    );
  }

  const comparisons = await loadBenchmarkComparisonHistory(scope, { workspaceSlug });
  const now = new Date().toISOString();
  const suiteCount = firstUnfilteredPage && !nextAfter ? suites.length : null;
  const pager =
    !after.success || after.data || nextAfter ? (
      <nav aria-label="Benchmark suite pages" className="flex flex-wrap gap-2">
        {!after.success || after.data ? (
          <ButtonLink className="ui-button" href={firstPage}>
            First page
          </ButtonLink>
        ) : null}
        {nextAfter ? (
          <ButtonLink
            className="ui-button"
            href={workspaceBenchmarksPath(workspaceSlug, { ...filters, after: nextAfter })}
          >
            More suites
          </ButtonLink>
        ) : null}
      </nav>
    ) : null;
  return (
    <PageContainer className="pt-5 sm:pt-10">
      {header(
        canEdit ? (
          <ButtonLink className="ui-button" href={newSuiteHref}>
            New suite
          </ButtonLink>
        ) : null,
      )}
      <BenchmarkCatalogFilters
        clearHref={workspaceBenchmarksPath(workspaceSlug, factoryQuery)}
        factoryId={factory.id}
        freshness={
          comparisons?.failed ? (
            <Freshness tone="bad">Trial counts could not be read</Freshness>
          ) : comparisons ? (
            // The history is read a page at a time, so this is when the read
            // finished, not one instant every count shares.
            <Freshness>Trial counts read {formatUtcDateTime(now)}</Freshness>
          ) : undefined
        }
        key={factory.id}
        name={name}
        path={catalogPath}
        purpose={purpose ?? ""}
      />
      <div className="space-y-8">
        <Verdict
          {...catalogVerdict({
            comparisons,
            comparisonHref: (comparison) =>
              workspaceBenchmarkComparisonPath(
                workspaceSlug,
                comparison.suite.id,
                comparison.experimentId,
                factoryQuery,
              ),
          })}
        />
        <BenchmarkWorkflow
          description={`Each step feeds the next. Counts are for ${factory.name}.`}
          steps={catalogWorkflowSteps({
            comparisons,
            hasSuites: suitesKnown,
            hasTasks,
            suiteCount,
          })}
        />
        <ContentSection
          count={suiteCount ?? undefined}
          description={
            comparisons?.failed
              ? "How many tasks each suite holds. Comparison progress could not be loaded."
              : comparisons
                ? "How many tasks each suite holds, and how far its latest comparison got."
                : "How many tasks each suite holds. Comparison results are visible to factory managers."
          }
          headingId="benchmark-suites-heading"
          id="benchmark-suites"
          title="Suites"
        >
          {suites.length ? (
            <BenchmarkSuitesTable
              canEdit={canEdit}
              comparisons={comparisons}
              factoryId={factory.id}
              footer={pager}
              suites={suites}
              workspaceSlug={workspaceSlug}
            />
          ) : (
            <EmptyState
              density="compact"
              description={
                after.success && !after.data
                  ? "Change the search or purpose, or clear the filters to see every suite."
                  : "Start again from the first page of suites."
              }
              headingAs="h3"
              illustration={
                !after.success ? "shield-idle" : after.data ? "page-end" : "search-empty"
              }
              surface="embedded"
              title={
                !after.success
                  ? "This page link is invalid"
                  : after.data
                    ? "No suites on this page"
                    : "No suites match these filters"
              }
            >
              {pager ? <div className="px-4 py-3 sm:px-5">{pager}</div> : null}
            </EmptyState>
          )}
        </ContentSection>
      </div>
    </PageContainer>
  );
}

export default scopeFactoryIndex(BenchmarksPage, {
  picker: "leaf",
  route: "benchmarks",
  title: "Benchmarks",
  resetParams: ["newSuite"],
});

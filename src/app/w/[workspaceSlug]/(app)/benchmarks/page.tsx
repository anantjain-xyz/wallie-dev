import Link from "next/link";
import { z } from "zod";

import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import { BenchmarkCatalogEditor } from "@/features/factory-benchmarks/benchmark-catalog-editor";
import { BenchmarkCatalogFilters } from "@/features/factory-benchmarks/benchmark-catalog-filters";
import { benchmarkPurposeLabel } from "@/features/factory-benchmarks/curation-labels";
import {
  hasBenchmarkTasks,
  loadBenchmarkScope,
  loadBenchmarkSuites,
  loadBenchmarkTaskChoices,
} from "@/features/factory-benchmarks/suites-data";
import {
  workspaceBenchmarksPath,
  workspaceBenchmarkSuitePath,
  workspaceRunsPath,
} from "@/lib/routes";

const dateFormat = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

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

  const { suites, nextAfter } = after.success
    ? await loadBenchmarkSuites(scope, { after: after.data, name, purpose })
    : { suites: [], nextAfter: undefined };
  const emptyCatalog = after.success && !after.data && !filtered && !suites.length;
  const firstRun = emptyCatalog && canEdit && !(await hasBenchmarkTasks(scope));
  return (
    <PageContainer className="pt-5 sm:pt-10">
      <PageHeader
        className="mb-6 sm:mb-6"
        title="Benchmarks"
        actionsRightOnDesktop
        actions={
          <>
            <FactorySelector
              factories={factories}
              resetParams={["newSuite"]}
              selectedValue={factory.id}
            />
            {canEdit ? (
              <Link
                className={firstRun ? "ui-button" : "ui-button ui-button-primary"}
                href={`${workspaceBenchmarksPath(workspaceSlug, { ...filters, after: after.data, newSuite: "1" })}#new-suite`}
              >
                New suite
              </Link>
            ) : null}
          </>
        }
      />
      <section aria-label="Benchmark suites" className="ui-sheet divide-y divide-border">
        {!emptyCatalog && (
          <BenchmarkCatalogFilters
            clearHref={workspaceBenchmarksPath(workspaceSlug, factoryQuery)}
            factoryId={factory.id}
            key={factory.id}
            name={name}
            path={catalogPath}
            purpose={purpose ?? ""}
          />
        )}
        {suites.length ? (
          <ul className="divide-y divide-border">
            {suites.map((suite) => (
              <li
                className="grid min-w-0 items-baseline gap-x-5 gap-y-1 px-4 py-4 sm:px-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_auto]"
                key={suite.suite_id}
              >
                <Link
                  className="justify-self-start rounded-sm text-[15px] font-semibold underline decoration-border-strong underline-offset-4 [overflow-wrap:anywhere] hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  href={workspaceBenchmarkSuitePath(workspaceSlug, suite.suite_id, factoryQuery)}
                >
                  {suite.name}
                </Link>
                <p className="type-secondary flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-muted tabular-nums">
                  <span className="font-semibold text-foreground">
                    {benchmarkPurposeLabel(suite.purpose)}
                  </span>
                  <span>Revision {suite.revision_number}</span>
                  <span>
                    {suite.task_count === 0
                      ? "No tasks"
                      : `${suite.task_count} ${suite.task_count === 1 ? "task" : "tasks"}`}
                  </span>
                </p>
                <p className="type-annotation text-muted">
                  Saved{" "}
                  <time dateTime={suite.created_at}>
                    {dateFormat.format(new Date(suite.created_at))} UTC
                  </time>
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <div className="space-y-2 px-4 py-6 sm:px-5">
            <h2 className="type-section-title">
              {!after.success
                ? "This page link is invalid"
                : after.data
                  ? "No suites on this page"
                  : filtered
                    ? "No suites match these filters"
                    : "No benchmark suites yet"}
            </h2>
            {firstRun ? (
              <>
                <p className="type-secondary text-muted">
                  Open a finished run and choose “Add to suite”.
                </p>
                <Link
                  className="ui-button ui-button-primary"
                  href={workspaceRunsPath(workspaceSlug, factoryQuery)}
                >
                  Browse runs
                </Link>
              </>
            ) : emptyCatalog && !canEdit ? (
              <p className="type-secondary text-muted">
                A factory manager can create a suite to compare configurations on the same work.
              </p>
            ) : null}
          </div>
        )}
        {!after.success || after.data || nextAfter ? (
          <nav
            aria-label="Benchmark suite pages"
            className="flex flex-wrap gap-2 px-4 py-3 sm:px-5"
          >
            {!after.success || after.data ? (
              <Link className="ui-button" href={firstPage}>
                First page
              </Link>
            ) : null}
            {nextAfter ? (
              <Link
                className="ui-button"
                href={workspaceBenchmarksPath(workspaceSlug, { ...filters, after: nextAfter })}
              >
                More suites
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </PageContainer>
  );
}

export default scopeFactoryIndex(BenchmarksPage, {
  picker: "leaf",
  route: "benchmarks",
  title: "Benchmarks",
  resetParams: ["newSuite"],
});

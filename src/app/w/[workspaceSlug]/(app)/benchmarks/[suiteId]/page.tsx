import { WorkspaceResourceScope } from "@/components/app-shell/workspace-factory-page.server";
import "server-only";

import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import {
  FilterBar,
  FilterButton,
  Freshness,
  SegmentedControl,
} from "@/components/insights/filter-bar";
import { formatUtcDate, formatUtcDateTime } from "@/components/insights/format";
import { Stepper } from "@/components/insights/lists";
import { Verdict } from "@/components/insights/verdict";
import { BackLink } from "@/components/ui/back-link";
import { ButtonLink } from "@/components/ui/button";
import { ContentSection, EmptyState } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { BenchmarkComparisonForm } from "@/features/factory-benchmarks/benchmark-comparison-form";
import {
  suiteTaskStats,
  suiteWorkflowSteps,
  taskCoverage,
  type BenchmarkComparisonItem,
} from "@/features/factory-benchmarks/benchmark-insights";
import { BenchmarkMembershipFocus } from "@/features/factory-benchmarks/benchmark-membership-focus";
import { BenchmarkSuiteRevisionSelect } from "@/features/factory-benchmarks/benchmark-suite-revision-select";
import {
  SuiteResultsTable,
  SuiteTaskSummary,
  SuiteTaskTable,
  suiteVerdict,
} from "@/features/factory-benchmarks/benchmark-suite-view";
import { benchmarkPurposeLabel } from "@/features/factory-benchmarks/curation-labels";
import { SuiteCurationForm } from "@/features/factory-benchmarks/suite-curation-form";
import {
  loadBenchmarkComparisonHistory,
  loadBenchmarkScope,
  loadBenchmarkSuiteDetail,
} from "@/features/factory-benchmarks/suites-data";
import { loadBenchmarkExperimentAxes } from "@/lib/factory-benchmarks/experiment-axes";
import {
  workspaceBenchmarkComparisonPath,
  workspaceBenchmarksPath,
  workspaceBenchmarkSuitePath,
  workspaceRunsPath,
} from "@/lib/routes";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

const pageQuery = z.object({
  revision: z.string().uuid().optional(),
  before: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.number().int().max(2_147_483_647))
    .optional(),
});

export default async function BenchmarkSuitePage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string; suiteId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceSlug, suiteId: rawSuiteId }, query] = await Promise.all([params, searchParams]);
  const suiteId = z.string().uuid().safeParse(rawSuiteId);
  const page = pageQuery.safeParse(query);
  if (!suiteId.success || !page.success) notFound();
  const scope = await loadBenchmarkScope(workspaceSlug, query.factory, suiteId.data);
  if (!scope) notFound();
  const comparing = scope.canEdit && query.compare === "1";
  const resultsScope = query.results === "revision" ? "revision" : "all";
  const detail = await loadBenchmarkSuiteDetail(scope, {
    suiteId: suiteId.data,
    revisionId: page.data.revision,
    before: page.data.before,
    edit: query.edit === "suite",
  });
  if (!detail) notFound();
  const { factory, workspaceId } = scope;
  const { selected, latest, editable, members, latestTasks, choices, revisions, nextBefore } =
    detail;
  const [comparisonOptions, { history, historyReadAt }] = await Promise.all([
    comparing && members.length > 0
      ? loadBenchmarkExperimentAxes({
          workspaceId,
          factoryId: factory.id,
          suiteRevisionId: selected.id,
          supabase: scope.supabase,
          admin: createSupabaseAdminClient(),
        })
      : null,
    // Stamped when the history read finishes, not when the slower option read does.
    loadBenchmarkComparisonHistory(scope, {
      workspaceSlug,
      suiteRevisionId: resultsScope === "revision" ? selected.id : undefined,
    }).then((loaded) => ({ history: loaded, historyReadAt: new Date().toISOString() })),
  ]);
  // The factory-wide history is newest first; keep this suite's comparisons.
  const comparisons = history && {
    ...history,
    items: history.items.filter(({ suite }) => suite.id === selected.suite_id),
  };
  const editing = editable && query.edit === "suite";
  const factoryQuery = { factory: factory.id };
  const suitePath = (extra?: Parameters<typeof workspaceBenchmarkSuitePath>[2]) =>
    workspaceBenchmarkSuitePath(workspaceSlug, selected.suite_id, { ...factoryQuery, ...extra });
  const revisionQuery = {
    revision: selected.id,
    before: page.data.before,
    results: resultsScope === "revision" ? "revision" : undefined,
  };
  // Links that stay on this revision keep an open comparison or edit form, and
  // what was chosen in it.
  const stayQuery = {
    ...revisionQuery,
    compare: comparing ? "1" : undefined,
    edit: editing ? "suite" : undefined,
  };
  // Results links also keep an open task, and so its unsaved edits; task links
  // build from stayQuery and set or clear `task` themselves.
  const selectedTaskId = typeof query.task === "string" ? query.task : undefined;
  const resultsQuery = { ...stayQuery, task: selectedTaskId };
  const historical = selected.id !== latest.id;
  const now = new Date().toISOString();
  const stats = suiteTaskStats(members);
  const coverage = taskCoverage(members);
  const comparisonHref = (comparison: BenchmarkComparisonItem) =>
    workspaceBenchmarkComparisonPath(
      workspaceSlug,
      selected.suite_id,
      comparison.experimentId,
      factoryQuery,
    );
  const runHref =
    scope.canEdit && members.length > 0
      ? `${suitePath({ ...revisionQuery, compare: "1" })}#run-comparison`
      : undefined;
  const editHref = editable ? `${suitePath({ edit: "suite" })}#edit-suite` : undefined;
  // Capture accepts runs that finished in success, error or cancelation, and the
  // runs list filters one status at a time, so browsing is left unfiltered.
  const completedRunsHref = workspaceRunsPath(workspaceSlug, factoryQuery);
  const revisionLabel = (entry: { revision_number: number; created_at: string; id: string }) =>
    `Revision ${entry.revision_number}${entry.id === latest.id ? " · latest" : ""}, saved ${formatUtcDate(entry.created_at)}`;
  const revisionOptions = (
    revisions.some(({ id }) => id === selected.id) ? revisions : [selected, ...revisions]
  ).map((entry) => ({
    href: `${suitePath({ ...revisionQuery, revision: entry.id })}`,
    label: revisionLabel(entry),
    value: entry.id,
  }));
  const sections = { run: scope.canEdit, results: Boolean(comparisons) };
  const numbered = sections.run && sections.results;
  return (
    <PageContainer className="pt-5 sm:pt-10">
      <WorkspaceResourceScope
        factoryId={factory.id}
        pathname={workspaceBenchmarkSuitePath(workspaceSlug, rawSuiteId)}
        workspaceSlug={workspaceSlug}
      />
      <PageHeader
        title={selected.name}
        className="mb-6 sm:mb-6"
        description={`${benchmarkPurposeLabel(selected.purpose)} suite in ${factory.name}${factory.status === "archived" ? " (archived)" : ""}. Shows whether this suite is fit to compare configurations, and what its comparisons found.`}
        eyebrow={
          <BackLink
            className="hover:text-foreground"
            href={workspaceBenchmarksPath(workspaceSlug, factoryQuery)}
          >
            Back to benchmarks
          </BackLink>
        }
        eyebrowAsPlain
        actionsRightOnDesktop
        actions={
          <>
            {editable ? (
              <ButtonLink className="ui-button" href={`${suitePath({ edit: "suite" })}#edit-suite`}>
                Edit suite
              </ButtonLink>
            ) : historical ? (
              <ButtonLink className="ui-button" href={suitePath()}>
                View latest revision
              </ButtonLink>
            ) : null}
            {runHref ? (
              <ButtonLink
                className="ui-button"
                href={runHref}
                aria-current={comparing ? "location" : undefined}
              >
                Run comparison
              </ButtonLink>
            ) : null}
          </>
        }
      />
      <FilterBar
        freshness={
          comparisons?.failed ? (
            <Freshness tone="bad">Trial counts could not be read</Freshness>
          ) : comparisons ? (
            // The history is read a page at a time, so this is when the read
            // finished, not one instant every count shares.
            <Freshness>Trial counts read {formatUtcDateTime(historyReadAt)}</Freshness>
          ) : undefined
        }
        label="Suite filters"
      >
        <BenchmarkSuiteRevisionSelect options={revisionOptions} value={selected.id} />
        {comparisons ? (
          <SegmentedControl
            items={[
              {
                href: `${suitePath({ ...resultsQuery, results: "revision" })}#results`,
                label: "Results for this revision",
                value: "revision",
              },
              {
                href: `${suitePath({ ...resultsQuery, results: undefined })}#results`,
                label: "All revisions",
                value: "all",
              },
            ]}
            label="Results"
            value={resultsScope}
          />
        ) : null}
        {page.data.before ? (
          <FilterButton href={suitePath({ ...resultsQuery, before: undefined })}>
            Latest revisions
          </FilterButton>
        ) : null}
        {nextBefore ? (
          <FilterButton href={suitePath({ ...resultsQuery, before: nextBefore })}>
            Older revisions
          </FilterButton>
        ) : null}
      </FilterBar>
      <div className="space-y-8">
        {!scope.canEdit ? (
          <p className="type-secondary text-muted">
            {factory.status === "archived"
              ? "This factory is archived. Existing suites are read-only."
              : "Only factory managers can edit benchmark suites."}
            {comparisons ? "" : " Results are visible to factory managers."}
          </p>
        ) : null}
        <Verdict
          {...suiteVerdict({
            comparisonHref,
            comparisons,
            editHref,
            resultsScope,
            revisionNumber: selected.revision_number,
            runHref,
            stats,
          })}
        />
        <div className="ui-sheet overflow-hidden">
          <Stepper
            label="Benchmark workflow for this suite"
            steps={suiteWorkflowSteps({
              comparisons,
              resultsScope,
              revisionLabel: `Revision ${selected.revision_number}, saved ${formatUtcDate(selected.created_at)}`,
              stats,
            })}
          />
        </div>
        {editing ? (
          <ContentSection
            description="Saving creates a new suite revision. Comparisons already saved keep the revision they used."
            headingId="edit-suite-heading"
            id="edit-suite"
            number={numbered ? 1 : undefined}
            title="Edit suite"
          >
            <SuiteCurationForm
              key={selected.id}
              workspaceId={workspaceId}
              workspaceSlug={workspaceSlug}
              factoryId={factory.id}
              taskChoices={choices}
              cancelHref={`${suitePath({ revision: selected.id, before: page.data.before })}#suite-membership`}
              draft={{
                suiteId: selected.suite_id,
                revisionId: selected.id,
                name: selected.name,
                purpose: selected.purpose,
                selectionTags: selected.selection_tags,
                members,
              }}
            />
          </ContentSection>
        ) : (
          <ContentSection
            actions={
              scope.canEdit ? (
                <Link
                  className="type-secondary font-medium underline underline-offset-4 hover:text-accent"
                  href={completedRunsHref}
                >
                  Add tasks from finished runs
                </Link>
              ) : undefined
            }
            className="scroll-mt-24"
            count={stats.total}
            description="The finished runs this revision replays. A comparison only counts tasks that can be replayed, so coverage here decides what the result can tell you."
            headingId="suite-membership-heading"
            id="suite-membership"
            number={numbered ? 1 : undefined}
            title="Tasks"
          >
            <BenchmarkMembershipFocus key={selected.id} />
            <div className="ui-sheet">
              {members.length ? (
                <>
                  <SuiteTaskSummary
                    coverage={coverage}
                    now={now}
                    revisionNumber={selected.revision_number}
                    stats={stats}
                  />
                  <SuiteTaskTable
                    closeHref={`${suitePath(stayQuery)}#suite-membership`}
                    factoryId={factory.id}
                    latestTasks={latestTasks}
                    members={members}
                    selectedTaskId={selectedTaskId}
                    selectionTags={selected.selection_tags}
                    taskHref={(id) => `${suitePath({ ...stayQuery, task: id })}#task-${id}`}
                    workspaceId={workspaceId}
                    workspaceSlug={workspaceSlug}
                  />
                </>
              ) : (
                <EmptyState
                  density="compact"
                  description="Add tasks in a new revision before running a comparison."
                  illustration="blueprint"
                  surface="embedded"
                  title="No tasks were saved in this revision."
                />
              )}
            </div>
          </ContentSection>
        )}
        {sections.run ? (
          <ContentSection
            className="scroll-mt-24"
            description={
              members.length
                ? `Replay the ${stats.replayable} replayable ${stats.replayable === 1 ? "task" : "tasks"} under a baseline and one change. Nothing runs, and nothing is spent, until you start its trials.`
                : "A comparison replays a suite’s tasks, so this revision needs tasks first."
            }
            headingId="run-comparison-heading"
            id="run-comparison"
            number={numbered ? 2 : undefined}
            title="Run a comparison"
          >
            {comparing && comparisonOptions ? (
              <BenchmarkComparisonForm
                key={`${factory.id}:${selected.id}`}
                cancelHref={`${suitePath(revisionQuery)}#run-comparison`}
                workspaceId={workspaceId}
                workspaceSlug={workspaceSlug}
                factoryId={factory.id}
                suiteId={selected.suite_id}
                suiteRevisionId={selected.id}
                suiteRevisionNumber={selected.revision_number}
                taskCount={members.length}
                replayableTaskCount={stats.replayable}
                options={comparisonOptions}
              />
            ) : (
              <div className="ui-sheet flex flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-5">
                <p className="type-secondary min-w-0 text-muted">
                  {members.length
                    ? `Choose a baseline, one change, scorers and repetitions. Revision ${selected.revision_number} is used.`
                    : `Revision ${selected.revision_number} has no frozen tasks. Save a suite revision with at least one task before running a comparison.`}
                </p>
                {runHref ? (
                  <ButtonLink className="ui-button" href={runHref}>
                    Run comparison
                  </ButtonLink>
                ) : null}
              </div>
            )}
          </ContentSection>
        ) : null}
        {comparisons ? (
          <ContentSection
            className="scroll-mt-24"
            count={
              comparisons.complete && !comparisons.failed ? comparisons.items.length : undefined
            }
            description={
              resultsScope === "revision"
                ? `Comparisons run on revision ${selected.revision_number}.`
                : comparisons.complete
                  ? "Every comparison run on this suite. Different suite revisions replay different tasks, so compare within a revision."
                  : "Comparisons on this suite among the factory’s newest 500. Different suite revisions replay different tasks, so compare within a revision."
            }
            headingId="results-heading"
            id="results"
            number={numbered ? 3 : undefined}
            title="Results"
          >
            <SuiteResultsTable
              comparisonHref={comparisonHref}
              comparisons={comparisons}
              resultsScope={resultsScope}
              empty={
                <p className="type-secondary text-muted">
                  {comparisons.failed ? (
                    "Comparisons could not be loaded. Reload the page to try again."
                  ) : resultsScope === "revision" ? (
                    <>
                      No comparison was saved for revision {selected.revision_number}.{" "}
                      <Link
                        className="underline underline-offset-4"
                        href={`${suitePath({ ...resultsQuery, results: undefined })}#results`}
                      >
                        Show all revisions
                      </Link>
                    </>
                  ) : comparisons.complete ? (
                    "No comparison was saved for this suite yet."
                  ) : (
                    "No comparison on this suite is among this factory’s newest 500."
                  )}
                </p>
              }
            />
          </ContentSection>
        ) : null}
      </div>
    </PageContainer>
  );
}

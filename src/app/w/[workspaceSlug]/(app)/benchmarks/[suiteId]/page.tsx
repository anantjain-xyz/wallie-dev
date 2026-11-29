import { WorkspaceResourceScope } from "@/components/app-shell/workspace-factory-page.server";
import "server-only";

import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { TimeDisplay } from "@/components/shared/time-display";
import { BackLink } from "@/components/ui/back-link";
import {
  MetadataItem,
  MetadataList,
  PageContainer,
  PageHeader,
  PageSection,
} from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import { BenchmarkComparisonForm } from "@/features/factory-benchmarks/benchmark-comparison-form";
import { BenchmarkMembershipFocus } from "@/features/factory-benchmarks/benchmark-membership-focus";
import { BenchmarkTaskSource } from "@/features/factory-benchmarks/benchmark-task-source";
import {
  benchmarkEligibilityLabel,
  benchmarkPurposeLabel,
} from "@/features/factory-benchmarks/curation-labels";
import { SuiteCurationForm } from "@/features/factory-benchmarks/suite-curation-form";
import {
  loadBenchmarkScope,
  loadBenchmarkSuiteDetail,
} from "@/features/factory-benchmarks/suites-data";
import { TaskCurationEditor } from "@/features/factory-benchmarks/task-curation-editor";
import { loadAuthenticatedWorkspaceContext } from "@/features/workspaces/authenticated-context";
import {
  BenchmarkComparisonError,
  listBenchmarkComparisons,
} from "@/lib/factory-benchmarks/comparison";
import { benchmarkComparisonListQuerySchema } from "@/lib/factory-benchmarks/comparison-contracts";
import { loadBenchmarkExperimentAxes } from "@/lib/factory-benchmarks/experiment-axes";
import {
  workspaceBenchmarkComparisonPath,
  workspaceBenchmarksPath,
  workspaceBenchmarkSuitePath,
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
  const comparisonPage = benchmarkComparisonListQuerySchema.safeParse({
    limit: "12",
    beforeCreatedAt: query.beforeComparisonCreatedAt,
    beforeExperimentId: query.beforeComparisonId,
  });
  if (!suiteId.success || !page.success || !comparisonPage.success) notFound();
  const scope = await loadBenchmarkScope(workspaceSlug, query.factory, suiteId.data);
  if (!scope) notFound();
  const comparing = scope.canEdit && query.compare === "1";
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
  const [comparisonOptions, comparisons] = await Promise.all([
    comparing && members.length > 0
      ? loadBenchmarkExperimentAxes({
          workspaceId,
          factoryId: factory.id,
          suiteRevisionId: selected.id,
          supabase: scope.supabase,
          admin: createSupabaseAdminClient(),
        })
      : null,
    factory.canManage
      ? loadAuthenticatedWorkspaceContext(workspaceSlug).then(({ user }) =>
          listBenchmarkComparisons(
            {
              admin: createSupabaseAdminClient(),
              workspaceId,
              factoryId: factory.id,
              actorUserId: user.id,
            },
            { ...comparisonPage.data, suiteRevisionId: selected.id },
          ).catch((error: unknown) => {
            if (error instanceof BenchmarkComparisonError && error.status === 403) return null;
            throw error;
          }),
        )
      : null,
  ]);
  const editing = editable && query.edit === "suite";
  const factoryQuery = { factory: factory.id };
  const suitePath = (extra?: Parameters<typeof workspaceBenchmarkSuitePath>[2]) =>
    workspaceBenchmarkSuitePath(workspaceSlug, selected.suite_id, { ...factoryQuery, ...extra });
  const historical = selected.id !== latest.id;
  const now = new Date().toISOString();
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
        description={`${factory.name} · ${benchmarkPurposeLabel(selected.purpose)}${factory.status === "archived" ? " · Archived" : ""}`}
        eyebrow={
          <BackLink
            className="hover:text-foreground"
            href={workspaceBenchmarksPath(workspaceSlug, factoryQuery)}
          >
            Benchmarks
          </BackLink>
        }
        eyebrowAsPlain
        actionsRightOnDesktop
        actions={
          <>
            {scope.canEdit && members.length > 0 ? (
              <Link
                className="ui-button ui-button-primary"
                href={`${suitePath({ revision: selected.id, compare: "1" })}#compare-configurations`}
                aria-current={comparing ? "location" : undefined}
              >
                Compare configurations
              </Link>
            ) : null}
            {editable ? (
              <Link className="ui-button" href={`${suitePath({ edit: "suite" })}#edit-suite`}>
                Edit suite
              </Link>
            ) : historical ? (
              <Link className="ui-button" href={suitePath()}>
                View latest revision
              </Link>
            ) : null}
          </>
        }
      />
      <div className="space-y-8">
        {!scope.canEdit ? (
          <p className="type-secondary text-muted">
            {factory.status === "archived"
              ? "This factory is archived. Existing suites are read-only."
              : "Only factory managers can edit benchmark suites."}
          </p>
        ) : null}
        {comparing ? (
          <PageSection anchorId="compare-configurations" title="Compare configurations">
            {comparisonOptions ? (
              <BenchmarkComparisonForm
                key={`${factory.id}:${selected.id}`}
                workspaceId={workspaceId}
                workspaceSlug={workspaceSlug}
                factoryId={factory.id}
                suiteId={selected.suite_id}
                suiteRevisionId={selected.id}
                suiteRevisionNumber={selected.revision_number}
                taskCount={members.length}
                options={comparisonOptions}
              />
            ) : (
              <p className="ui-sheet type-secondary px-4 py-5 text-muted sm:px-5">
                Revision {selected.revision_number} has no frozen tasks. Save a suite revision with
                at least one task before comparing configurations.
              </p>
            )}
          </PageSection>
        ) : null}
        <div
          className={
            comparisons
              ? "grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]"
              : undefined
          }
        >
          <PageSection
            anchorId="suite-membership"
            className="min-w-0 scroll-mt-24 [&>header]:mb-3 [&>header]:flex-wrap"
            title="Tasks in this revision"
            statusBadge={
              <Status
                label={`Revision ${selected.revision_number}${historical ? " · Historical" : ""}`}
                value={historical ? "archived" : "approved"}
              />
            }
          >
            <BenchmarkMembershipFocus key={selected.id} />
            <div className="ui-sheet divide-y divide-border">
              {selected.selection_tags ? (
                <p className="type-secondary px-4 py-3 text-muted [overflow-wrap:anywhere] sm:px-5">
                  Selection tags: {selected.selection_tags.join(", ")}
                </p>
              ) : null}
              {members.length ? (
                <ul className="divide-y divide-border">
                  {members.map((task) => {
                    const latestTask = latestTasks.get(task.task_id);
                    const availability = benchmarkEligibilityLabel(task.replay_eligibility);
                    return (
                      <li className="min-w-0 space-y-3 px-4 py-4 sm:px-5" key={task.id}>
                        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                          <h3 className="type-label min-w-0 break-words text-foreground">
                            {task.name}
                          </h3>
                          <p className="type-annotation text-muted">{availability}</p>
                        </div>
                        {task.eligibility_reason ? (
                          <p className="type-secondary whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
                            {task.eligibility_reason}
                          </p>
                        ) : null}
                        <details className="rounded-md border border-border">
                          <summary className="type-label cursor-pointer px-3 py-2.5">
                            Task details
                          </summary>
                          <div className="space-y-3 px-3 pb-3">
                            <MetadataList>
                              <MetadataItem label="Task revision" value={task.revision_number} />
                              <MetadataItem
                                label="Tags"
                                value={task.tags.length ? task.tags.join(", ") : "None"}
                              />
                              <MetadataItem label="Replay eligibility" value={availability} />
                              <MetadataItem
                                label="Source run"
                                value={
                                  <BenchmarkTaskSource
                                    source={task.source}
                                    workspaceSlug={workspaceSlug}
                                  />
                                }
                              />
                            </MetadataList>
                            <div>
                              <h4 className="type-label mb-1 text-foreground">
                                Acceptance criteria
                              </h4>
                              <p className="type-secondary whitespace-pre-wrap [overflow-wrap:anywhere]">
                                {task.acceptance_criteria}
                              </p>
                            </div>
                          </div>
                        </details>
                        {latestTask && latestTask.id !== task.id ? (
                          <p className="type-secondary text-muted">
                            Task revision {latestTask.revision_number} is available to select in a
                            new suite revision.
                          </p>
                        ) : null}
                        {latestTask ? (
                          <TaskCurationEditor
                            workspaceId={workspaceId}
                            factoryId={factory.id}
                            revision={latestTask}
                          />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="type-secondary px-4 py-5 text-muted sm:px-5">
                  No tasks were saved in this revision. Add tasks in a new revision before comparing
                  configurations.
                </p>
              )}
            </div>
          </PageSection>
          {comparisons ? (
            <PageSection
              anchorId="frozen-comparisons"
              className="min-w-0 [&>header]:mb-3"
              title="Frozen comparisons"
              tagline={`Comparisons for Revision ${selected.revision_number}`}
            >
              <div className="ui-sheet divide-y divide-border">
                {comparisons.items.length ? (
                  <ul className="divide-y divide-border">
                    {comparisons.items.map((comparison) => (
                      <li
                        className="min-w-0 space-y-1.5 px-4 py-3 sm:px-5"
                        key={comparison.experimentId}
                      >
                        <Link
                          className="type-secondary rounded-sm font-semibold text-accent underline underline-offset-4 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                          href={workspaceBenchmarkComparisonPath(
                            workspaceSlug,
                            selected.suite_id,
                            comparison.experimentId,
                            factoryQuery,
                          )}
                          prefetch={false}
                        >
                          Comparison from{" "}
                          <TimeDisplay initialNow={now} value={comparison.createdAt} />
                        </Link>
                        <p className="type-annotation text-muted">
                          {comparison.counts.planned} planned · {comparison.counts.terminal}{" "}
                          finished ·{" "}
                          {comparison.scheduleState === "unconfigured"
                            ? "Not scheduled"
                            : `${comparison.counts.pending} pending`}{" "}
                          · {comparison.counts.excluded} excluded
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="type-secondary px-4 py-3 text-muted sm:px-5">
                    {comparisonPage.data.beforeExperimentId
                      ? "No comparisons on this page."
                      : "No comparisons were saved for this revision."}
                    {!comparisonPage.data.beforeExperimentId && latest.revision_number > 1 ? (
                      <>
                        {" "}
                        <Link className="underline underline-offset-4" href="#revision-history">
                          Browse other revisions
                        </Link>
                        {" to find their comparisons."}
                      </>
                    ) : null}
                  </p>
                )}
                {comparisonPage.data.beforeExperimentId || comparisons.nextCursor ? (
                  <nav
                    className="flex flex-wrap gap-2 px-4 py-3 sm:px-5"
                    aria-label="Frozen comparison pages"
                  >
                    {comparisonPage.data.beforeExperimentId ? (
                      <Link
                        className="ui-button"
                        href={`${suitePath({ revision: selected.id })}#frozen-comparisons`}
                        prefetch={false}
                      >
                        Latest comparisons
                      </Link>
                    ) : null}
                    {comparisons.nextCursor ? (
                      <Link
                        className="ui-button"
                        href={`${suitePath({
                          revision: selected.id,
                          beforeComparisonCreatedAt: comparisons.nextCursor.createdAt,
                          beforeComparisonId: comparisons.nextCursor.experimentId,
                        })}#frozen-comparisons`}
                        prefetch={false}
                      >
                        Older comparisons
                      </Link>
                    ) : null}
                  </nav>
                ) : null}
              </div>
            </PageSection>
          ) : null}
        </div>
        {editing ? (
          <PageSection anchorId="edit-suite" className="scroll-mt-24" title="Edit suite">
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
          </PageSection>
        ) : null}
        <PageSection anchorId="revision-history" className="scroll-mt-24" title="Revision history">
          <div className="ui-sheet divide-y divide-border">
            {revisions.length ? (
              <ul className="divide-y divide-border">
                {revisions.map((entry) => (
                  <li
                    className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5"
                    key={entry.id}
                  >
                    <Link
                      aria-current={entry.id === selected.id ? "page" : undefined}
                      className="type-label text-foreground underline-offset-4 hover:text-accent hover:underline"
                      href={suitePath({ revision: entry.id, before: page.data.before })}
                    >
                      Revision {entry.revision_number}
                    </Link>
                    <span className="type-annotation text-muted">
                      {benchmarkPurposeLabel(entry.purpose)} ·{" "}
                      <TimeDisplay initialNow={now} value={entry.created_at} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="type-secondary px-4 py-3 text-muted sm:px-5">
                No older revisions on this page.
              </p>
            )}
            {page.data.before || nextBefore ? (
              <div className="flex flex-wrap gap-2 px-4 py-3 sm:px-5">
                {page.data.before ? (
                  <Link className="ui-button" href={suitePath({ revision: selected.id })}>
                    Latest history
                  </Link>
                ) : null}
                {nextBefore ? (
                  <Link
                    className="ui-button"
                    href={suitePath({ revision: selected.id, before: nextBefore })}
                  >
                    Older revisions
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
        </PageSection>
      </div>
    </PageContainer>
  );
}

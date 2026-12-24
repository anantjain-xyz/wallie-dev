import { WorkspaceResourceScope } from "@/components/app-shell/workspace-factory-page.server";
import { notFound } from "next/navigation";

import { BackLink } from "@/components/ui/back-link";
import { ButtonLink } from "@/components/ui/button";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { FactoryUnavailable } from "@/features/factories/factory-unavailable";
import {
  loadDiagnosisAgents,
  loadPromptRevisionNumbers,
} from "@/features/factory-failures/failure-group-detail-data";
import { FailureGroupDetailView } from "@/features/factory-failures/failure-group-detail-view";
import {
  failureGroupTimeline,
  isCompleteMemberSet,
  newestFirst,
} from "@/features/factory-failures/failure-group-insights";
import { loadGroupProposals } from "@/features/factory-failures/failure-group-proposals";
import { loadFailureGroupScope } from "@/features/factory-failures/failure-group-scope";
import {
  failureEvidenceLabels,
  failureMemberLabel,
  failureMemberObservation,
} from "@/features/factory-failures/failure-member-labels";
import {
  failureCohortIdSchema,
  parseFailureCohortEvidenceQuery,
  parseFailureCohortQuery,
} from "@/lib/factory-failures/cohort-contracts";
import {
  getFailureCohort,
  listFailureRevisionPage,
  loadFailureActivation,
  loadFailureAgentNames,
  loadFailureRevisionOptions,
} from "@/lib/factory-failures/cohorts";
import { workspaceFailureGroupPath, workspaceFailureGroupsPath } from "@/lib/routes";

export default async function FailureGroupPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string; cohortId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceSlug, cohortId }, search] = await Promise.all([params, searchParams]);
  const id = failureCohortIdSchema.safeParse(cohortId);
  if (!id.success) notFound();
  const query = parseFailureCohortQuery(search);
  const evidenceQuery = parseFailureCohortEvidenceQuery(search);
  const scope = await loadFailureGroupScope(workspaceSlug, search.factory);
  if (!scope) return <FactoryUnavailable title="Failure group" workspaceSlug={workspaceSlug} />;
  const data =
    query.success && evidenceQuery.success
      ? await getFailureCohort(scope.supabase, scope, id.data, {
          ...query.data,
          ...evidenceQuery.data,
        })
      : null;
  if (scope.factory.status === "archived" && !data)
    return <FactoryUnavailable title="Failure group" workspaceSlug={workspaceSlug} />;
  const factoryQuery = { factory: scope.factoryId };
  const filters = query.success
    ? {
        symptom: query.data.symptom,
        revision: query.data.revision,
        disposition: query.data.disposition,
        order: query.data.order,
      }
    : {};
  const list = workspaceFailureGroupsPath(workspaceSlug, { ...factoryQuery, ...filters });
  const back = (
    <BackLink className="underline-offset-4 hover:underline" href={list}>
      Back to failure groups
    </BackLink>
  );
  const resourceScope = (
    <WorkspaceResourceScope
      factoryId={scope.factoryId}
      pathname={workspaceFailureGroupPath(workspaceSlug, cohortId)}
      workspaceSlug={workspaceSlug}
    />
  );
  if (!data || !query.success || !evidenceQuery.success) {
    return (
      <PageContainer>
        {resourceScope}
        <PageHeader
          title={
            query.success && evidenceQuery.success
              ? "Failure group unavailable"
              : "Invalid group filters"
          }
          eyebrow={back}
          eyebrowAsPlain
        />
        {!evidenceQuery.success || !query.success ? (
          <ButtonLink
            className="ui-button"
            href={workspaceFailureGroupPath(workspaceSlug, id.data, {
              ...factoryQuery,
              ...filters,
            })}
          >
            Reset group filters
          </ButtonLink>
        ) : query.data.revision ? (
          <ButtonLink
            className="ui-button"
            href={workspaceFailureGroupPath(workspaceSlug, id.data, {
              ...factoryQuery,
              ...filters,
              revision: undefined,
            })}
          >
            Clear revision filter
          </ButtonLink>
        ) : null}
      </PageContainer>
    );
  }

  const { cohort, members, membership_digest: digest } = data;
  const { after, revision } = query.data;
  const { runSearch, observedOn } = evidenceQuery.data;
  const pageQuery = { ...factoryQuery, ...filters, ...evidenceQuery.data };
  const firstPage = after ? workspaceFailureGroupPath(workspaceSlug, id.data, pageQuery) : null;
  const nextPage = data.next_member_id
    ? workspaceFailureGroupPath(workspaceSlug, id.data, {
        ...pageQuery,
        after: data.next_member_id,
      })
    : null;
  // Dates, the daily series and the configuration breakdown are only true
  // when every run in the group is on this page.
  const complete = isCompleteMemberSet({
    after,
    nextMemberId: data.next_member_id,
    runSearch,
    observedOn,
  });
  const rows = complete ? newestFirst(members) : members;
  const timeline = complete ? failureGroupTimeline(members) : null;
  const uniqueRuns = new Map<string, { id: string; label: string; detail: string }>();
  for (const member of rows) {
    if (!uniqueRuns.has(member.run_id)) {
      uniqueRuns.set(member.run_id, {
        id: member.run_id,
        label: failureMemberLabel(member),
        detail: `${failureMemberObservation(member)} · ${failureEvidenceLabels[member.source.evidence_state]}`,
      });
    }
  }
  const split =
    digest && !revision && cohort.failure_count > 1
      ? { digest, runs: [...uniqueRuns.values()], firstPage, nextPage }
      : null;
  const canReview = cohort.review.can_review;
  const [agentNames, active, proposals, diagnosisAgents, promptRevisionNumbers] = await Promise.all(
    [
      loadFailureAgentNames(scope.supabase, scope, [cohort.agent_id]),
      loadFailureActivation(scope.supabase, scope),
      loadGroupProposals(scope.supabase, scope, cohort.parent_cohort_id ?? cohort.id),
      canReview ? loadDiagnosisAgents(scope.supabase, scope) : null,
      loadPromptRevisionNumbers(
        scope.supabase,
        scope,
        members.map(({ configuration }) => configuration.agent_prompt_revision_id),
      ),
    ],
  );
  const [revisionOptions, revisionPage] = await Promise.all([
    loadFailureRevisionOptions(
      scope.supabase,
      scope,
      [
        ...members.map(({ configuration }) => configuration.definition_revision_id),
        revision ?? null,
      ].filter((id): id is string => id !== null),
      active,
    ),
    // The picker's list is optional: a failed read leaves the picker with the
    // revisions this page already names instead of failing the page.
    listFailureRevisionPage(scope.supabase, scope, active).catch((error: unknown) => {
      console.error("Could not read factory revisions for the failure group filter", error);
      return null;
    }),
  ]);
  return (
    <FailureGroupDetailView
      after={after}
      agentNames={agentNames}
      back={back}
      cohort={cohort}
      cohortParam={id.data}
      complete={complete}
      diagnosisAgents={diagnosisAgents}
      factoryQuery={factoryQuery}
      filters={filters}
      firstPage={firstPage}
      members={members}
      nextPage={nextPage}
      observedOn={observedOn}
      pageQuery={pageQuery}
      promptRevisionNumbers={promptRevisionNumbers}
      proposals={proposals}
      resourceScope={resourceScope}
      revision={revision}
      revisionOptions={revisionOptions}
      revisionPage={revisionPage}
      rows={rows}
      runSearch={runSearch}
      scope={scope}
      split={split}
      splitGroups={data.split_groups}
      timeline={timeline}
      workspaceSlug={workspaceSlug}
    />
  );
}

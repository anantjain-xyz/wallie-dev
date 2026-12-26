import { WorkspaceResourceScope } from "@/components/app-shell/workspace-factory-page.server";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { z } from "zod";

import {
  FilterBar,
  FilterButton,
  Freshness,
  SegmentedControl,
} from "@/components/insights/filter-bar";
import { formatCount, formatPercentFromBps, formatUtcDateTime } from "@/components/insights/format";
import { Stepper } from "@/components/insights/lists";
import { Verdict } from "@/components/insights/verdict";
import { BackLink } from "@/components/ui/back-link";
import { ButtonAnchor, ButtonLink } from "@/components/ui/button";
import { ContentSection } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";
import { failureGroupTitle } from "@/features/factory-failures/failure-group-summary";
import { FactoryUnavailable } from "@/features/factories/factory-unavailable";
import {
  ImprovementAdoption,
  adoptionSummary,
} from "@/features/factory-proposals/improvement-adoption";
import { ImprovementAdoptionAction } from "@/features/factory-proposals/improvement-adoption-action";
import { ImprovementCollapsedStep } from "@/features/factory-proposals/improvement-collapsed-step";
import { ImprovementDiff } from "@/features/factory-proposals/improvement-diff";
import {
  ImprovementEvidence,
  evidenceSummary,
} from "@/features/factory-proposals/improvement-evidence";
import {
  adoptionCommand,
  improvementLifecycle,
  improvementReviewStates,
  qualificationState,
  type LifecycleAction,
} from "@/features/factory-proposals/improvement-lifecycle";
import { ImprovementOutcomes } from "@/features/factory-proposals/improvement-outcomes";
import { ImprovementPublishAction } from "@/features/factory-proposals/improvement-publish-action";
import { ImprovementQualification } from "@/features/factory-proposals/improvement-qualification";
import { loadQualificationChoices } from "@/features/factory-proposals/improvement-qualification-choices";
import { loadImprovementReceipts } from "@/features/factory-proposals/improvement-receipts";
import { ImprovementReviewForm } from "@/features/factory-proposals/improvement-review-form";
import { ImprovementRunQualification } from "@/features/factory-proposals/improvement-run-qualification";
import { loadImprovementScope } from "@/features/factory-proposals/improvement-scope";
import { ImprovementTime, ReviewEventLabel } from "@/features/factory-proposals/improvement-status";
import { diagnosisReceiptSchema } from "@/lib/factory-diagnosis/contracts";
import { getFailureCohort } from "@/lib/factory-failures/cohorts";
import type { FactoryImprovementAdoption } from "@/lib/factory-proposals/adoption-contracts";
import { factoryProposalUuidSchema } from "@/lib/factory-proposals/contracts";
import { proposalReviewDispositionSchema } from "@/lib/factory-proposals/workbench-contracts";
import { readImprovementWorkbench } from "@/lib/factory-proposals/workbench";
import {
  workspaceBenchmarksPath,
  workspaceFactoryDefinitionPath,
  workspaceFailureGroupPath,
  workspaceImprovementPath,
  workspaceImprovementsPath,
} from "@/lib/routes";

const reviewCursor = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.number().int().positive().max(2_147_483_647))
  .optional();

const textLink = "underline decoration-border-strong underline-offset-4 hover:text-accent";

type Comparison = FactoryImprovementAdoption["comparisons"]["targeted"];
const passRates = (comparison: Comparison) =>
  `${formatPercentFromBps(comparison.baseline.passRateBps)} → ${formatPercentFromBps(comparison.candidate.passRateBps)}`;

export default async function ImprovementPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string; proposalId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceSlug, proposalId }, search] = await Promise.all([params, searchParams]);
  const id = factoryProposalUuidSchema.safeParse(proposalId);
  if (!id.success) notFound();
  const scope = await loadImprovementScope(workspaceSlug, search.factory);
  if (!scope)
    return <FactoryUnavailable title="Improvement proposal" workspaceSlug={workspaceSlug} />;

  const revision = factoryProposalUuidSchema.optional().safeParse(search.revision);
  const before = reviewCursor.safeParse(search.before);
  const cohort = factoryProposalUuidSchema.optional().safeParse(search.cohort);
  const reviewState = proposalReviewDispositionSchema.safeParse(search.reviewState);
  const factoryQuery = { factory: scope.factoryId };
  const data =
    revision.success && before.success && cohort.success
      ? await readImprovementWorkbench(scope.supabase, scope, {
          proposalId: id.data,
          revisionId: revision.data,
          beforeEvent: before.data,
        })
      : null;
  if (scope.factory.status === "archived" && !data)
    return <FactoryUnavailable title="Improvement proposal" workspaceSlug={workspaceSlug} />;
  const listQuery = {
    ...factoryQuery,
    cohort: cohort.success && cohort.data === data?.cohortId ? cohort.data : undefined,
    reviewState: reviewState.data,
  };
  const back = (
    <BackLink
      className="underline-offset-4 hover:underline"
      href={workspaceImprovementsPath(workspaceSlug, listQuery)}
    >
      Back to improvements
    </BackLink>
  );
  const resourceScope = (
    <WorkspaceResourceScope
      factoryId={scope.factoryId}
      pathname={workspaceImprovementPath(workspaceSlug, proposalId)}
      workspaceSlug={workspaceSlug}
    />
  );
  if (!data) {
    return (
      <PageContainer>
        {resourceScope}
        <PageHeader
          title="Proposal revision unavailable"
          description="This proposal or revision isn’t in this factory, or the link is malformed. Return to Improvements to choose an available revision."
          eyebrow={back}
          eyebrowAsPlain
        />
      </PageContainer>
    );
  }

  const { proposal, latestRevisionId, revisions, review, cohortId } = data;
  const [diagnosis, group, receipts] = await Promise.all([
    cohortId === null
      ? null
      : scope.supabase.rpc("get_factory_diagnosis", {
          p_workspace_id: scope.workspaceId,
          p_factory_id: scope.factoryId,
          p_diagnosis_id: proposal.diagnosisId,
        }),
    cohortId === null
      ? null
      : getFailureCohort(scope.supabase, scope, cohortId, {}).catch(() => null),
    loadImprovementReceipts(scope, proposal.proposalId, proposal.revisionId),
  ]);
  if (diagnosis?.error && diagnosis.error.code !== "P0002") throw diagnosis.error;
  const attribution = diagnosis?.data ? diagnosisReceiptSchema.parse(diagnosis.data) : null;
  const retainedDiagnosis =
    attribution?.cohort_id === cohortId && attribution.diagnosis_id === proposal.diagnosisId
      ? attribution
      : null;

  const historical = proposal.revisionId !== latestRevisionId;
  const dismissed = review.disposition === "dismissed";
  const factoryActive = scope.factory.status === "active";
  const canManage = scope.factory.canManage === true;
  const revisionHref = (revisionId: string, cursor?: number) =>
    workspaceImprovementPath(workspaceSlug, proposal.proposalId, {
      ...listQuery,
      revision: revisionId,
      before: cursor,
    });
  const proposalApi = `/api/workspaces/${scope.workspaceId}/factories/${scope.factoryId}/improvement-proposals/${proposal.proposalId}`;
  const revisionApi = `${proposalApi}/revisions/${proposal.revisionId}`;
  const latestRevisionHref = revisionHref(latestRevisionId);
  const latestRevisionNumber =
    revisions.find(({ revisionId }) => revisionId === latestRevisionId)?.revisionNumber ??
    proposal.revisionNumber;

  const revisionBlocker: ReactNode = historical ? (
    <>
      This is an earlier revision.{" "}
      <Link className={textLink} href={latestRevisionHref}>
        Review the latest proposal revision
      </Link>
      .
    </>
  ) : dismissed ? (
    "This revision was dismissed and can no longer be published or adopted."
  ) : !factoryActive ? (
    "This factory is archived. Its adoption history remains read-only."
  ) : null;
  const command = adoptionCommand({
    activeRelease: receipts.activeRelease,
    adoption: receipts.adoption,
    blocked: Boolean(revisionBlocker),
    publication: receipts.publication,
    workspaceOperator: scope.workspaceOperator,
  });
  const lifecycle = improvementLifecycle({
    proposal: {
      status: proposal.status,
      baseCurrent: proposal.baseCurrent,
      baseActivationNumber: proposal.base.activationNumber,
      revisionNumber: proposal.revisionNumber,
      edits: proposal.edits.length,
      firstDiagnostic: proposal.status === "invalid" ? proposal.diagnostics[0]?.message : undefined,
    },
    latestRevisionNumber,
    historical,
    disposition: review.disposition,
    factoryActive,
    canManage,
    workspaceOperator: scope.workspaceOperator,
    hasFailureGroup: cohortId !== null,
    evidence:
      retainedDiagnosis?.evidence_state === "available"
        ? {
            support: retainedDiagnosis.support_count,
            minimum: retainedDiagnosis.minimum_support,
          }
        : null,
    validation: receipts.validation,
    publication: receipts.publication,
    adoption: receipts.adoption,
    outcomes: receipts.outcomes,
    activeRelease: receipts.activeRelease,
    canAdopt: Boolean(command),
  });

  const verdictAction = lifecycle.verdict.action;
  const qualificationChoices =
    verdictAction?.kind === "run-qualification" && proposal.status === "compiled"
      ? await loadQualificationChoices(scope, {
          base: { revisionId: proposal.base.revisionId, digest: proposal.base.digest },
          candidate: {
            revisionId: proposal.candidate.revisionId,
            digest: proposal.candidate.digest,
          },
        })
      : null;

  const groupHref = cohortId
    ? workspaceFailureGroupPath(workspaceSlug, cohortId, factoryQuery)
    : null;
  const outcomes = receipts.outcomes;
  const rollbackHref = outcomes
    ? `${workspaceFactoryDefinitionPath(workspaceSlug, {
        factory: scope.factoryId,
        revision: outcomes.baseline.revisionId,
        activation: outcomes.baseline.activationNumber,
        restoreFrom: outcomes.candidate.activationNumber,
      })}#candidate-tests`
    : null;

  const { workspaceId } = scope;
  function renderAction(action: LifecycleAction | undefined): ReactNode {
    switch (action?.kind) {
      case "adopt":
        return command ? (
          <ImprovementAdoptionAction
            command={command}
            endpoint={`${revisionApi}/adoption`}
            workspaceId={workspaceId}
          />
        ) : null;
      case "publish":
        return (
          <ImprovementPublishAction
            endpoint={`${revisionApi}/publication`}
            retry={Boolean(receipts.publication)}
          />
        );
      case "run-qualification":
        return qualificationChoices?.kind === "ready" ? (
          <ImprovementRunQualification
            choices={qualificationChoices.choices}
            endpoint={`${revisionApi}/validation`}
          />
        ) : null;
      case "pull-request":
        return (
          <ButtonAnchor className="ui-button ui-button-primary" href={action.url}>
            Open pull request #{action.number}
          </ButtonAnchor>
        );
      case "discussion":
        return review.canReview ? (
          <ButtonLink className="ui-button ui-button-primary" href="#discussion">
            {action.label}
          </ButtonLink>
        ) : null;
      case "rollback":
        return rollbackHref ? (
          <ButtonLink className="ui-button ui-button-primary" href={rollbackHref} prefetch={false}>
            Review rollback
          </ButtonLink>
        ) : null;
      case "failure-group":
        return groupHref ? (
          <ButtonLink className="ui-button ui-button-primary" href={groupHref} prefetch={false}>
            Review the failure group
          </ButtonLink>
        ) : null;
      case "latest-revision":
        return (
          <ButtonLink className="ui-button ui-button-primary" href={latestRevisionHref}>
            Open latest revision
          </ButtonLink>
        );
      default:
        return null;
    }
  }
  const verdictDetail =
    qualificationChoices?.kind === "blocked" ? (
      <>
        {lifecycle.verdict.detail} {qualificationChoices.reason}{" "}
        <Link className={textLink} href={workspaceBenchmarksPath(workspaceSlug, factoryQuery)}>
          Open Benchmarks
        </Link>
      </>
    ) : (
      lifecycle.verdict.detail
    );

  const groupName = group ? failureGroupTitle(group.cohort) : null;
  const description = (
    <>
      {lifecycle.adopted ? "An adopted change" : "A proposed change"}
      {groupHref ? (
        <>
          {" "}
          from the failure group{" "}
          <Link className={textLink} href={groupHref} prefetch={false}>
            {groupName ?? "View failure group"}
          </Link>
        </>
      ) : (
        ` to ${scope.factory.name}`
      )}
      .
    </>
  );
  const freshness =
    lifecycle.adopted && outcomes ? (
      <Freshness>Outcome observed through {formatUtcDateTime(outcomes.observedAt)}</Freshness>
    ) : (
      <Freshness tone={proposal.baseCurrent ? "good" : "warn"}>
        Saved {formatUtcDateTime(proposal.createdAt)} · compared with release #
        {proposal.base.activationNumber},{" "}
        {proposal.baseCurrent ? "still active" : "no longer active"}
      </Freshness>
    );

  const evidence = (sectionId?: string) => (
    <ImprovementEvidence
      cohortId={cohortId}
      diagnosis={retainedDiagnosis}
      diagnosisId={proposal.diagnosisId}
      failureCount={group ? group.cohort.failure_count : null}
      scope={scope}
      sectionId={sectionId}
      workspaceSlug={workspaceSlug}
    />
  );
  const change = (sectionId = "candidate-diff") => (
    <ContentSection
      actions={
        scope.workspaceOperator ? (
          <Link
            className={`type-secondary ${textLink}`}
            href={workspaceFactoryDefinitionPath(workspaceSlug, {
              factory: scope.factoryId,
              revision: proposal.base.revisionId,
            })}
            prefetch={false}
          >
            Open release #{proposal.base.activationNumber}
          </Link>
        ) : undefined
      }
      description={`What adopting would change, compared with release #${proposal.base.activationNumber}${proposal.baseCurrent ? ", the active release" : ", which is no longer active"}.`}
      headingId={`${sectionId}-title`}
      id={sectionId}
      number={2}
      title="Change"
    >
      <div className="ui-sheet min-w-0 p-4 sm:p-5">
        {proposal.status === "compiled" ? (
          <ImprovementDiff proposal={proposal} scope={scope} />
        ) : (
          <ul className="ui-sheet divide-y divide-border" aria-label="Validation errors">
            {proposal.diagnostics.map((diagnostic, index) => (
              <li key={index} className="min-w-0 p-3">
                {diagnostic.path.length ? (
                  <p className="type-annotation font-mono text-muted [overflow-wrap:anywhere]">
                    {diagnostic.path.join(".")}
                  </p>
                ) : null}
                <p className="type-secondary whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {diagnostic.message}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ContentSection>
  );
  const qualification = (
    <ImprovementQualification
      baseActivationNumber={proposal.base.activationNumber}
      canManage={canManage}
      factoryId={scope.factoryId}
      receipt={receipts.validation}
      suites={receipts.suites}
      workspaceSlug={workspaceSlug}
    />
  );
  const adoptionSection = (sectionId?: string) => (
    <ImprovementAdoption
      activeRelease={receipts.activeRelease}
      adoption={receipts.adoption}
      baseActivationNumber={proposal.base.activationNumber}
      canManage={canManage}
      command={command}
      endpoint={`${revisionApi}/adoption`}
      factoryId={scope.factoryId}
      publication={receipts.publication}
      qualification={canManage ? qualificationState(receipts.validation) : null}
      revisionBlocker={revisionBlocker}
      sectionId={sectionId}
      suites={receipts.suites}
      workspaceId={scope.workspaceId}
      workspaceOperator={scope.workspaceOperator}
      workspaceSlug={workspaceSlug}
    />
  );
  const outcomeSection = (
    <ImprovementOutcomes
      adoption={receipts.adoption}
      factoryActive={factoryActive}
      factoryId={scope.factoryId}
      outcomes={outcomes}
      workspaceOperator={scope.workspaceOperator}
      workspaceSlug={workspaceSlug}
    />
  );
  const adopted = receipts.adoption;

  return (
    <PageContainer>
      {resourceScope}
      <PageHeader
        actions={<Status {...lifecycle.status} />}
        actionsRightOnDesktop
        className="mb-6 sm:mb-6"
        description={description}
        eyebrow={back}
        eyebrowAsPlain
        title={
          <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{proposal.rationale}</span>
        }
      />
      <FilterBar freshness={freshness} label="Proposal revision">
        <SegmentedControl
          items={revisions.map((entry) => ({
            value: entry.revisionId,
            label: `Revision ${entry.revisionNumber}`,
            href: revisionHref(entry.revisionId),
          }))}
          label="Revisions"
          value={proposal.revisionId}
        />
        {proposal.previousRevisionId &&
        !revisions.some(({ revisionId }) => revisionId === proposal.previousRevisionId) ? (
          <FilterButton href={revisionHref(proposal.previousRevisionId)}>
            Previous revision
          </FilterButton>
        ) : null}
        <span className="type-secondary inline-flex items-center gap-2 text-muted">
          Discussion
          <Status compact {...improvementReviewStates[review.disposition]} />
        </span>
      </FilterBar>

      <div className="space-y-8">
        <Verdict
          action={renderAction(verdictAction)}
          count={lifecycle.verdict.tone === "neutral" ? lifecycle.currentStep : undefined}
          detail={verdictDetail}
          headline={lifecycle.verdict.headline}
          tone={lifecycle.verdict.tone}
        />

        <section aria-label="Proposal summary" className="ui-sheet min-w-0 overflow-hidden">
          <Stepper label="Proposal lifecycle" steps={lifecycle.steps} />
          {adopted ? null : (
            <dl className="grid border-t border-border text-sm sm:grid-cols-2 sm:divide-x sm:divide-border">
              <div className="min-w-0 space-y-1 px-4 py-4 sm:px-5">
                <dt className="type-label text-muted">Predicted benefit</dt>
                <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {proposal.expectedBenefit}
                </dd>
              </div>
              <div className="min-w-0 space-y-1 border-t border-border px-4 py-4 sm:border-t-0 sm:px-5">
                <dt className="type-label text-muted">Regression risks</dt>
                <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {proposal.regressionRisks || "None recorded"}
                </dd>
              </div>
            </dl>
          )}
        </section>

        {adopted ? (
          <>
            <section aria-labelledby="earlier-steps-title" className="min-w-0 space-y-4">
              <header className="space-y-1">
                <h2 className="type-section-title" id="earlier-steps-title">
                  Steps 1 to 4
                </h2>
                <p className="type-secondary max-w-[65ch] text-muted">
                  Complete. Each row opens the full record: evidence, change, benchmark comparisons
                  and the GitHub receipt.
                </p>
              </header>
              <div className="space-y-2">
                <ImprovementCollapsedStep
                  id="evidence"
                  number={1}
                  summary={evidenceSummary(retainedDiagnosis)}
                  title="Evidence"
                >
                  {evidence("evidence-record")}
                </ImprovementCollapsedStep>
                <ImprovementCollapsedStep
                  id="candidate-diff"
                  number={2}
                  summary={`${formatCount(proposal.edits.length)} ${proposal.edits.length === 1 ? "edit" : "edits"} · compared with release #${proposal.base.activationNumber}`}
                  title="Change"
                >
                  {change("candidate-diff-record")}
                </ImprovementCollapsedStep>
                <ImprovementCollapsedStep
                  id="benchmark-qualification-step"
                  number={3}
                  summary={`Qualified on both suites · targeted pass rate ${passRates(adopted.comparisons.targeted)} · held-out ${passRates(adopted.comparisons.holdout)}`}
                  title="Qualification"
                >
                  {qualification}
                </ImprovementCollapsedStep>
                <ImprovementCollapsedStep
                  id="adoption"
                  number={4}
                  status={<Status compact label="Adopted" value="complete" />}
                  summary={adoptionSummary(adopted)}
                  title="Adoption"
                >
                  {adoptionSection("adoption-record")}
                </ImprovementCollapsedStep>
              </div>
            </section>
            {outcomeSection}
          </>
        ) : (
          <>
            {evidence()}
            {change()}
            {qualification}
            {adoptionSection()}
            {outcomeSection}
          </>
        )}

        <ContentSection
          description={`Notes on revision ${proposal.revisionNumber}. Dismissing closes this revision: it can no longer be published or adopted.`}
          headingId="discussion-title"
          id="discussion"
          title="Discussion"
        >
          <div className="ui-sheet min-w-0 space-y-4 p-4 sm:p-5">
            {historical ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="type-secondary text-muted">Discussion for an earlier revision.</p>
                <ButtonLink className="ui-button" href={latestRevisionHref}>
                  Open latest revision
                </ButtonLink>
              </div>
            ) : dismissed ? (
              <p className="type-secondary text-muted">
                Review is closed because this revision was dismissed. Previous discussion is kept.
              </p>
            ) : !factoryActive ? (
              <p className="type-secondary text-muted">
                This factory is archived. Its discussion is read-only.
              </p>
            ) : !review.canReview ? (
              <p className="type-secondary text-muted">
                Only factory managers can add to this discussion.
              </p>
            ) : null}
            {review.events.length ? (
              <ol className="ui-sheet divide-y divide-border" aria-label="Revision discussion">
                {review.events.map((event) => (
                  <li key={event.id} className="min-w-0 space-y-1.5 p-3">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <ReviewEventLabel action={event.action} />
                      <span className="type-annotation text-muted [overflow-wrap:anywhere]">
                        {event.actorName || "Member name unavailable"}
                      </span>
                      <ImprovementTime instant={event.createdAt} />
                    </div>
                    {event.note ? (
                      <p className="type-secondary whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {event.note}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="type-secondary text-muted">This revision has no discussion yet.</p>
            )}
            {before.data || review.nextEventBefore ? (
              <nav aria-label="Discussion pages" className="flex flex-wrap gap-2">
                {before.data ? (
                  <ButtonLink
                    className="ui-button"
                    href={`${revisionHref(proposal.revisionId)}#discussion`}
                  >
                    Latest comments
                  </ButtonLink>
                ) : null}
                {review.nextEventBefore ? (
                  <ButtonLink
                    className="ui-button"
                    href={`${revisionHref(proposal.revisionId, review.nextEventBefore)}#discussion`}
                  >
                    Earlier comments
                  </ButtonLink>
                ) : null}
              </nav>
            ) : null}
            <ImprovementReviewForm
              key={`${scope.reviewerMemberId}:${proposal.proposalId}`}
              endpoint={`${proposalApi}/review`}
              proposalRevisionId={proposal.revisionId}
              revisionNumber={proposal.revisionNumber}
              reviewerMemberId={scope.reviewerMemberId}
              reviewVersion={review.version}
              canReview={review.canReview && !historical && !dismissed}
            />
          </div>
        </ContentSection>
      </div>
    </PageContainer>
  );
}

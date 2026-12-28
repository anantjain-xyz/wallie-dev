import Form from "next/form";
import Link from "next/link";
import type { ReactNode } from "react";

import { formatUtcDay } from "@/components/insights/format";
import { NextSteps, Stepper, type NextStep, type StepperStep } from "@/components/insights/lists";
import { Verdict } from "@/components/insights/verdict";
import { Button, ButtonLink } from "@/components/ui/button";
import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";
import { ContentSection } from "@/components/ui/page-sections";
import { PAGE_HEADER_TITLE_CLASS, PageContainer, PageHeader } from "@/components/ui/page-shell";
import { runAttemptHref } from "@/features/factory-scorers/run-evaluation-governance";
import type {
  FailureCohortMember,
  FailureCohortSummary,
  FailureRevisionOption,
  FailureRevisionPage,
} from "@/lib/factory-failures/cohort-contracts";
import {
  workspaceAgentDetailPath,
  workspaceAgentsPath,
  workspaceFailureGroupPath,
  workspaceFailureGroupsPath,
  workspaceImprovementsPath,
  workspaceRunDetailPath,
  workspaceScorersPath,
} from "@/lib/routes";
import { cn } from "@/lib/utils";

import { failureValidationPath } from "./failure-evidence-path";
import { FailureGroupDetailFilters } from "./failure-group-detail-filters";
import {
  FailureEvidenceTable,
  FailureGroupConfiguration,
  FailureGroupSize,
} from "./failure-group-detail-sections";
import type { FailureGroupTimeline } from "./failure-group-insights";
import {
  DiagnosisButton,
  DiagnosisProgress,
  DismissGroupButton,
  FailureGroupActions,
  RenameGroupButton,
  ReviewOutcome,
  SplitPanel,
  SplitToggle,
  type DiagnosisAgents,
  type SplitPage,
} from "./failure-group-review";
import {
  failureGroupReasons,
  failureGroupRule,
  FailureGroupStatus,
  failureGroupTitle,
  failureGroupTitleIsCode,
  pluralize,
} from "./failure-group-summary";

export type GroupProposals = {
  count: number;
  more: boolean;
  toReview: number;
  moreToReview: boolean;
} | null;

function lifecycle(
  cohort: FailureCohortSummary,
  timeline: FailureGroupTimeline | null,
  proposals: GroupProposals,
): StepperStep[] {
  const detected: StepperStep = {
    label: "Detected",
    caption: timeline
      ? `${formatUtcDay(timeline.firstSeen)}, first failed run`
      : pluralize(cohort.failure_count, "failed run"),
    state: "done",
  };
  const qualified = cohort.qualification === "qualified";
  const evidence: StepperStep = {
    label: "Enough evidence",
    caption: qualified
      ? `${pluralize(cohort.support_count, "session")}, ${cohort.minimum_support} needed`
      : `${cohort.support_count} of ${cohort.minimum_support} sessions with evidence`,
    state: qualified ? "done" : "current",
  };
  if (cohort.partition || cohort.review.disposition !== "open") {
    return [
      detected,
      { ...evidence, state: qualified ? "done" : "upcoming" },
      {
        label: cohort.partition
          ? "Split from the original group"
          : cohort.review.disposition === "dismissed"
            ? "Dismissed"
            : "Split into 2 groups",
        caption: "Review is closed",
        state: "current",
      },
    ];
  }
  const proposed = proposals ? proposals.count > 0 : null;
  return [
    detected,
    evidence,
    {
      label: "Diagnosis",
      // Diagnosis status isn't readable per group, and a diagnosis can end
      // without drafting a proposal. Only a proposal proves one finished.
      caption: proposed ? "Finished" : "Status unavailable",
      state: proposed ? "done" : qualified ? "current" : "upcoming",
    },
    {
      label: "Improvement proposal",
      caption: !proposals
        ? "Status unavailable"
        : proposals.count
          ? `${proposals.more ? "More than " : ""}${pluralize(proposals.count, "proposal")}${
              proposals.toReview
                ? `, ${proposals.moreToReview ? "more than " : ""}${proposals.toReview} to review`
                : ""
            }`
          : "None yet",
      state: proposals?.toReview ? "current" : proposed ? "done" : "upcoming",
    },
    {
      label: "Adopted and measured",
      caption: proposed ? "Tracked in Improvements" : "Not started",
      state: "upcoming",
    },
  ];
}

export type FailureGroupDetailViewProps = {
  workspaceSlug: string;
  scope: { workspaceId: string; factoryId: string; factory: { status: string } };
  /** The group ID from the URL. */
  cohortParam: string;
  cohort: FailureCohortSummary;
  agentNames: ReadonlyMap<string, string>;
  /** The members loaded (one page), in the order returned. */
  members: readonly FailureCohortMember[];
  /** The rows to show: newest first when `complete`. */
  rows: readonly FailureCohortMember[];
  /** `members` holds every run in the group. */
  complete: boolean;
  timeline: FailureGroupTimeline | null;
  split: SplitPage | null;
  splitGroups: { id: string; side: "remaining" | "selected" }[];
  proposals: GroupProposals;
  diagnosisAgents: DiagnosisAgents | null;
  promptRevisionNumbers: ReadonlyMap<string, number>;
  revisionOptions: ReadonlyMap<string, FailureRevisionOption>;
  revisionPage: FailureRevisionPage | null;
  factoryQuery: { factory: string };
  filters: { symptom?: string; revision?: string; disposition?: string; order?: string };
  pageQuery: Record<string, string | undefined>;
  revision?: string;
  after?: string;
  runSearch?: string;
  observedOn?: string;
  firstPage: string | null;
  nextPage: string | null;
  back: ReactNode;
  resourceScope: ReactNode;
};

/** One failure group: verdict, then four numbered steps ending in the run evidence. */
export function FailureGroupDetailView({
  workspaceSlug,
  scope,
  cohortParam,
  cohort,
  agentNames,
  members,
  rows,
  complete,
  timeline,
  split,
  splitGroups,
  proposals,
  diagnosisAgents,
  promptRevisionNumbers,
  revisionOptions,
  revisionPage,
  factoryQuery,
  filters,
  pageQuery,
  revision,
  after,
  runSearch,
  observedOn,
  firstPage,
  nextPage,
  back,
  resourceScope,
}: FailureGroupDetailViewProps) {
  const rootCohortId = cohort.parent_cohort_id ?? cohort.id;
  const canReview = cohort.review.can_review;
  const evidenceFiltered = Boolean(runSearch || observedOn);
  const agentName = agentNames.get(cohort.agent_id);
  const title = failureGroupTitle(cohort);
  const open = !cohort.partition && cohort.review.disposition === "open";
  const qualified = cohort.qualification === "qualified";
  const reviewEndpoint = `/api/workspaces/${scope.workspaceId}/factories/${scope.factoryId}/failure-groups/${cohort.id}/review`;
  const improvementsHref = workspaceImprovementsPath(workspaceSlug, {
    factory: scope.factoryId,
    cohort: rootCohortId,
  });
  const lineageQuery = { ...factoryQuery, ...filters, revision: undefined };
  const readOnly = cohort.partition
    ? "This split part is read-only. The original group keeps the full history."
    : cohort.review.disposition === "dismissed"
      ? "Review is closed. Run evidence is still available below."
      : cohort.review.disposition === "split"
        ? "Review is closed. The original group keeps all run evidence; the split groups show snapshots."
        : scope.factory.status === "archived"
          ? "This factory is archived. Evidence is read-only."
          : "Only factory managers can diagnose, split or dismiss a group.";
  const diagnosisButton = (primary: boolean) => (
    <DiagnosisButton
      agentsHref={workspaceAgentsPath(workspaceSlug, factoryQuery)}
      improvementsHref={improvementsHref}
      primary={primary}
    />
  );
  const runs = pluralize(cohort.failure_count, "run");
  const verdict = !open ? (
    <Verdict
      detail={readOnly}
      headline={
        cohort.partition
          ? `This part of a split group holds ${runs}.`
          : cohort.review.disposition === "dismissed"
            ? `This group was dismissed with ${pluralize(cohort.failure_count, "failed run")}.`
            : `This group was split. It held ${pluralize(cohort.failure_count, "failed run")}.`
      }
      tone="neutral"
    />
  ) : qualified ? (
    <Verdict
      action={canReview ? diagnosisButton(true) : undefined}
      detail={`${pluralize(cohort.support_count, "session")} ${
        cohort.support_count === 1 ? "has" : "have"
      } evidence (${cohort.minimum_support} needed) and every run used one configuration, so there is enough to investigate. The cause isn’t confirmed yet.`}
      headline={
        timeline
          ? `This group has ${pluralize(cohort.failure_count, "failed run")} since ${formatUtcDay(
              timeline.firstSeen,
            )}, and the last one was on ${formatUtcDay(timeline.lastSeen)}.`
          : `This group has ${pluralize(cohort.failure_count, "failed run")}, all on one configuration.`
      }
      tone="bad"
    />
  ) : (
    <Verdict
      detail={`${failureGroupReasons(cohort).join(". ")}. A diagnosis can still be requested, but it may not name a cause.`}
      headline={`This group has ${pluralize(cohort.failure_count, "failed run")}, but not enough evidence to investigate yet.`}
      tone="warn"
    />
  );
  const decisions: NextStep[] = canReview
    ? [
        {
          key: "diagnose",
          title: "Request a diagnosis",
          detail:
            "An agent reads up to 12 of the most recent sessions with evidence and looks for likely causes. This page shows its progress; any proposals it drafts appear in Improvements.",
          action: diagnosisButton(false),
        },
        {
          key: "split",
          title: "Split the group",
          detail: split
            ? "Use this when the runs fail for two different reasons. The runs you select form one group and the rest another; this group keeps its full history."
            : revision
              ? "Splitting uses every run in the group. View all revisions to split it."
              : "A group with one failed run can’t be split.",
          action: split ? (
            <SplitToggle />
          ) : revision ? (
            <Link
              className="ui-link-action"
              href={workspaceFailureGroupPath(workspaceSlug, cohortParam, {
                ...pageQuery,
                revision: undefined,
              })}
            >
              View all revisions
            </Link>
          ) : undefined,
        },
        {
          key: "dismiss",
          title: "Dismiss the group",
          detail:
            "Use this when it isn’t worth fixing, for example a check you plan to remove. Review closes; run evidence stays available.",
          action: <DismissGroupButton />,
        },
      ]
    : [];
  const evidenceHref = (member: (typeof members)[number]) =>
    member.source.kind === "scorer"
      ? runAttemptHref(
          workspaceSlug,
          member.run_id,
          member.source.evaluation_attempt_id,
          member.source.evaluation_job_id,
        )
      : member.source.evidence_state === "available"
        ? failureValidationPath(workspaceSlug, cohort.id, member.id, { ...pageQuery, after })
        : null;

  return (
    <PageContainer>
      {resourceScope}
      <FailureGroupActions
        agents={diagnosisAgents?.agents}
        agentsTruncated={diagnosisAgents?.truncated}
        agentsUnavailable={diagnosisAgents?.unavailable}
        diagnosisEndpoint={`/api/workspaces/${scope.workspaceId}/factories/${scope.factoryId}/failure-groups/${cohort.id}/diagnoses`}
        diagnosisReadEndpoint={`/api/workspaces/${scope.workspaceId}/factories/${scope.factoryId}/diagnoses`}
        endpoint={reviewEndpoint}
        inconclusive={!qualified}
        label={cohort.review.label}
        revision={cohort.review.revision}
        split={canReview ? split : null}
      >
        <PageHeader
          actions={canReview ? <RenameGroupButton currentName={title} /> : undefined}
          actionsRightOnDesktop
          className="mb-6 sm:mb-6"
          description={`${failureGroupRule(cohort, agentName)} This page shows how big the problem is, what the runs have in common, and what you can do about it.`}
          eyebrow={back}
          eyebrowAsPlain
          title={
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1
                className={cn(
                  PAGE_HEADER_TITLE_CLASS,
                  failureGroupTitleIsCode(cohort) && "font-mono",
                )}
              >
                {title}
              </h1>
              <FailureGroupStatus
                cohort={cohort}
                proposalToReview={open && Boolean(proposals?.toReview)}
              />
            </div>
          }
          titleAsChild
        />
        <FailureGroupDetailFilters
          clearHref={workspaceFailureGroupPath(workspaceSlug, cohortParam, {
            ...factoryQuery,
            ...filters,
            revision: undefined,
            runSearch,
            observedOn,
          })}
          path={workspaceFailureGroupPath(workspaceSlug, cohortParam)}
          pinned={[...revisionOptions.values()]}
          revision={revision ?? ""}
          revisions={revisionPage ?? { options: [], next: null }}
          revisionsEndpoint={`${workspaceFailureGroupsPath(workspaceSlug)}/revisions?factory=${scope.factoryId}`}
          scope={Object.fromEntries(
            Object.entries({
              ...factoryQuery,
              symptom: filters.symptom,
              disposition: filters.disposition,
              order: filters.order,
              runSearch,
              observedOn,
            }).filter((entry): entry is [string, string] => Boolean(entry[1])),
          )}
        />
        <div className="space-y-8">
          {verdict}
          <ContentSection
            headingId="failure-group-size"
            id="size"
            number={1}
            title="How big it is, and whether it is growing"
          >
            <FailureGroupSize cohort={cohort} timeline={timeline} />
          </ContentSection>
          <ContentSection
            description="If the runs share one configuration, that configuration is the first suspect. If they don’t, compare the configurations before deciding."
            headingId="failure-group-common"
            id="common"
            number={2}
            title="What the failing runs have in common"
          >
            <FailureGroupConfiguration
              cohort={cohort}
              complete={complete}
              labels={{
                agentName,
                revisions: revisionOptions,
                promptRevisionNumbers,
                revisionHref: (revisionId) =>
                  workspaceFailureGroupsPath(workspaceSlug, {
                    ...factoryQuery,
                    revision: revisionId,
                  }),
                agentHref: (agentId, promptRevisionId) =>
                  workspaceAgentDetailPath(workspaceSlug, agentId, {
                    ...factoryQuery,
                    revision: promptRevisionId,
                  }),
                scorerHref: (scorerRevisionId) =>
                  workspaceScorersPath(workspaceSlug, {
                    ...factoryQuery,
                    revision: scorerRevisionId,
                  }),
              }}
              members={members}
            />
          </ContentSection>
          <ContentSection
            description="A group stays open until you dismiss it or split it. Asking for a diagnosis doesn’t change the factory."
            headingId="failure-group-decide"
            id="decide"
            number={3}
            title="Decide what to do"
          >
            <div className="ui-sheet">
              <Stepper
                label="Where this group is in the improvement loop"
                steps={lifecycle(cohort, timeline, proposals)}
              />
              {decisions.length ? (
                <NextSteps className="border-t border-border" items={decisions} label="Decisions" />
              ) : (
                <p className="type-secondary border-t border-border px-4 py-3 text-muted sm:px-5">
                  {readOnly}
                </p>
              )}
              {canReview ? (
                <>
                  <SplitPanel />
                  <DiagnosisProgress />
                  <ReviewOutcome />
                </>
              ) : null}
              <div className="type-secondary flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-4 py-3 text-muted sm:px-5">
                <span>
                  {!proposals
                    ? "Improvement proposals for this group couldn’t be loaded."
                    : proposals.count
                      ? `${proposals.more ? "More than " : ""}${pluralize(proposals.count, "improvement proposal")} cite${
                          proposals.count === 1 && !proposals.more ? "s" : ""
                        } this group.`
                      : "No improvement proposals cite this group yet."}{" "}
                  Proposals drafted from a diagnosis are reviewed and adopted in Improvements.
                </span>
                <Link className="ui-link-action" href={improvementsHref} prefetch={false}>
                  {cohort.parent_cohort_id
                    ? "Improvements for the original group"
                    : "Improvements for this group"}
                </Link>
              </div>
              {cohort.parent_cohort_id || splitGroups.length ? (
                <nav
                  aria-label="Split groups"
                  className="flex flex-wrap gap-2 border-t border-border px-4 py-3 sm:px-5"
                >
                  {cohort.parent_cohort_id ? (
                    <ButtonLink
                      className="ui-button"
                      href={workspaceFailureGroupPath(
                        workspaceSlug,
                        cohort.parent_cohort_id,
                        lineageQuery,
                      )}
                    >
                      Original group
                    </ButtonLink>
                  ) : null}
                  {splitGroups.map(({ id: childId, side }) => (
                    <ButtonLink
                      className="ui-button"
                      href={workspaceFailureGroupPath(workspaceSlug, childId, lineageQuery)}
                      key={childId}
                    >
                      {side === "selected" ? "Selected runs group" : "Remaining runs group"}
                    </ButtonLink>
                  ))}
                </nav>
              ) : null}
            </div>
          </ContentSection>
          <ContentSection
            description={
              complete
                ? `The ${pluralize(cohort.failure_count, "failed run")} behind the numbers above, newest first.`
                : evidenceFiltered
                  ? "Failed runs that match the search or day."
                  : `The ${pluralize(cohort.failure_count, "failed run")} behind the numbers above, 25 at a time.`
            }
            headingId="failure-group-evidence"
            id="evidence"
            number={4}
            title="Run evidence"
          >
            {cohort.failure_count > 1 || evidenceFiltered ? (
              <Form
                action={workspaceFailureGroupPath(workspaceSlug, cohortParam)}
                className="mb-3 flex flex-wrap items-center gap-2"
                prefetch={false}
                scroll={false}
              >
                {Object.entries({ ...factoryQuery, ...filters }).map(([name, value]) =>
                  value ? <input key={name} name={name} type="hidden" value={value} /> : null,
                )}
                <input
                  aria-label="Search by session or stage"
                  autoComplete="off"
                  className={cn("ui-input w-full min-w-0 px-3 sm:w-56", FILTER_CONTROL_CLASS)}
                  defaultValue={runSearch}
                  key={`search:${runSearch ?? ""}`}
                  maxLength={120}
                  name="runSearch"
                  placeholder="Search session or stage…"
                  type="search"
                />
                <input
                  aria-label="Failed on (UTC)"
                  className={cn("ui-input w-full px-3 sm:w-auto", FILTER_CONTROL_CLASS)}
                  defaultValue={observedOn}
                  key={`day:${observedOn ?? ""}`}
                  name="observedOn"
                  type="date"
                />
                <Button className={cn("ui-button px-3", FILTER_CONTROL_CLASS)} type="submit">
                  Filter runs
                </Button>
                {evidenceFiltered ? (
                  <ButtonLink
                    className={cn("ui-button px-3", FILTER_CONTROL_CLASS)}
                    href={workspaceFailureGroupPath(workspaceSlug, cohortParam, {
                      ...factoryQuery,
                      ...filters,
                    })}
                    scroll={false}
                  >
                    Clear run filters
                  </ButtonLink>
                ) : null}
              </Form>
            ) : null}
            <div className="ui-sheet">
              {rows.length ? (
                <FailureEvidenceTable
                  evidenceHref={evidenceHref}
                  members={rows}
                  runHref={(member) =>
                    workspaceRunDetailPath(workspaceSlug, member.run_id, {
                      attempt: member.run_attempt_count,
                    })
                  }
                />
              ) : (
                <p className="type-secondary px-4 py-6 text-muted sm:px-5">
                  {after ? "No more run evidence." : "No run evidence matches these filters."}
                </p>
              )}
              {firstPage || nextPage ? (
                <nav
                  aria-label="Evidence pages"
                  className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3 sm:px-5"
                >
                  {firstPage ? (
                    <ButtonLink className="ui-button" href={firstPage}>
                      First 25 runs
                    </ButtonLink>
                  ) : null}
                  {nextPage ? (
                    <ButtonLink className="ui-button" href={nextPage}>
                      Next 25 runs
                    </ButtonLink>
                  ) : null}
                </nav>
              ) : null}
            </div>
          </ContentSection>
        </div>
      </FailureGroupActions>
    </PageContainer>
  );
}

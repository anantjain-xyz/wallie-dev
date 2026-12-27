import Link from "next/link";

import { scopeFactoryIndex } from "@/components/app-shell/workspace-factory-page.server";
import { FilterBar, FilterButton, FilterChip, Freshness } from "@/components/insights/filter-bar";
import { formatUtcDateTime, formatUtcDay } from "@/components/insights/format";
import { Verdict } from "@/components/insights/verdict";
import { ButtonLink } from "@/components/ui/button";
import { ContentSection, EmptyState } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { failureGroupTitle } from "@/features/factory-failures/failure-group-summary";
import { loadActiveWorkspaceFactoryOptions } from "@/features/factories/factory-options-data";
import { FactorySelector } from "@/features/factories/factory-selector";
import { FactoryUnavailable } from "@/features/factories/factory-unavailable";
import {
  improvementListVerdict,
  improvementReviewStates,
  type ListedProposal,
} from "@/features/factory-proposals/improvement-lifecycle";
import { loadImprovementScope } from "@/features/factory-proposals/improvement-scope";
import { ImprovementStatus } from "@/features/factory-proposals/improvement-status";
import { getFailureCohort } from "@/lib/factory-failures/cohorts";
import { factoryProposalUuidSchema } from "@/lib/factory-proposals/contracts";
import { proposalReviewDispositionSchema } from "@/lib/factory-proposals/workbench-contracts";
import { listImprovementProposals } from "@/lib/factory-proposals/workbench";
import {
  workspaceFailureGroupPath,
  workspaceFailureGroupsPath,
  workspaceImprovementPath,
  workspaceImprovementsPath,
} from "@/lib/routes";

const IMPROVEMENTS_FACTORY_RESET_PARAMS = ["cohort"] as const;
const PAGE_DESCRIPTION =
  "Configuration changes proposed from failure diagnoses, newest first, and where each one stands.";
const textLink = "underline decoration-border-strong underline-offset-4 hover:text-accent";

async function ImprovementsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ workspaceSlug }, search] = await Promise.all([params, searchParams]);
  const [scope, factories] = await Promise.all([
    loadImprovementScope(workspaceSlug, search.factory),
    loadActiveWorkspaceFactoryOptions(workspaceSlug),
  ]);
  if (!scope)
    return (
      <FactoryUnavailable
        actions={
          <FactorySelector
            factories={factories}
            resetParams={IMPROVEMENTS_FACTORY_RESET_PARAMS}
            selectedValue="unavailable"
          />
        }
        title="Improvements"
        workspaceSlug={workspaceSlug}
      />
    );
  const factorySelector = (
    <FactorySelector
      factories={factories}
      resetParams={IMPROVEMENTS_FACTORY_RESET_PARAMS}
      selectedValue={scope.factoryId}
    />
  );
  const after = factoryProposalUuidSchema.optional().safeParse(search.after);
  const cohort = factoryProposalUuidSchema.optional().safeParse(search.cohort);
  const reviewState = proposalReviewDispositionSchema
    .optional()
    .safeParse(search.reviewState === "all" ? undefined : search.reviewState);
  const factoryQuery = { factory: scope.factoryId };
  if (!after.success || !cohort.success || !reviewState.success) {
    return (
      <PageContainer>
        <PageHeader
          actions={factorySelector}
          actionsRightOnDesktop
          className="mb-6 sm:mb-6"
          description={PAGE_DESCRIPTION}
          title="Improvements"
        />
        <section className="ui-sheet space-y-3 p-5">
          <h2 className="type-section-title">Invalid proposal filters</h2>
          <p className="type-secondary text-muted">
            The link has a filter value this page doesn’t recognise.
          </p>
          <ButtonLink
            className="ui-button"
            href={workspaceImprovementsPath(workspaceSlug, factoryQuery)}
          >
            Clear filters
          </ButtonLink>
        </section>
      </PageContainer>
    );
  }

  const query = { ...factoryQuery, cohort: cohort.data, reviewState: reviewState.data };
  const [page, group] = await Promise.all([
    listImprovementProposals(scope.supabase, scope, {
      after: after.data,
      cohortId: cohort.data,
      reviewState: reviewState.data,
    }),
    cohort.data ? getFailureCohort(scope.supabase, scope, cohort.data, {}) : null,
  ]);
  const groupHref =
    cohort.data && workspaceFailureGroupPath(workspaceSlug, cohort.data, factoryQuery);
  const nextCursor = page.nextRevisionId ?? page.nextProposalId;
  const empty = !after.data && !reviewState.data && !page.proposals.length;
  const verdict = after.data
    ? null
    : improvementListVerdict({
        complete: !nextCursor,
        forGroup: Boolean(cohort.data),
        proposals: page.proposals,
        reviewState: reviewState.data,
      });
  const proposalHref = (proposal: Pick<ListedProposal, "proposalId" | "revisionId">) =>
    workspaceImprovementPath(workspaceSlug, proposal.proposalId, {
      ...query,
      revision: proposal.revisionId,
    });
  const filterHref = (state?: string) =>
    workspaceImprovementsPath(workspaceSlug, {
      ...factoryQuery,
      cohort: cohort.data,
      reviewState: state,
    });

  return (
    <PageContainer>
      <PageHeader
        actions={factorySelector}
        actionsRightOnDesktop
        className="mb-6 sm:mb-6"
        description={
          groupHref ? (
            <>
              Proposals from the failure group{" "}
              <Link className={textLink} href={groupHref} prefetch={false}>
                {group ? failureGroupTitle(group.cohort) : "View failure group"}
              </Link>
              , newest first.
            </>
          ) : (
            PAGE_DESCRIPTION
          )
        }
        title="Improvements"
      />
      {!empty || groupHref ? (
        <FilterBar
          freshness={<Freshness>Current as of {formatUtcDateTime(new Date())}</Freshness>}
          label="Improvement filters"
        >
          {groupHref ? (
            <FilterChip
              href={workspaceImprovementsPath(workspaceSlug, {
                ...factoryQuery,
                reviewState: reviewState.data,
              })}
              pressed
            >
              {group ? `Failure group: ${failureGroupTitle(group.cohort)}` : "Failure group"}
            </FilterChip>
          ) : null}
          <span className="type-secondary px-1 text-muted">Discussion</span>
          <FilterChip href={filterHref()} pressed={!reviewState.data}>
            All
          </FilterChip>
          {proposalReviewDispositionSchema.options.map((value) => (
            <FilterChip href={filterHref(value)} key={value} pressed={reviewState.data === value}>
              {improvementReviewStates[value].label}
            </FilterChip>
          ))}
          {reviewState.data ? <FilterButton href={filterHref()}>Clear filters</FilterButton> : null}
        </FilterBar>
      ) : null}
      <div className="space-y-8">
        {verdict ? (
          <Verdict
            action={
              verdict.proposal ? (
                <ButtonLink
                  className="ui-button ui-button-primary"
                  href={proposalHref(verdict.proposal)}
                  prefetch={false}
                >
                  Open the latest proposal
                </ButtonLink>
              ) : (
                <ButtonLink
                  className="ui-button ui-button-primary"
                  href={workspaceFailureGroupsPath(workspaceSlug, factoryQuery)}
                >
                  View failure groups
                </ButtonLink>
              )
            }
            count={verdict.count}
            detail={verdict.detail}
            headline={verdict.headline}
          />
        ) : null}

        <ContentSection
          // With no proposals at all the header only restates the empty state; phones skip it.
          className={empty ? "max-sm:[&>header]:hidden" : undefined}
          description="Each proposal moves through five steps: evidence, change, qualification, adoption and outcome. Open one to see where it stands."
          headingId="all-proposals-title"
          id="all-proposals"
          title="All proposals"
        >
          <section aria-label="Improvement proposals" className="ui-sheet min-w-0">
            {page.proposals.length ? (
              <div className="relative overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-[13px] leading-5">
                  <caption className="sr-only">Improvement proposals, newest first</caption>
                  <thead>
                    <tr className="type-annotation border-b border-border text-muted">
                      <th className="px-4 py-2 font-medium sm:pl-5" scope="col">
                        Proposal
                      </th>
                      <th className="px-3 py-2 font-medium" scope="col">
                        Status
                      </th>
                      <th className="px-3 py-2 text-right font-medium sm:pr-5" scope="col">
                        Saved
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {page.proposals.map((proposal) => (
                      <tr className="align-top" key={proposal.proposalId}>
                        <td className="max-w-[28rem] px-4 py-3 sm:pl-5">
                          <Link
                            className="line-clamp-2 rounded-content text-sm font-semibold text-foreground [overflow-wrap:anywhere] hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                            href={proposalHref(proposal)}
                            prefetch={false}
                          >
                            {proposal.rationale}
                          </Link>
                          <span className="type-annotation mt-0.5 line-clamp-1 block text-muted [overflow-wrap:anywhere]">
                            Revision {proposal.revisionNumber} · {proposal.expectedBenefit}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <ImprovementStatus {...proposal} />
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums whitespace-nowrap sm:pr-5">
                          <time dateTime={proposal.createdAt}>
                            {formatUtcDay(proposal.createdAt)}
                          </time>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState
                action={
                  empty ? (
                    !groupHref ? (
                      <ButtonLink
                        className="ui-button"
                        href={workspaceFailureGroupsPath(workspaceSlug, factoryQuery)}
                      >
                        View failure groups
                      </ButtonLink>
                    ) : undefined
                  ) : reviewState.data && !after.data ? (
                    <ButtonLink className="ui-button" href={filterHref()}>
                      Show all discussion states
                    </ButtonLink>
                  ) : undefined
                }
                description={
                  empty
                    ? "Once a failure diagnosis spots a better setup, its proposal lands here for review."
                    : undefined
                }
                headingAs="h2"
                illustration={
                  after.data ? "page-end" : reviewState.data ? "search-empty" : "blueprint"
                }
                surface="embedded"
                title={
                  after.data
                    ? "No more proposals"
                    : reviewState.data
                      ? "No proposals match this discussion state"
                      : groupHref
                        ? "No proposals for this group yet"
                        : "No improvement proposals yet"
                }
              />
            )}
            {after.data || nextCursor ? (
              <nav
                aria-label="Proposal pages"
                className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3 sm:px-5"
              >
                {after.data ? (
                  <ButtonLink
                    className="ui-button"
                    href={workspaceImprovementsPath(workspaceSlug, query)}
                  >
                    First page
                  </ButtonLink>
                ) : null}
                {nextCursor ? (
                  <ButtonLink
                    className="ui-button"
                    href={workspaceImprovementsPath(workspaceSlug, {
                      ...query,
                      after: nextCursor,
                    })}
                  >
                    More proposals
                  </ButtonLink>
                ) : null}
              </nav>
            ) : null}
          </section>
        </ContentSection>
      </div>
    </PageContainer>
  );
}

export default scopeFactoryIndex(ImprovementsPage, {
  route: "improvements",
  title: "Improvements",
  resetParams: IMPROVEMENTS_FACTORY_RESET_PARAMS,
});

import Link from "next/link";

import { formatCount, formatPercent } from "@/components/insights/format";
import { NextSteps, type NextStep } from "@/components/insights/lists";
import { Meter } from "@/components/insights/marks";
import { StatTile, StatTiles } from "@/components/insights/stat-tiles";
import { Verdict } from "@/components/insights/verdict";
import { ButtonLink } from "@/components/ui/button";
import { ContentSection } from "@/components/ui/page-sections";
import type { FailureCohortSummary } from "@/lib/factory-failures/cohort-contracts";
import { cn, titleFromSlug } from "@/lib/utils";

import type { FailureGroupListOverview, PendingProposals } from "./failure-group-insights";
import {
  failureGroupConfigurations,
  failureGroupKind,
  failureGroupReasons,
  failureGroupTitle,
  FailureGroupStatus,
  isOpenFailureGroup,
  pluralize,
} from "./failure-group-summary";
import {
  failureCellClass,
  failureFirstCellClass,
  failureFootClass,
  failureHeadRowClass,
  failureLastCellClass,
  failureLinkClass,
  failureRowClass,
  failureSecondaryClass,
  failureTableClass,
  failureInlineLinkClass,
} from "./failure-table";

type Disposition = "dismissed" | "open" | "split" | undefined;

export type FailureGroupListViewProps = {
  overview: FailureGroupListOverview;
  agentNames: ReadonlyMap<string, string>;
  pending: PendingProposals | null;
  disposition: Disposition;
  /** This is the first page of groups (the largest ones). */
  firstPage: boolean;
  groupHref: (cohortId: string) => string;
  improvementsHref: string;
  pages: { first?: string; next?: string };
};

function taskText(cohort: FailureCohortSummary) {
  return cohort.task_class_slug
    ? `${titleFromSlug(cohort.task_class_slug)} tasks`
    : "task class not recorded";
}

/** Check keys read as code; scorer names and reviewed names read as prose. */
function titleIsCode(cohort: FailureCohortSummary) {
  return cohort.symptom_kind === "validation" && !cohort.review.label && !!cohort.symptom_label;
}

function hasPendingProposal(cohort: FailureCohortSummary, pending: PendingProposals | null) {
  return !cohort.partition && (pending?.byCohort.get(cohort.id) ?? 0) > 0;
}

/** Below sm the verdict keeps its headline and action; the detail sentence waits for wider screens. */
const verdictPhoneClass = "max-sm:[&>p]:hidden";

function ListVerdict({
  overview,
  agentNames,
  groupHref,
}: Pick<FailureGroupListViewProps, "agentNames" | "groupHref" | "overview">) {
  const open = overview.groups.filter(isOpenFailureGroup);
  const largestReady = overview.ready[0];
  if (largestReady) {
    const title = failureGroupTitle(largestReady);
    return (
      <Verdict
        action={
          <ButtonLink
            className="ui-button-primary max-sm:w-full"
            href={groupHref(largestReady.id)}
            prefetch={false}
          >
            Open {title}
          </ButtonLink>
        }
        className={verdictPhoneClass}
        detail={`It has ${pluralize(largestReady.failure_count, "failed run")} from ${
          agentNames.get(largestReady.agent_id) ?? "an agent whose name is unavailable"
        }, ${pluralize(largestReady.support_count, "session")} with evidence and ${failureGroupConfigurations(
          largestReady,
        ).toLowerCase()}. There is enough evidence to investigate; the cause isn’t confirmed yet.`}
        headline={
          overview.complete
            ? `${formatCount(overview.ready.length)} of ${pluralize(open.length, "open group")} ${
                overview.ready.length === 1 ? "is" : "are"
              } ready to investigate, and ${title} is the largest.`
            : `${title} is the largest failure group that is ready to investigate.`
        }
        tone="warn"
      />
    );
  }
  const largest = open[0];
  if (!largest) return null;
  const title = failureGroupTitle(largest);
  return (
    <Verdict
      action={
        <ButtonLink
          className="ui-button-primary max-sm:w-full"
          href={groupHref(largest.id)}
          prefetch={false}
        >
          Open {title}
        </ButtonLink>
      }
      className={verdictPhoneClass}
      detail={`A group is ready once enough sessions have evidence and every run used one configuration. The largest open group, ${title}, has ${pluralize(
        largest.failure_count,
        "failed run",
      )}: ${failureGroupReasons(largest).join(", ").toLowerCase() || "its evidence is inconclusive"}.`}
      headline={
        overview.complete
          ? `None of the ${pluralize(open.length, "open group")} has enough evidence to investigate yet.`
          : "None of the largest open groups has enough evidence to investigate yet."
      }
      tone="neutral"
    />
  );
}

/*
 * Below sm the page goes from the verdict straight to the groups. The size
 * tiles and next steps repeat what the verdict, the row statuses and the
 * list foot already say, so they wait for wider screens.
 */
const phoneHiddenClass = "max-sm:hidden";

function HowMuchIsFailing({
  overview,
  pending,
  improvementsHref,
}: Pick<FailureGroupListViewProps, "improvementsHref" | "overview" | "pending">) {
  const { failures, readyFailures } = overview;
  if (!overview.complete || failures === null || readyFailures === null) return null;
  const open = overview.groups.filter(isOpenFailureGroup);
  return (
    <ContentSection
      className={phoneHiddenClass}
      description="All time, for the groups that match the filters."
      headingId="failure-groups-size"
      id="size"
      title="How much is failing"
    >
      <div className="ui-sheet">
        <StatTiles label="Failure groups, all time">
          <StatTile
            hero
            label="Failed runs in these groups"
            note="A run that failed in two groups counts in each."
            value={formatCount(failures)}
          />
          <StatTile
            label="Open groups"
            note={
              overview.groups.length > open.length
                ? `${pluralize(overview.groups.length - open.length, "closed group")} also listed`
                : undefined
            }
            value={formatCount(open.length)}
          />
          <StatTile
            href="#all-groups"
            label="Ready to investigate"
            meter={{
              label: "Share of failed runs in groups that are ready to investigate",
              max: failures,
              value: readyFailures,
            }}
            note={`${formatCount(readyFailures)} of ${pluralize(failures, "failed run")}`}
            value={formatCount(overview.ready.length)}
          />
          {pending ? (
            <StatTile
              href={improvementsHref}
              label="Proposals to review"
              note={pending.total ? "Drafted from a diagnosis, not yet reviewed" : "None waiting"}
              value={formatCount(pending.total)}
            />
          ) : null}
        </StatTiles>
      </div>
    </ContentSection>
  );
}

function WhatToDoNext({
  overview,
  pending,
  groupHref,
  improvementsHref,
}: Pick<FailureGroupListViewProps, "groupHref" | "improvementsHref" | "overview" | "pending">) {
  const items: NextStep[] = overview.ready.slice(0, 3).map((cohort, index) => {
    const title = failureGroupTitle(cohort);
    return {
      key: cohort.id,
      title: `Investigate ${title}`,
      detail: `${pluralize(cohort.failure_count, "failed run")}, ${failureGroupConfigurations(
        cohort,
      ).toLowerCase()}`,
      action: (
        <ButtonLink
          className={
            index === 0 ? "ui-button px-2.5 py-1 text-xs" : "ui-link-action bg-transparent"
          }
          href={groupHref(cohort.id)}
          prefetch={false}
        >
          Open group<span className="sr-only"> {title}</span>
        </ButtonLink>
      ),
    };
  });
  if (pending?.total) {
    items.push({
      key: "proposals",
      title: `Review ${pluralize(pending.total, "improvement proposal")}`,
      detail: "Drafted from a diagnosis, not yet reviewed",
      action: (
        <Link className="ui-link-action" href={improvementsHref} prefetch={false}>
          Improvements
        </Link>
      ),
    });
  }
  if (!items.length) return null;
  const inconclusive = overview.groups.filter(
    (cohort) => isOpenFailureGroup(cohort) && cohort.qualification === "inconclusive",
  ).length;
  return (
    <ContentSection
      className={phoneHiddenClass}
      description="Largest ready group first. Each one needs a decision: request a diagnosis, split it or dismiss it."
      headingId="failure-groups-next"
      id="next"
      title="What to do next"
    >
      <div className="ui-sheet">
        <NextSteps items={items} />
        {overview.complete && inconclusive ? (
          <p className={failureFootClass}>
            {inconclusive === 1
              ? "The other open group is inconclusive. There is nothing to decide until it has more evidence."
              : `The other ${inconclusive} open groups are inconclusive. There is nothing to decide until they have more evidence.`}
          </p>
        ) : null}
      </div>
    </ContentSection>
  );
}

const tableTitles = {
  all: "All groups",
  open: "Open groups",
  dismissed: "Dismissed groups",
  split: "Split groups",
};

function GroupRow({
  cohort,
  largest,
  total,
  agentNames,
  pending,
  groupHref,
}: {
  cohort: FailureCohortSummary;
  largest: number;
  total: number | null;
  agentNames: ReadonlyMap<string, string>;
  pending: PendingProposals | null;
  groupHref: (cohortId: string) => string;
}) {
  const title = failureGroupTitle(cohort);
  const agent = agentNames.get(cohort.agent_id) ?? "Agent unavailable";
  const proposal = hasPendingProposal(cohort, pending);
  const reasons = failureGroupReasons(cohort);
  const href = groupHref(cohort.id);
  return (
    <tr className={failureRowClass}>
      <td className={failureFirstCellClass}>
        <Link
          className={cn(failureLinkClass, titleIsCode(cohort) && "font-mono")}
          href={href}
          prefetch={false}
        >
          {title}
          <span className="sr-only">
            {" "}
            · {agent} · {taskText(cohort)}
          </span>
        </Link>
        <span className={failureSecondaryClass}>
          {failureGroupKind(cohort)} · {agent} · {taskText(cohort)}
        </span>
      </td>
      <td className={failureCellClass}>
        <span className="flex items-center gap-2">
          <Meter
            className="w-[60px] flex-none"
            label={`Failed runs in ${title}, against the largest group listed`}
            max={largest}
            value={cohort.failure_count}
          />
          <b className="tabular-nums text-foreground">{formatCount(cohort.failure_count)}</b>
        </span>
        {total ? (
          <span className={failureSecondaryClass}>
            {formatPercent(cohort.failure_count / total)} of failed runs listed
          </span>
        ) : null}
      </td>
      <td className={cn(failureCellClass, "whitespace-nowrap text-right tabular-nums")}>
        {pluralize(cohort.support_count, "session")}
        <span className={failureSecondaryClass}>{cohort.minimum_support} needed</span>
      </td>
      <td className={failureLastCellClass}>
        <FailureGroupStatus cohort={cohort} proposalToReview={proposal} />
        <span className={failureSecondaryClass}>
          {cohort.partition || cohort.review.disposition !== "open" ? (
            "Run evidence stays available"
          ) : cohort.qualification === "qualified" || proposal ? (
            <>
              {cohort.qualification === "qualified"
                ? failureGroupConfigurations(cohort)
                : reasons.join(" · ")}{" "}
              ·{" "}
              <Link className={failureInlineLinkClass} href={href} prefetch={false}>
                {proposal ? "Review proposal" : "Investigate"}
                <span className="sr-only">
                  {" "}
                  {proposal ? "for " : ""}
                  {title}
                </span>
              </Link>
            </>
          ) : (
            reasons.join(" · ")
          )}
        </span>
      </td>
    </tr>
  );
}

/**
 * One group as a two-line row on phones, in place of the table: name and
 * failed runs, then context (or, for an inconclusive group, why) and status.
 * The whole row is the link; its name reads in the same order.
 */
function GroupPhoneRow({
  cohort,
  agentNames,
  pending,
  groupHref,
}: {
  cohort: FailureCohortSummary;
  agentNames: ReadonlyMap<string, string>;
  pending: PendingProposals | null;
  groupHref: (cohortId: string) => string;
}) {
  const title = failureGroupTitle(cohort);
  const context = `${agentNames.get(cohort.agent_id) ?? "Agent unavailable"} · ${taskText(cohort)}`;
  const proposal = hasPendingProposal(cohort, pending);
  const reasons =
    isOpenFailureGroup(cohort) && !proposal && cohort.qualification !== "qualified"
      ? failureGroupReasons(cohort)
      : [];
  return (
    <li className="border-b border-border last:border-b-0">
      <Link
        className="flex min-h-[72px] flex-col justify-center gap-1 px-4 py-2.5 transition-colors hover:bg-control-hover focus-visible:outline-2 focus-visible:-outline-offset-2! focus-visible:outline-accent"
        href={groupHref(cohort.id)}
        prefetch={false}
      >
        <span className="flex items-baseline gap-3">
          <span
            className={cn(
              "type-body line-clamp-2 min-w-0 flex-1 font-semibold text-foreground [overflow-wrap:anywhere]",
              titleIsCode(cohort) && "font-mono",
            )}
          >
            {title}
          </span>
          <span className="sr-only"> · </span>
          <span className="type-body flex-none font-semibold tabular-nums text-foreground">
            {formatCount(cohort.failure_count)}
            <span className="sr-only"> failed runs</span>
          </span>
        </span>
        <span className="type-secondary flex items-center gap-3 text-muted">
          <span className="sr-only"> · </span>
          <span className="min-w-0 flex-1 truncate">
            {reasons.length ? reasons.join(" · ") : context}
          </span>
          {reasons.length ? <span className="sr-only"> · {context}</span> : null}
          <span className="sr-only"> · </span>
          <span className="flex-none">
            <FailureGroupStatus cohort={cohort} proposalToReview={proposal} />
          </span>
        </span>
      </Link>
    </li>
  );
}

function GroupTable({
  overview,
  agentNames,
  pending,
  disposition,
  groupHref,
  pages,
}: Pick<
  FailureGroupListViewProps,
  "agentNames" | "disposition" | "groupHref" | "overview" | "pages" | "pending"
>) {
  const largest = Math.max(...overview.groups.map((cohort) => cohort.failure_count));
  return (
    <ContentSection
      description="Largest first, by failed runs. Open a group to see its runs, request a diagnosis, split it or dismiss it."
      headingId="failure-groups-table"
      id="all-groups"
      title={tableTitles[disposition ?? "all"]}
    >
      <section aria-label="Failure groups" className="ui-sheet">
        <div
          aria-hidden="true"
          className={cn(failureHeadRowClass, "flex justify-between px-4 py-2.5 sm:hidden")}
        >
          <span>Group</span>
          <span>Failed runs</span>
        </div>
        <ul className="sm:hidden" role="list">
          {overview.groups.map((cohort) => (
            <GroupPhoneRow
              agentNames={agentNames}
              cohort={cohort}
              groupHref={groupHref}
              key={cohort.id}
              pending={pending}
            />
          ))}
        </ul>
        <div className="relative overflow-x-auto max-sm:hidden">
          <table className={failureTableClass}>
            <thead>
              <tr className={failureHeadRowClass}>
                <th className="px-4 py-2.5 sm:px-5" scope="col">
                  Group
                </th>
                <th className="px-3 py-2.5" scope="col">
                  Failed runs
                </th>
                <th className="px-3 py-2.5 text-right" scope="col">
                  Evidence
                </th>
                <th className="px-4 py-2.5 sm:px-5" scope="col">
                  Status and next step
                </th>
              </tr>
            </thead>
            <tbody>
              {overview.groups.map((cohort) => (
                <GroupRow
                  agentNames={agentNames}
                  cohort={cohort}
                  groupHref={groupHref}
                  key={cohort.id}
                  largest={largest}
                  pending={pending}
                  total={overview.failures}
                />
              ))}
            </tbody>
          </table>
        </div>
        <div className={failureFootClass}>
          {overview.complete && overview.failures !== null ? (
            <span>
              {pluralize(overview.groups.length, "group")} ·{" "}
              {pluralize(overview.failures, "failed run")}
            </span>
          ) : (
            <span>{pluralize(overview.groups.length, "group")} on this page, largest first</span>
          )}
          {disposition === "open" ? (
            <span>
              Dismissed and split groups keep their run evidence. Use the chips to see them.
            </span>
          ) : null}
          {pages.first || pages.next ? (
            <nav aria-label="Failure group pages" className="flex flex-wrap gap-2">
              {pages.first ? (
                <ButtonLink className="ui-button" href={pages.first}>
                  First 25 groups
                </ButtonLink>
              ) : null}
              {pages.next ? (
                <ButtonLink className="ui-button" href={pages.next}>
                  Next 25 groups
                </ButtonLink>
              ) : null}
            </nav>
          ) : null}
        </div>
      </section>
    </ContentSection>
  );
}

/**
 * The failure group list below the filter row: verdict, size, what to do next,
 * then the ranked table. The time-based parts of the design (period, trend,
 * movers, per-group days) need reads the list RPC doesn't have yet.
 */
export function FailureGroupListView(props: FailureGroupListViewProps) {
  const decisionView =
    props.firstPage && props.disposition !== "dismissed" && props.disposition !== "split";
  return (
    <div className="space-y-8">
      {decisionView ? (
        <>
          <ListVerdict {...props} />
          <HowMuchIsFailing {...props} />
          <WhatToDoNext {...props} />
        </>
      ) : null}
      <GroupTable {...props} />
    </div>
  );
}

import Link from "next/link";
import type { ReactNode } from "react";

import { ColumnChart } from "@/components/insights/charts";
import { formatCount, formatUtcDateTime, formatUtcDay } from "@/components/insights/format";
import { FactList, type Fact } from "@/components/insights/lists";
import { RankedBars } from "@/components/insights/marks";
import { StatTile, StatTiles } from "@/components/insights/stat-tiles";
import type {
  FailureCohortMember,
  FailureCohortSummary,
  FailureRevisionOption,
} from "@/lib/factory-failures/cohort-contracts";
import { cn } from "@/lib/utils";

import {
  configurationBreakdown,
  distinctRuns,
  type ConfigurationDimension,
  type FailureGroupTimeline,
} from "./failure-group-insights";
import { failureMemberLabel } from "./failure-member-labels";
import { pluralize } from "./failure-group-summary";
import {
  failureCellClass,
  failureFirstCellClass,
  failureHeadRowClass,
  failureLastCellClass,
  failureLinkClass,
  failureRowClass,
  failureSecondaryClass,
  failureTableClass,
  failureInlineLinkClass,
} from "./failure-table";

/* ------------------------------------------------------- 1. size and trend */

export function FailureGroupSize({
  cohort,
  timeline,
}: {
  cohort: FailureCohortSummary;
  /** Present only when every run in the group was loaded. */
  timeline: FailureGroupTimeline | null;
}) {
  return (
    <div className="ui-sheet">
      <StatTiles label="Size of this group">
        <StatTile label="Failed runs" note="All time" value={formatCount(cohort.failure_count)} />
        <StatTile
          label="Sessions with evidence"
          note={`${cohort.minimum_support} needed to investigate`}
          value={formatCount(cohort.support_count)}
        />
        {timeline ? (
          <>
            <StatTile
              label="First seen"
              note={formatUtcDateTime(timeline.firstSeen, { year: true })}
              value={formatUtcDay(timeline.firstSeen)}
            />
            <StatTile
              label="Last seen"
              note={formatUtcDateTime(timeline.lastSeen, { year: true })}
              value={formatUtcDay(timeline.lastSeen)}
            />
          </>
        ) : (
          <StatTile
            label="Configurations"
            note={
              cohort.version_count === 1 ? "Every run used the same one" : "Compare them in step 2"
            }
            value={formatCount(cohort.version_count)}
          />
        )}
      </StatTiles>
      {timeline ? (
        <div className="border-t border-border px-4 py-4 sm:px-5">
          <ColumnChart
            categories={timeline.days.map(({ day }) => formatUtcDay(day))}
            categoryTitle="Day (UTC)"
            description="Runs in this group, last 14 days, UTC"
            format="int"
            height={190}
            series={[
              {
                color: "bad",
                name: "Failed runs",
                values: timeline.days.map(({ failedRuns }) => failedRuns),
              },
            ]}
            title="Failed runs per day"
          />
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------ 2. what runs share */

type ConfigurationLabels = {
  agentName: string | undefined;
  revisions: ReadonlyMap<string, FailureRevisionOption>;
  promptRevisionNumbers: ReadonlyMap<string, number>;
  revisionHref: (revisionId: string) => string;
  agentHref: (agentId: string, promptRevisionId: string) => string;
  scorerHref: (scorerRevisionId: string) => string;
};

function revisionName(option: FailureRevisionOption | undefined) {
  return option ? option.label.replace(/^Factory revision · /, "") : "Revision unavailable";
}

function agentRevisionName(labels: ConfigurationLabels, promptRevisionId: string) {
  const number = labels.promptRevisionNumbers.get(promptRevisionId);
  const agent = labels.agentName ?? "Agent unavailable";
  return number ? `${agent}, prompt revision ${number}` : `${agent}, revision unavailable`;
}

function SharedConfiguration({
  cohort,
  member,
  stage,
  labels,
}: {
  cohort: FailureCohortSummary;
  member: FailureCohortMember;
  stage: ReactNode | null;
  labels: ConfigurationLabels;
}) {
  const { configuration, source } = member;
  const definition = configuration.definition_revision_id
    ? labels.revisions.get(configuration.definition_revision_id)
    : undefined;
  const items: Fact[] = [
    {
      label: "Factory revision",
      value: configuration.definition_revision_id ? (
        <Link
          className={failureInlineLinkClass}
          href={labels.revisionHref(configuration.definition_revision_id)}
          prefetch={false}
        >
          {revisionName(definition)}
          {definition?.detail ? ` · ${definition.detail}` : ""}
        </Link>
      ) : (
        "Not recorded"
      ),
    },
    {
      label: "Agent",
      value: (
        <Link
          className={failureInlineLinkClass}
          href={labels.agentHref(configuration.agent_id, configuration.agent_prompt_revision_id)}
          prefetch={false}
        >
          {agentRevisionName(labels, configuration.agent_prompt_revision_id)}
        </Link>
      ),
    },
    { label: "Model", value: `${configuration.model_provider} / ${configuration.model_name}` },
    ...(source.kind === "scorer"
      ? [
          {
            label: "Scorer",
            value: (
              <Link
                className={failureInlineLinkClass}
                href={labels.scorerHref(source.scorer_revision_id)}
                prefetch={false}
              >
                {cohort.symptom_label ?? "Scorer"}, the revision that ran
              </Link>
            ),
          },
        ]
      : cohort.symptom_label
        ? [{ label: "Check", value: <span className="font-mono">{cohort.symptom_label}</span> }]
        : []),
    ...(stage ? [{ label: "Stage", value: stage }] : []),
  ];
  return <FactList items={items} />;
}

const dimensionTitles: Record<ConfigurationDimension, string> = {
  definitionRevision: "Factory revision",
  executionRevision: "Execution revision",
  agentRevision: "Agent prompt revision",
  model: "Model",
  scorerRevision: "Scorer revision",
  stage: "Stage",
};

export function FailureGroupConfiguration({
  cohort,
  members,
  complete,
  labels,
}: {
  cohort: FailureCohortSummary;
  members: readonly FailureCohortMember[];
  /** `members` holds every run in the group. */
  complete: boolean;
  labels: ConfigurationLabels;
}) {
  const breakdown = complete && members.length ? configurationBreakdown(members) : null;
  const runs = complete ? distinctRuns(members) : cohort.failure_count;
  if (cohort.version_count === 1 && members[0]) {
    const stages = breakdown?.stage;
    const stage =
      stages && stages.length === 1
        ? `${stages[0]!.key ?? "Stage not recorded"} · ${runs} of ${runs} runs`
        : stages
          ? stages
              .map(({ key, runs: count }) => `${key ?? "Stage not recorded"} (${count})`)
              .join(", ")
          : null;
    return (
      <div className="ui-sheet space-y-3 px-4 py-4 sm:px-5">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold">
            One configuration produced all {pluralize(cohort.failure_count, "run")}
          </h3>
          <p className="type-secondary text-muted">
            The agent and scorer lines open the exact revision that ran. The factory revision line
            lists the failure groups seen on that revision.
          </p>
        </div>
        <SharedConfiguration
          cohort={cohort}
          labels={labels}
          member={members[0]}
          stage={
            stage ? <span className={cn(stages?.length === 1 && "font-mono")}>{stage}</span> : null
          }
        />
      </div>
    );
  }
  if (!breakdown) {
    return (
      <div className="ui-sheet space-y-1 px-4 py-4 sm:px-5">
        <h3 className="text-sm font-semibold">
          Runs used {pluralize(cohort.version_count, "configuration")}
        </h3>
        <p className="type-secondary max-w-[65ch] text-muted">
          {members.length
            ? "The breakdown by revision and model needs every run in the group on one page (25 or fewer). Compare the runs in the run evidence below."
            : "No runs match the current filters."}
        </p>
      </div>
    );
  }
  const dimensions = (Object.keys(dimensionTitles) as ConfigurationDimension[]).filter(
    (dimension) => breakdown[dimension].length > 1,
  );
  const name = (dimension: ConfigurationDimension, key: string | null) => {
    if (key === null) return "Not recorded";
    if (dimension === "definitionRevision") return revisionName(labels.revisions.get(key));
    if (dimension === "agentRevision") return agentRevisionName(labels, key);
    if (dimension === "executionRevision" || dimension === "scorerRevision")
      return `Revision ${key.slice(0, 8)}`;
    return key;
  };
  // Revisions with their own page stay linked when the configurations differ.
  const href = (dimension: ConfigurationDimension, key: string | null) => {
    if (key === null) return undefined;
    if (dimension === "definitionRevision") return labels.revisionHref(key);
    if (dimension === "agentRevision") return labels.agentHref(cohort.agent_id, key);
    if (dimension === "scorerRevision") return labels.scorerHref(key);
    return undefined;
  };
  return (
    <div className="ui-sheet">
      <div className="space-y-0.5 border-b border-border px-4 py-3 sm:px-5">
        <h3 className="text-sm font-semibold">
          Runs used {pluralize(cohort.version_count, "configuration")}
        </h3>
        <p className="type-secondary text-muted">
          Failed runs by each part of the configuration that differs. Compare the largest parts
          before deciding.
        </p>
      </div>
      {dimensions.length ? (
        <div className="grid gap-x-8 gap-y-5 px-4 py-4 sm:px-5 md:grid-cols-2">
          {dimensions.map((dimension) => (
            <div className="@container min-w-0 space-y-2" key={dimension}>
              <h4 className="type-label text-muted">{dimensionTitles[dimension]}</h4>
              <RankedBars
                label={`Failed runs by ${dimensionTitles[dimension].toLowerCase()}`}
                max={runs}
                rows={breakdown[dimension].map(({ key, runs: count }) => ({
                  key: key === null ? "missing" : `value:${key}`,
                  label: name(dimension, key),
                  href: href(dimension, key),
                  note: `of ${runs}`,
                  value: count,
                }))}
                valueHeader="Failed runs"
              />
            </div>
          ))}
        </div>
      ) : (
        <p className="type-secondary px-4 py-4 text-muted sm:px-5">
          None of the parts shown here differ between the runs. Compare the runs in the run evidence
          below.
        </p>
      )}
    </div>
  );
}

/* --------------------------------------------------------- 4. run evidence */

const evidenceStates = {
  available: "Available",
  withheld: "Withheld",
  unavailable: "Unavailable",
} as const;

export function FailureEvidenceTable({
  members,
  runHref,
  evidenceHref,
}: {
  members: readonly FailureCohortMember[];
  runHref: (member: FailureCohortMember) => string;
  /** The check output or the evaluation; null when there is nothing to open. */
  evidenceHref: (member: FailureCohortMember) => string | null;
}) {
  return (
    <div className="relative overflow-x-auto">
      <table className={failureTableClass}>
        <thead>
          <tr className={failureHeadRowClass}>
            <th className="px-4 py-2.5 sm:px-5" scope="col">
              Run
            </th>
            <th className="px-3 py-2.5" scope="col">
              Stage
            </th>
            <th className="px-3 py-2.5" scope="col">
              Failed at (UTC)
            </th>
            <th className="px-3 py-2.5" scope="col">
              Evidence
            </th>
            <th className="px-4 py-2.5 sm:px-5" scope="col">
              <span className="sr-only">Open evidence</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {members.map((member) => {
            const label = failureMemberLabel(member);
            const session = member.session_title?.trim();
            const number = member.session_number == null ? null : `#${member.session_number}`;
            const evidence = evidenceHref(member);
            return (
              <tr className={failureRowClass} key={member.id}>
                <td className={failureFirstCellClass}>
                  <Link className={failureLinkClass} href={runHref(member)} prefetch={false}>
                    {session || (number ? `Session ${number}` : "Session title not recorded")}
                    <span className="sr-only">
                      {" "}
                      · {member.stage_name?.trim() || "Stage not recorded"} · Attempt{" "}
                      {member.run_attempt_count}
                    </span>
                  </Link>
                  <span className={failureSecondaryClass}>
                    {number ? `Session ${number} · ` : ""}attempt {member.run_attempt_count}
                  </span>
                </td>
                <td className={cn(failureCellClass, "font-mono text-xs")}>
                  {member.stage_name?.trim() || (
                    <span className="font-sans text-muted">Not recorded</span>
                  )}
                </td>
                <td className={cn(failureCellClass, "whitespace-nowrap tabular-nums")}>
                  <time dateTime={member.observed_at}>
                    {formatUtcDateTime(member.observed_at, { year: true }).replace(/ UTC$/, "")}
                  </time>
                </td>
                <td className={cn(failureCellClass, "text-muted")}>
                  {evidenceStates[member.source.evidence_state]}
                </td>
                <td className={cn(failureLastCellClass, "whitespace-nowrap text-right")}>
                  {evidence ? (
                    <Link
                      aria-label={`${
                        member.source.kind === "scorer" ? "Open evaluation" : "Open check output"
                      } for ${label}`}
                      className={failureInlineLinkClass}
                      href={evidence}
                      prefetch={false}
                    >
                      {member.source.kind === "scorer" ? "Open evaluation" : "Open check output"}
                    </Link>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

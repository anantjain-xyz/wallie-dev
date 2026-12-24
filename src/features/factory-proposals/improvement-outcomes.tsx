import Link from "next/link";
import type { ReactNode } from "react";

import {
  formatCount,
  formatPercentFromBps,
  formatUsd,
  formatUtcDateTime,
} from "@/components/insights/format";
import { Legend } from "@/components/insights/legend";
import { RangeMark, SegmentBar } from "@/components/insights/marks";
import { compareMeasures, StatTile, StatTiles } from "@/components/insights/stat-tiles";
import { ButtonLink } from "@/components/ui/button";
import { ContentSection } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import type { FactoryImprovementAdoption } from "@/lib/factory-proposals/adoption-contracts";
import type { FactoryImprovementOutcomes } from "@/lib/factory-proposals/outcome-contracts";
import { workspaceFactoryDefinitionPath } from "@/lib/routes";

import { completedSessions, outcomeState, outcomeStates } from "./improvement-lifecycle";

type Cohort = FactoryImprovementOutcomes["baseline"];
type Metric = { label: string; value: (cohort: Cohort) => ReactNode };

const spendLabels = {
  no_attempts: "No attempts",
  unavailable: "Unavailable",
  partial: "Partial cost coverage",
  estimated: "Includes estimates",
  measured: "Measured",
} satisfies Record<Cohort["spend"]["state"], string>;

const percentage = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 2,
});
const percent = (bps: number) => percentage.format(bps / 10_000);
const ratio = (bps: number | null) => (bps === null ? null : bps / 10_000);
const link = "underline decoration-border-strong underline-offset-4 hover:text-accent";

/**
 * A cohort's known spend with its own coverage: partial sums carry "+", and an
 * unknown amount stays a label rather than a number.
 */
export function spendSummary(spend: Cohort["spend"]) {
  if (spend.knownUsd === null) return spendLabels[spend.state].toLowerCase();
  const amount = formatUsd(spend.knownUsd);
  if (spend.state === "partial") return `${amount}+ (partial)`;
  if (spend.state === "estimated") return `${amount} (includes estimates)`;
  return amount;
}

function CohortSpend({ spend }: { spend: Cohort["spend"] }) {
  return (
    <>
      <p>{spend.knownUsd === null ? spendLabels[spend.state] : formatUsd(spend.knownUsd)}</p>
      {spend.knownUsd !== null ? (
        <p className="type-annotation mt-1 text-muted">{spendLabels[spend.state]}</p>
      ) : null}
      {spend.state !== "no_attempts" ? (
        <ul className="type-annotation mt-1 text-muted" aria-label="Spend coverage">
          <li>{formatCount(spend.measuredAttempts)} measured</li>
          <li>{formatCount(spend.estimatedAttempts)} estimated</li>
          <li>{formatCount(spend.unavailableAttempts)} unavailable</li>
          <li>{formatCount(spend.pendingAttempts)} pending</li>
        </ul>
      ) : null}
    </>
  );
}

const metrics: Metric[] = [
  { label: "Admitted sessions", value: (cohort) => formatCount(cohort.admittedSessions) },
  { label: "Started sessions", value: (cohort) => formatCount(cohort.startedSessions) },
  { label: "Approved", value: (cohort) => formatCount(cohort.approvedSessions) },
  { label: "Execution exhausted", value: (cohort) => formatCount(cohort.exhaustedSessions) },
  { label: "Unresolved", value: (cohort) => formatCount(cohort.unresolvedSessions) },
  { label: "Sessions with verified merge", value: (cohort) => formatCount(cohort.verifiedMerges) },
  {
    label: "Approval rate",
    value: (cohort) =>
      cohort.approvalRateBps === null ? "Unavailable" : percent(cohort.approvalRateBps),
  },
  {
    label: "Range it can still take",
    value: ({ approvalLimitsBps }) =>
      approvalLimitsBps
        ? `${percent(approvalLimitsBps.lower)}–${percent(approvalLimitsBps.upper)}`
        : "Unavailable",
  },
  { label: "Known run spend", value: ({ spend }) => <CohortSpend spend={spend} /> },
];

function sessionsEnded(cohort: Cohort) {
  return [
    { label: "approved", value: cohort.approvedSessions, color: "good" as const },
    { label: "execution exhausted", value: cohort.exhaustedSessions, color: "bad" as const },
    { label: "unresolved", value: cohort.unresolvedSessions, color: "muted" as const },
  ];
}

export function ImprovementOutcomes({
  adoption,
  factoryActive,
  factoryId,
  outcomes,
  workspaceOperator,
  workspaceSlug,
}: {
  adoption: FactoryImprovementAdoption | null | undefined;
  factoryActive: boolean;
  factoryId: string;
  outcomes: FactoryImprovementOutcomes | null | undefined;
  workspaceOperator: boolean;
  workspaceSlug: string;
}) {
  if (!adoption) {
    return (
      <ContentSection
        description="Whether production sessions did better after adoption."
        headingId="outcomes-title"
        id="outcomes"
        number={5}
        title="Outcome"
      >
        <div className="ui-sheet space-y-1 px-4 py-6 text-center sm:px-5">
          <h3 className="type-label">Not measured yet</h3>
          <p className="type-secondary mx-auto max-w-[60ch] text-muted">
            After adoption, Wallie compares sessions admitted under the release it replaced with
            sessions admitted under the adopted release: approval rate, how sessions ended and run
            spend.
          </p>
        </div>
      </ContentSection>
    );
  }
  if (!outcomes) {
    return (
      <ContentSection headingId="outcomes-title" id="outcomes" number={5} title="Outcome">
        <p className="ui-sheet type-secondary p-4 text-muted sm:p-5">
          Production observations are unavailable. Reload to retry.
        </p>
      </ContentSection>
    );
  }

  const { baseline, candidate, restore } = outcomes;
  const state = outcomeState(outcomes);
  const before = `release #${baseline.activationNumber}`;
  const after = `release #${candidate.activationNumber}`;
  // compareMeasures(current, previous): current is the adopted release.
  const approvalDelta = compareMeasures(
    ratio(candidate.approvalRateBps),
    ratio(baseline.approvalRateBps),
    { better: "higher", mode: "points" },
  );
  const completed = completedSessions(candidate);
  const rollbackPath = workspaceFactoryDefinitionPath(workspaceSlug, {
    factory: factoryId,
    revision: baseline.revisionId,
    activation: baseline.activationNumber,
    restoreFrom: candidate.activationNumber,
  });
  const limits = [baseline, candidate].flatMap((cohort) =>
    cohort.approvalLimitsBps ? [cohort.approvalLimitsBps] : [],
  );
  const ranges = [
    { label: `Release #${baseline.activationNumber}, baseline`, cohort: baseline },
    { label: `Release #${candidate.activationNumber}, adopted`, cohort: candidate },
  ];

  return (
    <ContentSection
      actions={
        workspaceOperator ? (
          <Link
            className={`type-secondary ${link}`}
            href={workspaceFactoryDefinitionPath(workspaceSlug, {
              factory: factoryId,
              revision: candidate.revisionId,
            })}
            prefetch={false}
          >
            Open release #{candidate.activationNumber}
          </Link>
        ) : undefined
      }
      description={`Sessions admitted under baseline ${before} against sessions admitted under adopted ${after}. Observed through ${formatUtcDateTime(outcomes.observedAt)}.`}
      headingId="outcomes-title"
      id="outcomes"
      number={5}
      title="Outcome"
    >
      <div className="ui-sheet min-w-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3 sm:px-5">
          <Status compact {...outcomeStates[state]} />
          <span className="type-secondary text-muted">
            The two groups ran in different periods, so a difference does not prove the change
            caused it.
          </span>
        </div>
        <StatTiles label="Outcome, adopted release against baseline">
          <StatTile
            delta={
              approvalDelta
                ? {
                    ...approvalDelta,
                    versus: `vs ${before} (${formatPercentFromBps(baseline.approvalRateBps)})`,
                  }
                : undefined
            }
            label="Approval rate"
            note={approvalDelta ? undefined : "Needs completed sessions under both releases."}
            value={
              candidate.approvalRateBps === null
                ? null
                : formatPercentFromBps(candidate.approvalRateBps)
            }
          />
          <StatTile
            label="Completed sessions"
            meter={
              state === "measuring"
                ? {
                    label: "Completed sessions against the minimum",
                    max: outcomes.minimumCompleted,
                    value: completed,
                  }
                : undefined
            }
            note={`${formatCount(completedSessions(baseline))} under ${before} · ${formatCount(outcomes.minimumCompleted)} needed on each side`}
            value={formatCount(completed)}
          />
          <StatTile
            label="Known run spend"
            note={`${spendLabels[candidate.spend.state]} · ${before}: ${spendSummary(baseline.spend)}`}
            value={candidate.spend.knownUsd === null ? null : formatUsd(candidate.spend.knownUsd)}
          />
        </StatTiles>
        <div className="grid border-t border-border md:grid-cols-2 md:divide-x md:divide-border">
          <div className="min-w-0 space-y-3 px-4 py-4 sm:px-5">
            <h3 className="type-label">Approval rate and the range it can still take</h3>
            <ul className="space-y-2.5">
              {ranges.map(({ label, cohort }) => (
                <li
                  className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_3rem] items-center gap-3 text-[13px]"
                  key={label}
                >
                  <span className="truncate">{label}</span>
                  <RangeMark
                    high={ratio(cohort.approvalLimitsBps?.upper ?? null)}
                    label={`${label} approval rate`}
                    low={ratio(cohort.approvalLimitsBps?.lower ?? null)}
                    tone={cohort === baseline ? "muted" : "accent"}
                    value={ratio(cohort.approvalRateBps)}
                  />
                  <span className="text-right tabular-nums">
                    {formatPercentFromBps(cohort.approvalRateBps)}
                  </span>
                </li>
              ))}
              <li
                aria-hidden="true"
                className="type-annotation grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_3rem] gap-3 text-muted"
              >
                <span />
                <span className="flex justify-between tabular-nums">
                  <span>0%</span>
                  <span>50%</span>
                  <span>100%</span>
                </span>
                <span />
              </li>
            </ul>
            <p className="type-annotation text-muted">
              The band is the range the approval rate can still take once unresolved sessions
              finish.{" "}
              {limits.length === 2
                ? "Wallie reports degradation only when the adopted range sits entirely below the baseline range."
                : null}
            </p>
          </div>
          <div className="min-w-0 space-y-3 border-t border-border px-4 py-4 sm:px-5 md:border-t-0">
            <h3 className="type-label">How admitted sessions ended</h3>
            {ranges.map(({ label, cohort }) => (
              <div className="space-y-1" key={label}>
                <p className="type-secondary">
                  {label} · {formatCount(cohort.admittedSessions)} sessions
                </p>
                {cohort.admittedSessions ? (
                  <SegmentBar
                    label={`How sessions admitted under ${label.toLowerCase()} ended`}
                    segments={sessionsEnded(cohort)}
                    size="tall"
                  />
                ) : (
                  <p className="type-annotation text-muted">No sessions admitted yet.</p>
                )}
              </div>
            ))}
            <Legend
              items={[
                { color: "good", label: "Approved", shape: "dot" },
                { color: "bad", label: "Execution exhausted", shape: "dot" },
                { color: "muted", label: "Unresolved", shape: "dot" },
              ]}
            />
            <p className="type-annotation text-muted">
              Verified merges: {formatCount(baseline.verifiedMerges)} under {before},{" "}
              {formatCount(candidate.verifiedMerges)} under {after}.
            </p>
          </div>
        </div>
        <div className="overflow-x-auto border-t border-border">
          <table className="w-full min-w-[420px] table-fixed text-left">
            <caption className="type-label px-4 pt-4 pb-2 text-left sm:px-5">
              Outcome numbers by release
            </caption>
            <thead>
              <tr className="border-y border-border bg-canvas/50">
                <th className="type-annotation w-[38%] px-3 py-2 text-muted sm:px-5" scope="col">
                  Outcomes
                </th>
                <th className="type-label px-2 py-2 align-top sm:px-5" scope="col">
                  Baseline
                  <span className="type-annotation block font-normal text-muted">
                    Release #{baseline.activationNumber}
                  </span>
                </th>
                <th className="type-label px-2 py-2 align-top sm:px-5" scope="col">
                  Adopted
                  <span className="type-annotation block font-normal text-muted">
                    Release #{candidate.activationNumber}
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {metrics.map(({ label, value }) => (
                <tr key={label}>
                  <th
                    className="type-secondary px-3 py-2 align-top font-medium sm:px-5"
                    scope="row"
                  >
                    {label}
                  </th>
                  <td className="type-secondary px-2 py-2 align-top tabular-nums [overflow-wrap:anywhere] sm:px-5">
                    {value(baseline)}
                  </td>
                  <td className="type-secondary px-2 py-2 align-top tabular-nums [overflow-wrap:anywhere] sm:px-5">
                    {value(candidate)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="type-secondary flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-muted sm:px-5">
          {restore.receipt ? (
            <span className="text-foreground">
              Release #{restore.receipt.activationNumber} restored baseline release #
              {restore.receipt.targetActivationNumber} for new sessions on{" "}
              {formatUtcDateTime(restore.receipt.createdAt)}.
            </span>
          ) : restore.eligible && workspaceOperator ? (
            <>
              <span>
                Rolling back restores release #{baseline.activationNumber} for new sessions.
              </span>
              <ButtonLink
                className="ui-button"
                href={`${rollbackPath}#candidate-tests`}
                prefetch={false}
              >
                Review rollback
              </ButtonLink>
            </>
          ) : (
            <span>
              {!factoryActive
                ? "Rollback is unavailable for an archived factory."
                : !workspaceOperator
                  ? "A workspace owner or admin can review rollback."
                  : `Rollback is not offered because release #${candidate.activationNumber} is no longer current. Review the current release before restoring a baseline.`}
            </span>
          )}
        </div>
      </div>
    </ContentSection>
  );
}

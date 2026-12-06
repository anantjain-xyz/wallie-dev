import Link from "next/link";

import {
  formatCount,
  formatDurationMs,
  formatPercentFromBps,
  formatUsd,
  formatUtcDateTime,
} from "@/components/insights/format";
import { Dumbbell, Meter } from "@/components/insights/marks";
import { compareMeasures, Delta } from "@/components/insights/stat-tiles";
import { ContentSection } from "@/components/ui/page-sections";
import { Status } from "@/components/ui/status";
import type { FactoryImprovementValidationReceipt } from "@/lib/factory-proposals/validation-contracts";
import { workspaceBenchmarkComparisonPath } from "@/lib/routes";

import {
  qualificationReason,
  qualificationState,
  qualificationStates,
} from "./improvement-lifecycle";
import type { SuiteLabel } from "./improvement-receipts";

type Comparison = FactoryImprovementValidationReceipt["targeted"];

const comparisonResults = {
  qualified: { label: "Qualified", value: "complete" },
  failed: { label: "Failed", value: "failed" },
  inconclusive: { label: "Inconclusive", value: "needs_attention" },
} as const;

// Thresholds are stored in basis points: show both decimals they can hold.
const precise = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
const precisePercent = (ratio: number) => precise.format(ratio);
const bpsPercent = (bps: number) => precise.format(bps / 10_000);
const bpsPoints = (bps: number) =>
  `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(bps / 100)} ${bps === 100 ? "pt" : "pts"}`;

function increase(before: number | null, after: number | null) {
  return before === null || after === null || before === 0 ? null : (after - before) / before;
}

/** "+7% of +20% allowed" with a meter of the allowance used. */
function Allowance({
  allowedBps,
  before,
  after,
  format,
  label,
}: {
  allowedBps: number;
  before: number | null;
  after: number | null;
  format: (value: number | null) => string;
  label: string;
}) {
  const change = increase(before, after);
  const allowed = allowedBps / 10_000;
  const sign = change === null ? "" : change > 0 ? "+" : change < 0 ? "−" : "";
  // Rounded values can read as equal to the allowance; say "over" when they are not.
  const over = change !== null && change > allowed;
  const text =
    change === null
      ? "Change unavailable"
      : `${sign}${precisePercent(Math.abs(change))} of +${precisePercent(allowed)} allowed${over ? ", over the limit" : ""}`;
  return (
    <div className="min-w-[120px] space-y-1">
      <span className="block tabular-nums whitespace-nowrap">
        {format(before)} → {format(after)}
      </span>
      <span className="type-annotation block text-muted">{text}</span>
      {change !== null && allowed > 0 ? (
        <Meter
          label={label}
          max={allowed}
          size="thin"
          tone={over ? "bad" : "accent"}
          value={Math.max(0, change)}
          valueText={text}
        />
      ) : null}
    </div>
  );
}

function ComparisonRow({
  comparison,
  label,
  receipt,
  suite,
  href,
}: {
  comparison: Comparison;
  label: string;
  receipt: FactoryImprovementValidationReceipt;
  suite?: SuiteLabel;
  href?: string;
}) {
  const before = comparison.baseline.passRateBps;
  const after = comparison.candidate.passRateBps;
  // compareMeasures(current, previous): the candidate is current.
  const change = compareMeasures(
    after === null ? null : after / 10_000,
    before === null ? null : before / 10_000,
    { better: "higher", mode: "points" },
  );
  return (
    <tr className="align-top">
      <th className="px-4 py-3 text-left font-normal sm:pl-5" scope="row">
        {href ? (
          <Link
            className="type-label underline decoration-border-strong underline-offset-4 hover:text-accent"
            href={href}
            prefetch={false}
          >
            {label}
          </Link>
        ) : (
          <span className="type-label">{label}</span>
        )}
        <span className="type-annotation block text-muted [overflow-wrap:anywhere]">
          {[
            suite ? suite.name : "Suite name unavailable",
            `${formatCount(comparison.independentTasks)} independent tasks`,
            `${formatCount(comparison.regressions)} ${comparison.regressions === 1 ? "regression" : "regressions"}`,
          ].join(" · ")}
        </span>
      </th>
      <td className="px-3 py-3">
        <div className="min-w-[140px] space-y-1">
          <Dumbbell
            after={after === null ? null : after / 10_000}
            before={before === null ? null : before / 10_000}
            better="higher"
            label={`${label} pass rate, release to candidate`}
          />
          <span className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
            <span className="whitespace-nowrap">
              {formatPercentFromBps(before)} → {formatPercentFromBps(after)}
            </span>
            {change ? <Delta {...change} /> : null}
          </span>
        </div>
      </td>
      <td className="px-3 py-3">
        <Allowance
          after={comparison.candidate.meanCostUsd}
          allowedBps={receipt.thresholds.maxMeanCostIncreaseBps}
          before={comparison.baseline.meanCostUsd}
          format={(value) => formatUsd(value)}
          label={`${label} mean cost increase against the allowance`}
        />
      </td>
      <td className="px-3 py-3">
        <Allowance
          after={comparison.candidate.p95LatencyMs}
          allowedBps={receipt.thresholds.maxP95LatencyIncreaseBps}
          before={comparison.baseline.p95LatencyMs}
          format={(value) => formatDurationMs(value, { style: "precise" })}
          label={`${label} p95 latency increase against the allowance`}
        />
      </td>
      <td className="px-3 py-3 text-right tabular-nums whitespace-nowrap">
        {formatCount(comparison.resolvedPairs)} of {formatCount(comparison.plannedPairs)}
      </td>
      <td className="px-3 py-3 sm:pr-5">
        <Status compact {...comparisonResults[comparison.status]} />
      </td>
    </tr>
  );
}

export function ImprovementQualification({
  baseActivationNumber,
  canManage,
  factoryId,
  receipt,
  suites,
  workspaceSlug,
}: {
  baseActivationNumber: number;
  canManage: boolean;
  factoryId: string;
  receipt: FactoryImprovementValidationReceipt | null | undefined;
  suites: ReadonlyMap<string, SuiteLabel>;
  workspaceSlug: string;
}) {
  const description = `Release #${baseActivationNumber} against the candidate, on the tasks that failed and on a held-out suite that guards against regressions.`;
  if (!canManage) {
    return (
      <ContentSection
        description={description}
        headingId="benchmark-qualification-title"
        id="benchmark-qualification"
        number={3}
        title="Qualification"
      >
        <p className="ui-sheet type-secondary p-4 text-muted sm:p-5">
          Factory managers can see qualification results and start a qualification run.
        </p>
      </ContentSection>
    );
  }
  const state = qualificationState(receipt);
  const reason = receipt ? qualificationReason(receipt) : null;
  const rows = receipt
    ? [
        { label: "Targeted comparison", comparison: receipt.targeted },
        { label: "Held-out comparison", comparison: receipt.holdout },
      ]
    : [];
  const thresholds = receipt?.thresholds;

  return (
    <ContentSection
      actions={<Status compact {...qualificationStates[state]} />}
      description={description}
      headingId="benchmark-qualification-title"
      id="benchmark-qualification"
      number={3}
      title="Qualification"
    >
      {!receipt ? (
        <p className="ui-sheet type-secondary p-4 text-muted sm:p-5">
          {receipt === null
            ? `Not run yet. Qualification compares this candidate with release #${baseActivationNumber} on a targeted and a held-out benchmark suite.`
            : "Could not load qualification. Reload to retry."}
        </p>
      ) : (
        <div className="ui-sheet min-w-0">
          {reason && state !== "qualified" && state !== "active" ? (
            <p className="type-secondary border-b border-border px-4 py-3 sm:px-5">
              {reason.charAt(0).toUpperCase()}
              {reason.slice(1)}.
            </p>
          ) : null}
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-[13px] leading-5">
              <caption className="sr-only">Qualification comparisons</caption>
              <thead>
                <tr className="type-annotation border-b border-border text-muted">
                  <th className="px-4 py-2 font-medium sm:pl-5" scope="col">
                    Comparison
                  </th>
                  <th className="px-3 py-2 font-medium" scope="col">
                    Pass rate, release → candidate
                  </th>
                  <th className="px-3 py-2 font-medium" scope="col">
                    Mean cost per trial
                  </th>
                  <th className="px-3 py-2 font-medium" scope="col">
                    p95 latency
                  </th>
                  <th className="px-3 py-2 text-right font-medium" scope="col">
                    Pairs resolved
                  </th>
                  <th className="px-3 py-2 font-medium sm:pr-5" scope="col">
                    Result
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map(({ label, comparison }) => {
                  const suite = suites.get(comparison.suiteRevisionId);
                  return (
                    <ComparisonRow
                      comparison={comparison}
                      href={
                        suite
                          ? workspaceBenchmarkComparisonPath(
                              workspaceSlug,
                              suite.suiteId,
                              comparison.experimentId,
                              { factory: factoryId },
                            )
                          : undefined
                      }
                      key={label}
                      label={label}
                      receipt={receipt}
                      suite={suite}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
          {thresholds ? (
            <div className="type-annotation flex flex-wrap justify-between gap-x-6 gap-y-1 border-t border-border px-4 py-3 text-muted sm:px-5">
              <span>
                Thresholds: candidate pass rate at least{" "}
                {bpsPercent(thresholds.minimumCandidatePassRateBps)}, pass rate may drop at most{" "}
                {bpsPoints(thresholds.maxPassRateDropBps)}, at least{" "}
                {formatCount(thresholds.minimumIndependentTasks)} independent tasks, coverage at
                least {bpsPercent(thresholds.minimumCoverageBps)}.
              </span>
              <span>As of {formatUtcDateTime(receipt.asOf)}</span>
            </div>
          ) : null}
        </div>
      )}
    </ContentSection>
  );
}

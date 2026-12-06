import { formatCount, formatUsd } from "@/components/insights/format";
import { Legend } from "@/components/insights/legend";
import { SegmentBar } from "@/components/insights/marks";
import { compareMeasures, Delta } from "@/components/insights/stat-tiles";
import { ContentSection } from "@/components/ui/page-sections";

import {
  attemptsWithoutCost,
  capitalize,
  compareCost,
  costAttempts,
  costOf,
  costTile,
  formatCostRatio,
  partialCostCoverage,
  plural,
  previousLabel,
  type CostSummary,
} from "./analytics-model";
import {
  MeasureDetails,
  SectionDisclosure,
  SheetFoot,
  SheetNote,
  summaryNote,
  TextLink,
  type AnalyticsSectionProps,
} from "./analytics-ui";

type Basis = "delivery" | "operating";
type CostMeasure = CostSummary["costs"]["delivery"];

const basisText = {
  delivery: {
    title: "Delivery cost per merged PR",
    scope: (attempts: number) =>
      `across the ${plural(attempts, "attempt")} that led to these merges, including earlier failed tries`,
  },
  operating: {
    title: "Operating cost per merged PR",
    scope: (attempts: number) =>
      `across all ${plural(attempts, "attempt")} started in this period, merged or not`,
  },
} as const;

const money = (value: number) => formatUsd(value, { precision: "cents" });

function unavailableReason(measure: CostMeasure) {
  switch (measure.ratioState) {
    case "no_observed_merges":
      return measure.knownCostUsd
        ? `No PRs merged yet. ${money(measure.knownCostUsd)} of agent spend so far.`
        : "Appears after the first merged PR.";
    default:
      return costAttempts(measure) === 0
        ? "No agent attempts in this period."
        : "Cost isn’t recorded for these attempts yet.";
  }
}

/** The closed section's one line: the delivery cost per merged PR, or why it is missing. */
export function costSummary(
  periods: AnalyticsSectionProps["periods"],
  query: AnalyticsSectionProps["query"],
) {
  const tile = costTile(periods, query);
  if (tile.value === null) return summaryNote(tile.note, "Cost unavailable");
  const cost = `${tile.value} per merged PR`;
  return tile.badge ? `${cost} · ${tile.badge.toLowerCase()}` : cost;
}

/** "What it costs": known agent spend per merged PR, counted two ways. */
export function AnalyticsCost({ periods, query, href, fieldsHref }: AnalyticsSectionProps) {
  const current = costOf(periods.primary);
  const merged = current?.mergeCohort.observedMergeCount ?? 0;
  const unrecorded = current?.unavailableCostCategories.map(({ category }) =>
    category.replaceAll("_", " "),
  );
  return (
    <SectionDisclosure summary={costSummary(periods, query)} title="What it costs">
      <ContentSection
        actions={
          current ? (
            <TextLink href={href({ metric: "delivery-cost", period: "primary" })}>
              View attempts and their cost
            </TextLink>
          ) : undefined
        }
        description={
          merged > 0
            ? `Known agent spend divided by the ${plural(merged, "merged PR")}, counted two ways.`
            : "Known agent spend divided by merged PRs, counted two ways."
        }
        headingId="cost-heading"
        id="cost"
        title="What it costs"
      >
        <div className="ui-sheet min-w-0 scroll-mt-4" id="cost-per-merge">
          {!current ? (
            <SheetNote action={<TextLink href={fieldsHref({})}>Try again</TextLink>}>
              Cost couldn’t load. Session work and recording continue.
            </SheetNote>
          ) : (
            <>
              <div className="grid min-w-0 divide-y divide-border md:grid-cols-2 md:divide-x md:divide-y-0">
                {(["delivery", "operating"] as const).map((basis) => (
                  <CostPanel
                    basis={basis}
                    current={current}
                    href={href}
                    key={basis}
                    periods={periods}
                    query={query}
                  />
                ))}
              </div>
              <SheetFoot>
                <p>
                  {`Covers agent attempts only.${
                    unrecorded?.length
                      ? ` ${capitalize(listWords(unrecorded))} ${unrecorded.length === 1 ? "cost is" : "costs are"} not recorded yet.`
                      : ""
                  }`}
                  {partialCostCoverage(periods.primary, current)
                    ? " Cost recording doesn’t cover the whole period, so some merges have no cost yet."
                    : null}
                </p>
                <MeasureDetails>
                  <p>
                    Delivery cost adds every attempt in the sessions behind the merged PRs,
                    including failed tries before the one that merged. Operating cost adds every
                    attempt started in the period, whether or not it merged. Both divide by the PRs
                    merged in the period.
                  </p>
                  <p>
                    Measured costs come from the provider; estimated costs come from token counts
                    and list prices. Attempts with no cost yet are left out of the total, never
                    counted as zero, so the figure is marked partial.
                  </p>
                </MeasureDetails>
              </SheetFoot>
            </>
          )}
        </div>
      </ContentSection>
    </SectionDisclosure>
  );
}

function CostPanel({
  basis,
  current,
  periods,
  query,
  href,
}: {
  basis: Basis;
  current: CostSummary;
  periods: AnalyticsSectionProps["periods"];
  query: AnalyticsSectionProps["query"];
  href: AnalyticsSectionProps["href"];
}) {
  const measure = current.costs[basis];
  const value = measure.knownCostPerObservedMergeUsd;
  const attempts = costAttempts(measure);
  const missing = attemptsWithoutCost(measure);
  const comparison = compareCost(periods, basis);
  const previous = periods.comparison ? costOf(periods.comparison) : null;
  const previousMeasure = previous?.costs[basis] ?? null;
  const before = previousMeasure?.knownCostPerObservedMergeUsd ?? null;
  const change =
    comparison?.comparable && value !== null && before !== null
      ? compareMeasures(value, before, { better: "lower", format: "usd" })
      : null;
  const badge =
    measure.ratioState === "partial"
      ? "Partial"
      : measure.ratioState === "estimated"
        ? "Estimated"
        : null;
  const metric = basis === "delivery" ? "delivery-cost" : "operating-cost";
  const previousText = capitalize(previousLabel(query));
  return (
    <section aria-label={basisText[basis].title} className="min-w-0 space-y-3 p-4 sm:p-5">
      <h3 className="type-label flex items-center gap-1.5 text-muted">
        {basisText[basis].title}
        {badge ? (
          <span className="type-annotation rounded-full bg-control-muted px-1.5 font-medium">
            {badge}
          </span>
        ) : null}
      </h3>
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {value === null ? (
          <span className="text-[26px] leading-8 font-semibold tracking-[-0.02em] text-muted">
            Unavailable
          </span>
        ) : (
          <span className="text-[26px] leading-8 font-semibold tracking-[-0.02em] tabular-nums">
            {formatCostRatio(value, measure.ratioState)}
          </span>
        )}
        {change ? <Delta {...change} versus={`vs ${previousLabel(query)}`} /> : null}
      </p>
      <p className="text-[13px] text-muted">
        {value === null
          ? unavailableReason(measure)
          : `${measure.knownCostUsd !== null ? money(measure.knownCostUsd) : "Known spend"} ${basisText[basis].scope(attempts)}.`}
      </p>
      {attempts > 0 ? (
        <>
          <SegmentBar
            label={`${basisText[basis].title}: attempts by cost record`}
            segments={[
              { label: "Measured", value: measure.measuredAttempts, color: 1 },
              { label: "Estimated", value: measure.estimatedAttempts, color: 2 },
              { label: "No cost yet", value: missing, color: "muted" },
            ]}
          />
          <Legend
            items={[
              { label: "Measured", value: formatCount(measure.measuredAttempts), color: 1 },
              { label: "Estimated", value: formatCount(measure.estimatedAttempts), color: 2 },
              { label: "No cost yet", value: formatCount(missing), color: "muted" },
            ]}
            label="Attempts by cost record"
          />
        </>
      ) : null}
      <p className="text-xs leading-5 text-muted">
        {periods.comparison
          ? `${previousText}: ${before !== null && previousMeasure ? `${formatCostRatio(before, previousMeasure.ratioState)}${previousMeasure.ratioState === "partial" ? " (partial)" : previousMeasure.ratioState === "estimated" ? " (estimated)" : ""}` : "unavailable"}.${
              comparison && !comparison.comparable ? ` Not compared: ${comparison.reason}.` : ""
            }`
          : null}
        {basis === "operating" && measure.unlinkedAttempts > 0 ? (
          <>
            {periods.comparison ? " " : null}
            <TextLink href={href({ metric, period: "primary", facet: "unlinked" })}>
              {`${plural(measure.unlinkedAttempts, "attempt")} ${measure.unlinkedAttempts === 1 ? "is" : "are"} not tied to any merged PR`}
            </TextLink>
            .
          </>
        ) : null}
      </p>
    </section>
  );
}

function listWords(words: readonly string[]) {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

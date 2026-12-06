import { SegmentedControl } from "@/components/insights/filter-bar";
import { formatCount, formatNumber } from "@/components/insights/format";
import { Legend } from "@/components/insights/legend";
import { RankedBars } from "@/components/insights/marks";
import { compareMeasures, Delta } from "@/components/insights/stat-tiles";
import { ContentSection } from "@/components/ui/page-sections";

import { throughputLabel } from "./analytics-labels";
import {
  attributionLabel,
  capitalize,
  compareThroughput,
  dimensionNouns,
  dimensionOptions,
  isAttributionBucket,
  mergedTile,
  partialThroughputCoverage,
  plural,
  previousLabel,
  throughputOf,
  throughputRows,
} from "./analytics-model";
import { analyticsDimensionSchema } from "./analytics-query";
import {
  Panel,
  SectionDisclosure,
  SheetFoot,
  SheetNote,
  summaryNote,
  TextLink,
  type AnalyticsSectionProps,
} from "./analytics-ui";

/** The closed section's one line: how many merged and what they are split by. */
export function throughputSummary(
  periods: AnalyticsSectionProps["periods"],
  query: AnalyticsSectionProps["query"],
) {
  const tile = mergedTile(periods, query);
  const current = throughputOf(periods.primary);
  if (tile.value === null || !current) return summaryNote(tile.note, "Merged PRs unavailable");
  if (current.observedMergeCount === 0) return "No PRs merged in this period";
  const split = `${plural(current.observedMergeCount, "merged PR")}, split by ${dimensionNouns[query.dimension]}`;
  return tile.badge ? `${split} · ${tile.badge.toLowerCase()}` : split;
}

/** "What produced the merges": merged PRs split by one attribute of the runs behind them. */
export function AnalyticsThroughput({
  periods,
  query,
  href,
  fieldsHref,
  labels,
}: AnalyticsSectionProps) {
  const noun = dimensionNouns[query.dimension];
  const current = throughputOf(periods.primary);
  const comparison = compareThroughput(periods);
  const previous =
    comparison?.comparable && periods.comparison ? throughputOf(periods.comparison) : null;
  const previousText = previousLabel(query);
  const rows = throughputRows(periods, (key, recorded) =>
    !isAttributionBucket(key)
      ? throughputLabel(labels.buckets, query.dimension, key, recorded)
      : (attributionLabel(query.dimension, key) ?? recorded),
  );
  const evidence = (bucket?: string) =>
    href({ metric: "throughput", period: "primary", ...(bucket ? { bucket } : {}) });

  return (
    <SectionDisclosure summary={throughputSummary(periods, query)} title="What produced the merges">
      <ContentSection
        actions={
          <div className="min-w-0 max-w-[calc(100vw-2.5rem)]">
            <SegmentedControl
              items={analyticsDimensionSchema.options.map((value) => ({
                value,
                label: dimensionOptions[value],
                href: `${fieldsHref({ dimension: value })}#throughput`,
              }))}
              label="Break down merged PRs by"
              value={query.dimension}
            />
          </div>
        }
        description="Merged PRs split by one attribute of the runs behind them. Switch the attribute to see what a release, model or harness change did."
        headingId="throughput-heading"
        id="throughput"
        title="What produced the merges"
      >
        <div className="ui-sheet min-w-0 scroll-mt-4" id="throughput-breakdown">
          {!current ? (
            <SheetNote action={<TextLink href={fieldsHref({})}>Try again</TextLink>}>
              Merged PRs couldn’t load. Session work and recording continue.
            </SheetNote>
          ) : current.observedMergeCount === 0 ? (
            <SheetNote action={<TextLink href={evidence()}>Open the PR evidence</TextLink>}>
              {partialThroughputCoverage(periods.primary, current)
                ? "PR recording doesn’t cover these dates, so no merges are counted yet. Choose a later period, or check Data health below."
                : `No PRs merged in this period, so there is nothing to split by ${noun}. Choose a longer period to see earlier merges.`}
            </SheetNote>
          ) : (
            <>
              <Panel
                aside={
                  previous ? (
                    <Legend
                      items={[
                        { label: "This period", color: 1, shape: "square" },
                        { label: capitalize(previousText), shape: "tick" },
                      ]}
                      label="Series"
                    />
                  ) : undefined
                }
                caption={
                  current.bucketsTruncated
                    ? `The ${formatCount(current.buckets.length)} largest of ${formatCount(current.bucketCount)} groups.`
                    : undefined
                }
                title={`Merged PRs by ${noun}`}
              >
                <div className="relative overflow-x-auto">
                  <RankedBars
                    barHeader="Merged PRs"
                    columns={[
                      { label: `Vs ${previousText}` },
                      { label: "Runs per merged PR", numeric: true },
                    ]}
                    label={`Merged PRs by ${noun}, this period${previous ? ` with the ${previousText}` : ""}`}
                    nameHeader={dimensionOptions[query.dimension]}
                    rows={rows.map((row) => {
                      const change =
                        row.previous === null
                          ? null
                          : compareMeasures(row.merged, row.previous, { better: "neither" });
                      return {
                        key: row.key,
                        label: row.label,
                        href: evidence(row.key),
                        value: row.merged,
                        previous: row.previous ?? undefined,
                        tone: row.attribution ? "muted" : "accent",
                        cells: [
                          change ? (
                            <Delta key="change" {...change} />
                          ) : (
                            <span className="text-xs text-muted" key="change">
                              {previous ? "Not listed" : "—"}
                            </span>
                          ),
                          row.runsPerMerge === null ? (
                            <span className="text-xs text-muted" key="runs">
                              unavailable
                            </span>
                          ) : (
                            formatNumber(row.runsPerMerge)
                          ),
                        ],
                      };
                    })}
                    showHeader
                    valueHeader="Now"
                  />
                </div>
              </Panel>
              <SheetFoot
                links={
                  <TextLink
                    href={evidence()}
                  >{`View the ${plural(current.observedMergeCount, "merged PR")}`}</TextLink>
                }
              >
                {[
                  `Each PR is counted once. ${formatCount(current.observedMergeCount)} merged in total`,
                  previous
                    ? `, ${formatCount(previous.observedMergeCount)} in the ${previousText}.`
                    : ".",
                  comparison && !comparison.comparable
                    ? ` Not compared: ${comparison.reason}.`
                    : "",
                  partialThroughputCoverage(periods.primary, current)
                    ? " This count is partial: PR recording doesn’t cover the full period."
                    : "",
                  current.omittedBucketMembershipCount > 0
                    ? ` ${plural(current.omittedBucketMembershipCount, "merged PR")} ${current.omittedBucketMembershipCount === 1 ? "is" : "are"} in groups not listed.`
                    : "",
                ].join("")}
              </SheetFoot>
            </>
          )}
        </div>
      </ContentSection>
    </SectionDisclosure>
  );
}

import { ColumnChart, LineChart, ScatterChart } from "@/components/insights/charts";
import {
  FilterBar,
  FilterButton,
  FilterChip,
  Freshness,
  SegmentedControl,
} from "@/components/insights/filter-bar";
import { FilterSelect } from "@/components/insights/filter-select";
import { formatDuration, formatUsd, formatUtcDateTime } from "@/components/insights/format";
import { Legend } from "@/components/insights/legend";
import { FactList, NextSteps, Stepper } from "@/components/insights/lists";
import {
  Dumbbell,
  HeatStrip,
  Meter,
  RangeMark,
  RankedBars,
  SegmentBar,
  StepTrack,
} from "@/components/insights/marks";
import { compareMeasures, StatTile, StatTiles } from "@/components/insights/stat-tiles";
import { timeAxisTicks, Timeline } from "@/components/insights/timeline";
import { Verdict } from "@/components/insights/verdict";
import { Button, ButtonAnchor } from "@/components/ui/button";
import { FilterSearch } from "@/components/ui/filter-controls";
import { ContentSection } from "@/components/ui/page-sections";
import { PageContainer, PageHeader } from "@/components/ui/page-shell";
import { Status } from "@/components/ui/status";

/*
 * Every Insights kit component with fixture data, for review at /dev/insights-kit.
 * The numbers are arbitrary fixtures.
 */

const days = Array.from({ length: 21 }, (_, index) => {
  const date = new Date(Date.UTC(2026, 9, 5 + index));
  return `${date.getUTCDate()} ${["Oct", "Nov"][date.getUTCMonth() - 9]}`;
});
const passed = [5, 6, 4, 7, 6, 1, 0, 6, 5, 7, 6, 4, 2, 1, 5, 4, 3, 5, 6, 2, 1];
const failed = [1, 0, 2, 1, 0, 0, 0, 1, 2, 3, 2, 1, 0, 0, 2, 3, 2, 1, 1, 0, null];
const weeks = ["5 Oct", "12 Oct", "19 Oct", "26 Oct (3 days)"];
const t0 = Date.UTC(2026, 9, 21, 9, 40);
const minute = 60_000;
const inFlightNow = Date.UTC(2026, 9, 21, 18, 36);
const inFlightStart = inFlightNow - 60 * minute;

export function InsightsKitShowcase() {
  const throughput = compareMeasures(64, 52, { better: "higher" });
  const leadTime = compareMeasures(93_600, 111_600, { better: "lower", format: "dur" });
  const rate = compareMeasures(0.79, 0.83, { better: "higher", mode: "points" });

  return (
    <PageContainer className="max-w-[1144px]">
      <PageHeader
        actions={
          <Button className="ui-button" type="button">
            Export
          </Button>
        }
        actionsRightOnDesktop
        description="Every shared Insights component, rendered with fixture data."
        title="Insights kit"
      />

      <FilterBar
        freshness={
          <Freshness
            action={
              <a className="text-foreground underline underline-offset-4" href="#top">
                Refresh
              </a>
            }
          >
            Data current as of {formatUtcDateTime(Date.UTC(2026, 9, 26, 8, 15))}
          </Freshness>
        }
        label="Kit filters"
      >
        <SegmentedControl
          items={[
            { href: "?range=7d", label: "7d", value: "7d" },
            { href: "?range=21d", label: "21d", value: "21d" },
            { href: "?range=90d", label: "90d", value: "90d" },
            { href: "?range=custom", label: "Custom", value: "custom" },
          ]}
          label="Period"
          value="21d"
        />
        <FilterSelect
          defaultValue="previous"
          label="Compare"
          options={[
            { label: "Previous 21 days", value: "previous" },
            { label: "No comparison", value: "none" },
          ]}
        />
        <FilterSelect
          defaultValue="staging"
          label="Environment"
          options={[
            { label: "staging", value: "staging" },
            { label: "production", value: "production" },
          ]}
        />
        <FilterChip count={9} href="?state=open" pressed>
          Open
        </FilterChip>
        <FilterChip count={4} href="?state=dismissed" pressed={false}>
          Dismissed
        </FilterChip>
        <FilterButton>Clear</FilterButton>
        <FilterSearch description="Searches labels" placeholder="Search…" />
      </FilterBar>

      <div className="space-y-7">
        <Verdict
          action={
            <ButtonAnchor className="ui-button-primary" href="#outcomes">
              Open 6 waiting reviews
            </ButtonAnchor>
          }
          detail="Most of the wait sits in the plan stage, where 6 artifacts wait on one approver."
          headline="Throughput is up 23%, and review wait fell to 4h 10m."
          tone="good"
        />
        <Verdict
          detail="Three of the five new failures share one validation check."
          headline="Failed runs rose to 19% of finished runs, from 12%."
          tone="warn"
        />
        <Verdict headline="The run stopped after 41m: no activity for 15 minutes." tone="bad" />
        <Verdict
          action={
            <ButtonAnchor className="ui-button-primary" href="#outcomes">
              Review and adopt
            </ButtonAnchor>
          }
          count={3}
          detail="One of them qualified on both suites."
          headline="3 proposals need your decision."
        />

        <ContentSection
          description="Tiles: plain, hero, delta, sparkline, meter, badge, status dot, link, unavailable."
          headingId="kit-outcomes-h"
          id="outcomes"
          number={1}
          title="Outcomes"
        >
          <div className="ui-sheet">
            <StatTiles comparison="vs previous 21 days" label="Outcomes">
              <StatTile
                delta={
                  throughput ? { ...throughput, versus: "vs previous 21 days (52)" } : undefined
                }
                hero
                href="#outcomes"
                label="Merged PRs"
                spark={{ values: [3, 4, 6, 5, 7, 6, 8, 9, 7, 10] }}
                value="64"
              />
              <StatTile
                delta={rate ? { ...rate, versus: "vs previous" } : undefined}
                label="Pass rate"
                meter={{
                  label: "Pass rate against the 80% floor",
                  max: 1,
                  target: 0.8,
                  tone: "good",
                  value: 0.79,
                  valueText: "79%",
                }}
                unit="%"
                value="79"
              />
              <StatTile
                delta={leadTime ? { ...leadTime, versus: "faster" } : undefined}
                label="Median time to merge"
                spark={{ tone: "bad", values: [40, 38, 36, 39, 33, 30, 31, 28] }}
                value={formatDuration(93_600)}
              />
              <StatTile
                badge="Partial"
                label="Cost per merged PR"
                note="4 attempts have no cost yet"
                value={formatUsd(6.2)}
              />
              <StatTile
                label="Cost"
                note="This harness does not report cost. This is not $0."
                value={null}
              />
              <StatTile
                label="No recent activity"
                note="Quiet for 17m, limit is 15m"
                status="warn"
                value="1"
              />
            </StatTiles>
            <div className="border-t border-border px-5 py-4">
              <ColumnChart
                categories={weeks}
                categoryTitle="Week starting"
                description="Count of merged PRs, by merge date"
                markers={[{ index: 1, label: "Release #9" }]}
                series={[
                  { name: "This period", values: [14, 19, 22, 9] },
                  { color: "muted", name: "Previous 21 days", values: [12, 15, 17, 8] },
                ]}
                title="Merged PRs per week"
              />
            </div>
            <div className="border-t border-border px-5 py-4">
              <LineChart
                categories={days.slice(0, 14)}
                categoryTitle="Day (UTC)"
                format="dur"
                height={220}
                markers={[{ index: 9, label: "Prompt revision 4" }]}
                series={[
                  {
                    area: true,
                    name: "This period",
                    values: [420, 450, 430, 470, 500, 480, 460, 520, 560, 690, 720, 700, null, 640],
                  },
                  {
                    color: "muted",
                    dashed: true,
                    name: "Previous 14 days",
                    values: [410, 430, 440, 420, 450, 470, 440, 450, 460, 470, 450, 440, 460, 450],
                  },
                ]}
                title="Median run duration per day"
              />
            </div>
          </div>
        </ContentSection>

        <ContentSection
          description="Stacked columns, ranked bars with previous-period ticks, segment bars."
          headingId="kit-where-h"
          id="where"
          number={2}
          title="Where it goes wrong"
        >
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="ui-sheet space-y-4 px-5 py-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold">Failed runs by stage</h3>
                <Legend
                  items={[{ label: "This period" }, { label: "Previous period", shape: "tick" }]}
                />
              </div>
              <RankedBars
                label="Failed runs by stage"
                rows={[
                  {
                    href: "#where",
                    label: "build",
                    note: "of 61",
                    previous: 7,
                    share: 0.21,
                    tone: "bad",
                    value: 13,
                  },
                  {
                    href: "#where",
                    label: "plan",
                    note: "of 40",
                    previous: 6,
                    share: 0.1,
                    tone: "bad",
                    value: 4,
                  },
                  {
                    label: "verify",
                    note: "of 9",
                    previous: 2,
                    share: 0.11,
                    tone: "bad",
                    value: 1,
                  },
                  { label: "deploy", note: "not recorded", value: null },
                ]}
              />
              <SegmentBar
                label="Merged PRs by outcome"
                segments={[
                  { label: "merged", value: 38 },
                  { label: "closed", value: 17 },
                  { color: "muted", label: "open", value: 6 },
                ]}
                size="tall"
              />
              <Legend
                items={[
                  { label: "Measured", shape: "dot", value: 120 },
                  { label: "Estimated", shape: "dot", value: 11 },
                  { color: "muted", label: "No cost yet", shape: "dot", value: 4 },
                ]}
              />
              <SegmentBar
                label="Delivery cost coverage"
                segments={[
                  { label: "Measured", value: 120 },
                  { label: "Estimated", value: 11 },
                  { color: "muted", label: "No cost yet", value: 4 },
                ]}
              />
              <SegmentBar
                label="Execution time used"
                segments={[
                  { color: "muted", label: "Earlier runs", value: 900 },
                  { label: "This attempt", value: 2_100 },
                ]}
                total={7_200}
                format="dur"
              />
            </div>
            <div className="ui-sheet px-5 py-4">
              <ColumnChart
                categories={days}
                categoryTitle="Day (UTC)"
                height={230}
                markers={[{ index: 14, label: "Release #9" }]}
                reference={{ label: "Alert at 8", value: 8 }}
                series={[
                  { color: "good", name: "Passed", values: passed },
                  { color: "bad", name: "Failed", values: failed },
                ]}
                stacked
                title="Runs scored per day, by verdict"
              />
            </div>
          </div>
        </ContentSection>

        <ContentSection
          description="Scatter with a frontier, reference line and an emphasised point; ranked next steps."
          headingId="kit-decide-h"
          id="decide"
          number={3}
          title="Compare and decide"
        >
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="ui-sheet px-5 py-4">
              <ScatterChart
                description="Up and to the left is better"
                legend={[
                  { color: 1, label: "Nothing beats it on both", shape: "dot" },
                  { color: "muted", label: "Beaten or below the floor", shape: "dot" },
                ]}
                pointTitle="Configuration"
                points={[
                  {
                    emphasis: true,
                    frontier: true,
                    label: "config-a",
                    note: "Recommended",
                    x: 0.22,
                    y: 0.84,
                  },
                  { frontier: true, label: "config-b (baseline)", x: 0.71, y: 0.9 },
                  { label: "config-c", labelDy: 4, showLabel: true, x: 0.4, y: 0.8 },
                  { label: "config-d", labelDy: 4, showLabel: true, x: 0.08, y: 0.62 },
                ]}
                reference={{ label: "75% floor", value: 0.75 }}
                title="Pass rate against measured cost per trial (USD)"
                xFormat="usd"
                xLabel="Cost per trial"
                yFormat="pct"
                yLabel="Pass rate"
                yMin={0.5}
              />
            </div>
            <div className="ui-sheet">
              <h3 className="border-b border-border px-5 py-3 text-sm font-semibold">
                What to do next
              </h3>
              <NextSteps
                items={[
                  {
                    action: (
                      <ButtonAnchor className="ui-button px-2.5 py-1 text-xs" href="#decide">
                        Open
                      </ButtonAnchor>
                    ),
                    detail: "Plan stage, oldest 1d 6h",
                    title: "Review 6 waiting artifacts",
                  },
                  {
                    action: (
                      <a className="ui-link-action text-[13px]" href="#decide">
                        Failures
                      </a>
                    ),
                    detail: "13 runs, new this week",
                    title: "Inspect the lint timeout group",
                  },
                  { detail: "Last comparison is 12 days old", title: "Re-run the nightly suite" },
                ]}
              />
            </div>
          </div>
        </ContentSection>

        <ContentSection
          description="Small marks inside table cells."
          headingId="kit-table-h"
          id="table"
          title="Detail table"
        >
          {/* Positioned, so screen-reader-only text in the cells scrolls with the table. */}
          <div className="ui-sheet relative overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr className="type-annotation border-b border-border text-left font-semibold uppercase tracking-[0.06em] text-muted">
                  <th className="px-5 py-2.5">Item</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Before → after</th>
                  <th className="px-3 py-2.5">Repeat range</th>
                  <th className="px-3 py-2.5">Last 14 days</th>
                  <th className="px-3 py-2.5">Step</th>
                  <th className="px-5 py-2.5 text-right">Cost</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-border">
                  <td className="px-5 py-3 font-semibold">Retry flaky upload</td>
                  <td className="px-3 py-3">
                    <Status value="complete" />
                  </td>
                  <td className="px-3 py-3">
                    <Dumbbell
                      after={0.82}
                      before={0.7}
                      better="higher"
                      label="Approval rate"
                      min={0.5}
                    />
                  </td>
                  <td className="px-3 py-3">
                    <RangeMark
                      high={0.9}
                      label="Pass rate"
                      low={0.78}
                      min={0.5}
                      reference={0.75}
                      value={0.84}
                    />
                  </td>
                  <td className="px-3 py-3">
                    <HeatStrip
                      cells={passed
                        .slice(0, 14)
                        .map((value, index) => ({ label: days[index]!, value }))}
                      label="Runs per day"
                    />
                  </td>
                  <td className="px-3 py-3">
                    <StepTrack
                      caption="4 of 5 · Adoption"
                      steps={[
                        { label: "Evidence", state: "done" },
                        { label: "Change", state: "done" },
                        { label: "Qualification", state: "done" },
                        { label: "Adoption", state: "current" },
                        { label: "Outcome", state: "upcoming" },
                      ]}
                    />
                  </td>
                  <td className="px-5 py-3 text-right tabular-nums">{formatUsd(1.37)}</td>
                </tr>
                <tr>
                  <td className="px-5 py-3 font-semibold">Shorten plan template</td>
                  <td className="px-3 py-3">
                    <Status value="failed" />
                  </td>
                  <td className="px-3 py-3">
                    <Dumbbell
                      after={0.61}
                      before={0.77}
                      better="higher"
                      label="Approval rate"
                      min={0.5}
                    />
                  </td>
                  <td className="px-3 py-3">
                    <RangeMark high={null} label="Pass rate" low={null} value={null} />
                  </td>
                  <td className="px-3 py-3">
                    <HeatStrip
                      cells={failed
                        .slice(7)
                        .map((value, index) => ({ label: days[index + 7]!, value }))}
                      label="Failed runs per day"
                    />
                  </td>
                  <td className="px-3 py-3">
                    <StepTrack
                      caption="3 of 5 · Qualification"
                      steps={[
                        { label: "Evidence", state: "done" },
                        { label: "Change", state: "done" },
                        { label: "Qualification", state: "failed" },
                        { label: "Adoption", state: "upcoming" },
                        { label: "Outcome", state: "upcoming" },
                      ]}
                    />
                  </td>
                  <td className="px-5 py-3 text-right text-muted">{formatUsd(null)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </ContentSection>

        <ContentSection
          description="Workflow stepper, a gantt timeline with a density lane, meters and facts."
          headingId="kit-other-h"
          id="other"
          title="Other marks"
        >
          <div className="ui-sheet">
            <Stepper
              label="Route work"
              steps={[
                { caption: "96 trials finished", label: "Compare", state: "done" },
                { caption: "Steps 1 to 3 above", label: "Review result", state: "done" },
                { caption: "Saves a draft only", label: "Draft routing change", state: "current" },
                { caption: "In Factory definition", label: "Activate", state: "upcoming" },
              ]}
            />
            <div className="grid gap-6 border-t border-border px-5 py-4 lg:grid-cols-2">
              <div className="space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="type-label">
                    Timeline of this attempt, 21 Oct, 09:40 to 10:40 UTC
                  </h3>
                  <Legend
                    items={[
                      { color: "muted", label: "Waiting", shape: "dot" },
                      { color: 1, label: "Agent working", shape: "dot" },
                      { color: "bad", label: "No activity", shape: "dot" },
                    ]}
                  />
                </div>
                <Timeline
                  end={t0 + 60 * minute}
                  label="Timeline of this attempt"
                  lanes={[
                    {
                      key: "queued",
                      label: "Queued",
                      spans: [{ end: t0 + 5 * minute, label: "Queued", start: t0, tone: "idle" }],
                      value: formatDuration(300, { style: "precise" }),
                    },
                    {
                      key: "working",
                      label: "Agent working",
                      spans: [
                        { end: t0 + 38 * minute, label: "Agent working", start: t0 + 5 * minute },
                      ],
                      value: formatDuration(1_980, { style: "precise" }),
                    },
                    {
                      key: "quiet",
                      label: "No activity",
                      spans: [
                        {
                          end: t0 + 55 * minute,
                          label: "No activity",
                          start: t0 + 38 * minute,
                          tone: "bad",
                        },
                      ],
                      value: formatDuration(1_020, { style: "precise" }),
                    },
                    { key: "validation", label: "Validation", value: "not reached" },
                    {
                      heat: [0, 3, 5, 8, 6, 9, 7, 4, 2, 0, 0, 1].map((value, index) => ({
                        label: `${index * 5} min`,
                        value,
                      })),
                      key: "events",
                      label: "Events per 5 min",
                      value: "45 events",
                    },
                  ]}
                  markers={[{ at: t0 + 5 * minute, label: "09:45 started" }]}
                  start={t0}
                />
              </div>
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <p className="flex justify-between text-[13px]">
                    <span>Candidate sessions</span>
                    <span className="tabular-nums">
                      <b>13</b> <span className="text-xs text-muted">of 20</span>
                    </span>
                  </p>
                  <Meter label="Candidate sessions assigned" max={20} tone="warn" value={13} />
                </div>
                <HeatStrip
                  cells={passed
                    .slice(0, 14)
                    .map((value, index) => ({ label: days[index]!, value }))}
                  columns={14}
                  label="Activity by day"
                  size="md"
                />
                <FactList
                  items={[
                    {
                      label: "Last update",
                      value: formatUtcDateTime(Date.UTC(2026, 9, 26, 8, 15), { year: true }),
                    },
                    { label: "Waiting to be processed", value: "nothing" },
                    { label: "Spend", value: formatUsd(null) },
                  ]}
                  layout="inline"
                />
                <FactList
                  items={[
                    { label: "Scorer", value: "Acceptance criteria · Revision 2" },
                    { label: "Floor", value: "75%" },
                  ]}
                />
              </div>
            </div>
            <div
              className="space-y-3 border-t border-border px-5 py-4"
              data-testid="in-flight-timeline-specimen"
            >
              <h3 className="type-label">Runs in flight over the last 60 minutes</h3>
              <Timeline
                end={inFlightNow}
                label="Runs in flight over the last 60 minutes"
                lanes={[
                  {
                    key: "working",
                    label:
                      "Align the approval button with the request changes button in the review toolbar",
                    sublabel: "#82 · Build · attempt 1 · OpenCode",
                    spans: [{ label: "Working", start: inFlightNow - 34 * minute }],
                    value: "34m",
                  },
                  {
                    key: "quiet",
                    label:
                      "Keep the report filters and the selected date range when navigating between pages",
                    sublabel: "#81 · Build · attempt 2 · OpenCode",
                    spans: [
                      {
                        label: "Working",
                        start: inFlightNow - 26 * minute,
                        end: inFlightNow - 18 * minute,
                      },
                      {
                        label: "No recent activity",
                        start: inFlightNow - 18 * minute,
                        tone: "warn",
                      },
                    ],
                    value: "26m, quiet 18m",
                  },
                  {
                    key: "queued",
                    label:
                      "Add a table of contents to rendered session artifacts with several long sections",
                    sublabel: "#77 · Plan · attempt 1 · OpenCode",
                    spans: [{ label: "Queued", start: inFlightNow - 9 * minute, tone: "idle" }],
                    value: "Queued 9m",
                  },
                ]}
                markers={[{ at: inFlightNow, label: "18:36 now" }]}
                start={inFlightStart}
                ticks={timeAxisTicks(inFlightStart, inFlightNow, 5)}
              />
              <p className="type-annotation text-muted">Times are UTC.</p>
            </div>
          </div>
        </ContentSection>
      </div>
    </PageContainer>
  );
}

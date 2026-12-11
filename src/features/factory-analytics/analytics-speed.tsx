import { formatCount, formatDuration } from "@/components/insights/format";
import { Legend } from "@/components/insights/legend";
import { Dumbbell, Meter, RankedBars } from "@/components/insights/marks";
import { compareMeasures, Delta } from "@/components/insights/stat-tiles";
import { ContentSection } from "@/components/ui/page-sections";

import {
  capitalize,
  compareFlow,
  deliveryTile,
  deploymentsConnected,
  flowOf,
  flowStaleness,
  flowTotal,
  flowZeroCovered,
  phaseDescriptions,
  phaseLabels,
  phases,
  phaseSeconds,
  plural,
  previousLabel,
  share,
  type DeliveryKind,
  type FlowSummary,
} from "./analytics-model";
import {
  MeasureDetails,
  Panel,
  SectionDisclosure,
  SheetFoot,
  SheetNote,
  summaryNote,
  TextLink,
  ValuePairs,
  type AnalyticsSectionProps,
  type ValuePair,
} from "./analytics-ui";

const HOUR = 3_600;
const DAY = 86_400;

/** A round upper bound for a shared duration scale: whole days above a day, whole hours below. */
export function durationScaleMax(values: readonly number[]) {
  const top = Math.max(0, ...values);
  if (top <= 0) return HOUR;
  return top >= DAY ? Math.ceil(top / DAY) * DAY : Math.ceil(top / HOUR) * HOUR;
}

/** The closed section's one line: the median time to merge, or why it is missing. */
export function speedSummary(
  periods: AnalyticsSectionProps["periods"],
  query: AnalyticsSectionProps["query"],
) {
  const tile = deliveryTile(periods, query, "merge");
  if (tile.value === null) return summaryNote(tile.note, "Timing unavailable");
  const median = `To merge, median ${tile.value}`;
  return tile.badge ? `${median} · ${tile.badge.toLowerCase()}` : median;
}

/** "Where the time goes": how far sessions got, how long it took, and which phase held the clock. */
export function AnalyticsSpeed({ periods, query, href, fieldsHref }: AnalyticsSectionProps) {
  const current = flowOf(periods.primary);
  const stale = flowStaleness(current);
  return (
    <SectionDisclosure summary={speedSummary(periods, query)} title="Where the time goes">
      <ContentSection
        actions={
          current ? (
            <TextLink href={href({ metric: "merge", period: "primary" })}>
              View sessions behind these times
            </TextLink>
          ) : undefined
        }
        description="How many sessions got to merge and deploy, how long it took, and which phase held the clock."
        headingId="speed-heading"
        id="speed"
        title="Where the time goes"
      >
        <div className="ui-sheet min-w-0 divide-y divide-border">
          {!current ? (
            <SheetNote action={<TextLink href={fieldsHref({})}>Try again</TextLink>}>
              Timing couldn’t load. Session work and recording continue.
            </SheetNote>
          ) : (
            <>
              {stale ? (
                <p className="px-4 py-2.5 text-xs text-muted sm:px-5">
                  {`${stale}: these times are from the last completed update. Data health below has the details.`}
                </p>
              ) : null}
              <div className="grid min-w-0 divide-y divide-border lg:grid-cols-2 lg:divide-x lg:divide-y-0">
                <SessionsReached
                  current={current}
                  deploymentsRecorded={deploymentsConnected(periods.primary)}
                  href={href}
                  query={query}
                />
                <DeliveryTimes periods={periods} query={query} />
              </div>
              <PhaseTime current={current} href={href} periods={periods} query={query} />
            </>
          )}
        </div>
      </ContentSection>
    </SectionDisclosure>
  );
}

function SessionsReached({
  current,
  deploymentsRecorded,
  href,
  query,
}: {
  current: FlowSummary;
  /** Without a deployment source the Deployed row is left out, not shown as zero. */
  deploymentsRecorded: boolean;
  href: AnalyticsSectionProps["href"];
  query: AnalyticsSectionProps["query"];
}) {
  const started = current.merge.total;
  const environment = query.environment;
  const notes = (kind: DeliveryKind) => {
    const { censored, unknown } = current[kind];
    const verb = kind === "merge" ? "merged" : "deployed";
    return [
      censored > 0 ? `${formatCount(censored)} not ${verb} yet` : null,
      unknown > 0 ? `${formatCount(unknown)} with unknown timing` : null,
    ]
      .filter(Boolean)
      .join(", ");
  };
  return (
    <Panel
      caption="How far each has got. Counted by start date, not merge date."
      id="time-to-delivery"
      title="Sessions started in this period"
    >
      {started === 0 ? (
        <p className="text-[13px] text-muted">
          {flowZeroCovered(current)
            ? "No sessions started in this period. Start a session from Linear, or choose a longer period."
            : "Recording doesn’t cover this period yet. Data health below shows when it began."}
        </p>
      ) : (
        <div className="relative overflow-x-auto">
          <RankedBars
            label="Sessions started in this period, by how far they got"
            max={started}
            nameHeader="Stage reached"
            rows={[
              {
                key: "started",
                label: "Started",
                value: started,
                href: href({ metric: "merge", period: "primary" }),
              },
              {
                key: "merged",
                label: "Merged",
                value: current.merge.measured,
                note: notes("merge") || undefined,
                href: href({ metric: "merge", period: "primary", facet: "measured" }),
              },
              ...(deploymentsRecorded
                ? [
                    {
                      key: "deployed",
                      label: environment ? `Deployed to ${environment}` : "Deployed",
                      value: current.deployment.measured,
                      note: notes("deployment") || undefined,
                      href: href({ metric: "deployment", period: "primary", facet: "measured" }),
                    },
                  ]
                : []),
            ]}
            valueHeader="Sessions"
          />
        </div>
      )}
    </Panel>
  );
}

function DeliveryTimes({
  periods,
  query,
}: {
  periods: AnalyticsSectionProps["periods"];
  query: AnalyticsSectionProps["query"];
}) {
  const current = flowOf(periods.primary)!;
  const before = periods.comparison ? flowOf(periods.comparison) : null;
  // Without a deployment source the deploy measures are left out entirely.
  const deploymentsRecorded = deploymentsConnected(periods.primary);
  const measures = (
    [
      { kind: "merge", stat: "p50Seconds", label: "To merge, median" },
      { kind: "merge", stat: "p95Seconds", label: "To merge, slowest 5%" },
      { kind: "deployment", stat: "p50Seconds", label: "To deploy, median" },
      { kind: "deployment", stat: "p95Seconds", label: "To deploy, slowest 5%" },
    ] as const
  ).filter((measure) => measure.kind === "merge" || deploymentsRecorded);
  const comparisons = {
    merge: compareFlow(periods, "merge"),
    deployment: compareFlow(periods, "deployment"),
  };
  const values = measures.map(({ kind, stat }) => {
    const now = current[kind].distribution?.[stat] ?? null;
    const then = comparisons[kind]?.comparable
      ? (before?.[kind].distribution?.[stat] ?? null)
      : null;
    return { now, then };
  });
  const max = durationScaleMax(values.flatMap(({ now, then }) => [now ?? 0, then ?? 0]));
  const anyCompared = values.some(({ now, then }) => now !== null && then !== null);
  // Each measure says why it wasn't compared; one that passed keeps its comparison.
  const notCompared = (["merge", "deployment"] as const).flatMap((kind) => {
    const comparison = comparisons[kind];
    return comparison && !comparison.comparable && (kind === "merge" || deploymentsRecorded)
      ? [`${kind === "merge" ? "Merge" : "Deploy"} times not compared: ${comparison.reason}.`]
      : [];
  });
  const rows: ValuePair[] = measures.map((measure, index) => {
    const { now, then } = values[index];
    const change =
      now !== null && then !== null
        ? compareMeasures(now, then, { better: "lower", format: "dur" })
        : null;
    return {
      key: `${measure.kind}-${measure.stat}`,
      label: measure.label,
      mark:
        now === null ? (
          <span className="text-xs text-muted">
            {`needs one ${measure.kind === "merge" ? "merged" : "deployed"} session`}
          </span>
        ) : then !== null ? (
          <Dumbbell
            after={now}
            before={then}
            better="lower"
            format="dur"
            label={`${measure.label}, ${previousLabel(query)} to this period`}
            max={max}
          />
        ) : (
          <Meter
            label={`${measure.label}, this period`}
            max={max}
            size="thin"
            value={now}
            valueText={formatDuration(now)}
          />
        ),
      value:
        now === null ? (
          <span className="font-normal text-muted">unavailable</span>
        ) : (
          formatDuration(now)
        ),
      delta: change,
    };
  });
  return (
    <Panel
      aside={
        anyCompared ? (
          <Legend
            items={[
              { label: capitalize(previousLabel(query)), color: "muted", shape: "dot" },
              { label: "This period", color: 1, shape: "dot" },
            ]}
            label="Series"
          />
        ) : undefined
      }
      caption={[
        anyCompared
          ? `Gray dot is the ${previousLabel(query)}, colored dot is this period.`
          : "This period.",
        values.some(({ now }) => now !== null) ? `Scale 0 to ${formatDuration(max)}.` : null,
        query.environment && deploymentsRecorded ? `Deploys to ${query.environment}.` : null,
        ...notCompared,
      ]
        .filter(Boolean)
        .join(" ")}
      title="Time from session start"
    >
      <ValuePairs label="Time from session start" rows={rows} />
    </Panel>
  );
}

function PhaseTime({
  current,
  periods,
  query,
  href,
}: {
  current: FlowSummary;
  periods: AnalyticsSectionProps["periods"];
  query: AnalyticsSectionProps["query"];
  href: AnalyticsSectionProps["href"];
}) {
  const comparison = compareFlow(periods, "workflow_flow");
  const before = comparison?.comparable && periods.comparison ? flowOf(periods.comparison) : null;
  const total = flowTotal(current, "seconds");
  const beforeTotal = before ? flowTotal(before, "seconds") : null;
  const previousText = previousLabel(query);
  const nothingRecorded = flowTotal(current, "segments") === 0;
  return (
    <>
      <Panel
        aside={
          before ? (
            <Legend
              items={[
                { label: "This period", color: 1, shape: "square" },
                { label: capitalize(previousText), shape: "tick" },
              ]}
              label="Series"
            />
          ) : undefined
        }
        caption="Time summed across all sessions, in the order a session moves through the phases."
        id="work-flow"
        title="Recorded time by phase"
      >
        {nothingRecorded && !flowZeroCovered(current) ? (
          <p className="text-[13px] text-muted">
            No phase time is recorded for this period yet. Data health below shows when recording
            began.
          </p>
        ) : (
          <div className="relative overflow-x-auto">
            <RankedBars
              barHeader="Recorded time"
              columns={[
                { label: "Share", numeric: true },
                { label: `Vs ${previousText}` },
                { label: "Sessions there now", numeric: true },
              ]}
              format="dur"
              label={`Recorded time by phase, this period${before ? ` with the ${previousText}` : ""}`}
              nameHeader="Phase"
              rows={phases.map((phase) => {
                const seconds = phaseSeconds(current, phase);
                const previous = before ? phaseSeconds(before, phase) : null;
                const change =
                  seconds !== null && previous !== null
                    ? compareMeasures(seconds, previous, { better: "neither", format: "dur" })
                    : null;
                const phaseShare = seconds === null ? null : share(seconds, total);
                return {
                  key: phase,
                  label: phaseLabels[phase],
                  sublabel: phaseDescriptions[phase],
                  href: href({ metric: "flow", period: "primary", facet: phase }),
                  value: seconds,
                  previous: previous ?? undefined,
                  tone: phase === "unknown" ? "muted" : "accent",
                  cells: [
                    phaseShare === null ? "—" : `${Math.round(phaseShare * 100)}%`,
                    change ? <Delta key="change" {...change} /> : <span key="change">—</span>,
                    formatCount(current.coverage.openRequests[phase]),
                  ],
                };
              })}
              showHeader
              valueHeader="Now"
            />
          </div>
        )}
      </Panel>
      <SheetFoot>
        <p>
          {total > 0
            ? `${formatDuration(total)} recorded in total${beforeTotal !== null ? `, ${formatDuration(beforeTotal)} before` : ""}. Parallel sessions add up, so totals grow with volume; read the shares.`
            : "Nothing recorded in this period."}
          {comparison && !comparison.comparable ? ` Not compared: ${comparison.reason}.` : null}
          {current.coverage.unplacedSessions > 0
            ? ` ${plural(current.coverage.unplacedSessions, "session")} couldn’t be placed in a phase.`
            : null}
        </p>
        <MeasureDetails>
          <p>
            Each session’s lifecycle events are split into phases. A phase’s time is the sum of
            every interval a session spent in it inside the period, so ten sessions waiting an hour
            each add ten hours.
          </p>
          <p>
            “Sessions there now” counts sessions started in this period that are in the phase at the
            last update. Time to merge and deploy runs from session start; sessions that haven’t
            merged or deployed yet aren’t in the medians.
          </p>
        </MeasureDetails>
      </SheetFoot>
    </>
  );
}

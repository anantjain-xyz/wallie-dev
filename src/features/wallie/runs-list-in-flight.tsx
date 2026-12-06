import Link from "next/link";

import { formatCount, formatDurationMs, formatUtcTime } from "@/components/insights/format";
import { Legend } from "@/components/insights/legend";
import { StatTile, StatTiles } from "@/components/insights/stat-tiles";
import { Timeline, type TimelineLane } from "@/components/insights/timeline";
import { Verdict } from "@/components/insights/verdict";
import { ContentSection } from "@/components/ui/page-sections";
import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import type { RunCatalogQuery } from "@/features/wallie/run-catalog-contracts";
import type { RunsInFlight } from "@/features/wallie/runs-list-data";
import { RunsListRefresh } from "@/features/wallie/runs-list-filters";
import {
  RUN_PROVIDER_LABELS,
  isRunActive,
  orderRunsInFlight,
  runFromListHref,
  runIsQuiet,
  runQuietMs,
  runsListPageHref,
  summarizeRunsInFlight,
} from "@/features/wallie/runs-list-state";
import { cn } from "@/lib/utils";

const WINDOW_MS = 60 * 60 * 1000;
const MAX_LANES = 12;

type Scope = {
  workspaceSlug: string;
  query: RunCatalogQuery;
  factoryQuery?: string;
  now: string;
};

function plural(count: number, one: string, many = `${one}s`) {
  return count === 1 ? one : many;
}

function stallThreshold(runs: readonly WorkspaceRunCatalogItem[]) {
  return runs.find((run) => run.recovery)?.recovery?.activity.thresholdMs ?? null;
}

/**
 * The one-sentence answer above the sections: is anything in flight stuck right now?
 * Below md only a quiet run earns the space, without its supporting sentence.
 */
export function RunsListVerdict({
  inFlight,
  now,
}: {
  inFlight: Extract<RunsInFlight, { kind: "ready" }>;
  now: string;
}) {
  const counts = summarizeRunsInFlight(inFlight.runs, inFlight.truncated);
  const threshold = stallThreshold(inFlight.runs);
  const quiet = orderRunsInFlight(inFlight.runs, now).filter(runIsQuiet);
  const quietest = quiet[0];
  const more = (truncated: boolean) => (truncated ? "+" : "");
  if (quietest) {
    const quietFor = runQuietMs(quietest, now);
    return (
      <Verdict
        action={
          <Link className="ui-button-primary" href={quietest.sessionRunHref} prefetch={false}>
            Open session #{quietest.sessionNumber}
          </Link>
        }
        detail={
          <span className="max-md:hidden">
            {quietFor === null
              ? "The quietest run’s last activity was not recorded."
              : `The quietest, #${quietest.sessionNumber} ${quietest.stageName ?? "session run"}, has saved nothing for ${formatDurationMs(quietFor)}.`}{" "}
            Quiet alone does not confirm that the worker stopped. Its session shows the recovery
            actions.
          </span>
        }
        headline={`${formatCount(counts.quiet)}${more(counts.runningTruncated)} running ${plural(counts.quiet, "run has", "runs have")} saved no activity for longer than ${threshold === null ? "the stall limit" : `the ${formatDurationMs(threshold)} stall limit`}.`}
        tone="warn"
      />
    );
  }
  if (counts.running + counts.queued === 0)
    return (
      <Verdict
        detail="The table below lists finished runs, newest first."
        className="max-md:hidden"
        headline="No runs are in flight right now."
        tone="neutral"
      />
    );
  if (counts.unassessed > 0)
    return (
      <Verdict
        className="max-md:hidden"
        detail="Without a recorded activity state a run cannot be checked against the stall limit, so a quiet run may not be flagged here. Refresh to try again."
        headline={`${formatCount(counts.running)}${more(counts.runningTruncated)} running and ${formatCount(counts.queued)}${more(counts.queuedTruncated)} queued; activity could not be checked for ${formatCount(counts.unassessed)} running ${plural(counts.unassessed, "run")}.`}
        tone="neutral"
      />
    );
  if (counts.runningTruncated)
    return (
      <Verdict
        className="max-md:hidden"
        detail="More running runs exist than one read loads, so a quiet run may not be shown here."
        headline={`${formatCount(counts.running)}+ running and ${formatCount(counts.queued)}${more(counts.queuedTruncated)} queued; none of the loaded running runs has gone quiet.`}
        tone="neutral"
      />
    );
  return (
    <Verdict
      className="max-md:hidden"
      detail={
        threshold === null
          ? undefined
          : `A running run counts as quiet after ${formatDurationMs(threshold)} without saved activity.`
      }
      headline={`${formatCount(counts.running)} running and ${formatCount(counts.queued)}${more(counts.queuedTruncated)} queued; none has gone quiet.`}
      tone="good"
    />
  );
}

/**
 * The phone stand-in for "In flight now": the counts that already exist, each linking to its
 * status filter. The 60-minute timeline needs more width than a phone row has.
 */
export function RunsInFlightCounts({
  className,
  inFlight,
  scope: { workspaceSlug, query, factoryQuery },
}: {
  className?: string;
  inFlight: RunsInFlight;
  scope: Scope;
}) {
  const textClass = cn("type-secondary text-muted", className);
  if (inFlight.kind === "error")
    return (
      <p className={textClass}>In-flight counts couldn’t load. The list below is still complete.</p>
    );
  const counts = summarizeRunsInFlight(inFlight.runs, inFlight.truncated);
  if (counts.running + counts.queued === 0)
    return <p className={textClass}>Nothing in flight right now.</p>;
  const filterHref = (status: RunCatalogQuery["status"]) =>
    runsListPageHref(workspaceSlug, { ...query, status }, undefined, factoryQuery);
  return (
    <p className={cn("type-secondary flex flex-wrap items-center text-muted", className)}>
      <span className="me-1">In flight:</span>
      <Link className="ui-link-action" href={filterHref("running")} prefetch={false}>
        {formatCount(counts.running)}
        {counts.runningTruncated ? "+" : ""} running
      </Link>
      <span aria-hidden="true">·</span>
      <Link className="ui-link-action" href={filterHref("queued")} prefetch={false}>
        {formatCount(counts.queued)}
        {counts.queuedTruncated ? "+" : ""} queued
      </Link>
    </p>
  );
}

export function RunsInFlightSection({
  className,
  inFlight,
  factoryNames,
  scope,
}: {
  className?: string;
  inFlight: RunsInFlight;
  factoryNames?: Record<string, string>;
  scope: Scope;
}) {
  const { workspaceSlug, query, factoryQuery, now } = scope;
  const threshold = inFlight.kind === "ready" ? stallThreshold(inFlight.runs) : null;
  return (
    <ContentSection
      className={className}
      description={
        <>
          Runs that have not finished, matching the filters above except status.
          {threshold === null
            ? null
            : ` A run is quiet when it has saved no activity for longer than the ${formatDurationMs(threshold)} stall limit.`}
        </>
      }
      headingId="runs-in-flight-heading"
      id="runs-in-flight"
      title="In flight now"
    >
      {inFlight.kind === "error" ? (
        <div className="ui-sheet space-y-3 p-4 sm:p-5" role="alert">
          <p className="font-medium text-foreground">In-flight runs couldn’t load.</p>
          <p className="type-secondary text-muted">
            The table below is still complete. Refresh to try the summary again.
          </p>
          <RunsListRefresh />
        </div>
      ) : (
        <InFlightSheet
          factoryNames={factoryNames}
          inFlight={inFlight}
          scope={{ workspaceSlug, query, factoryQuery, now }}
        />
      )}
    </ContentSection>
  );
}

function InFlightSheet({
  inFlight,
  factoryNames,
  scope,
}: {
  inFlight: Extract<RunsInFlight, { kind: "ready" }>;
  factoryNames?: Record<string, string>;
  scope: Scope;
}) {
  const { workspaceSlug, query, factoryQuery, now } = scope;
  const counts = summarizeRunsInFlight(inFlight.runs, inFlight.truncated);
  const ordered = orderRunsInFlight(inFlight.runs, now);
  const threshold = stallThreshold(inFlight.runs);
  const quietest = ordered.find(runIsQuiet);
  const quietFor = quietest ? runQuietMs(quietest, now) : null;
  const queued = ordered.filter((run) => run.status === "queued");
  // Queued runs are ordered oldest first.
  const oldestQueued = queued[0];
  const filterHref = (status: RunCatalogQuery["status"]) =>
    runsListPageHref(workspaceSlug, { ...query, status }, undefined, factoryQuery);
  const nowMs = Date.parse(now);
  const lanes = ordered.slice(0, MAX_LANES).map((run) => inFlightLane(run, scope, factoryNames));

  return (
    <div className="ui-sheet">
      <StatTiles label="In flight now">
        <StatTile
          href={filterHref("running")}
          label="Running"
          note={counts.starting ? `${formatCount(counts.starting)} still starting` : undefined}
          unit={counts.runningTruncated ? "+" : undefined}
          value={formatCount(counts.running)}
        />
        <StatTile
          href={filterHref("queued")}
          label="Queued"
          note={
            oldestQueued && !counts.queuedTruncated
              ? `Oldest has waited ${formatDurationMs(Math.max(0, nowMs - Date.parse(oldestQueued.createdAt)))}`
              : undefined
          }
          unit={counts.queuedTruncated ? "+" : undefined}
          value={formatCount(counts.queued)}
        />
        <StatTile
          label="No recent activity"
          note={
            quietFor !== null && !counts.runningTruncated
              ? `Quiet for ${formatDurationMs(quietFor)}${threshold === null ? "" : `, limit is ${formatDurationMs(threshold)}`}`
              : threshold === null
                ? undefined
                : `Limit is ${formatDurationMs(threshold)}`
          }
          status={counts.quiet ? "warn" : undefined}
          unit={counts.runningTruncated && counts.quiet ? "+" : undefined}
          value={formatCount(counts.quiet)}
        />
      </StatTiles>
      <div className="space-y-3 border-t border-border px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <h3 className="type-label text-foreground">Runs in flight over the last 60 minutes</h3>
          {lanes.length ? (
            <Legend
              items={[
                { color: 1, label: "Working", shape: "dot" },
                { color: "warn", label: "No recent activity", shape: "dot" },
                { color: "muted", label: "Queued", shape: "dot" },
              ]}
              label="Timeline key"
            />
          ) : null}
        </div>
        {lanes.length ? (
          <Timeline
            end={now}
            label="Runs in flight over the last 60 minutes"
            lanes={lanes}
            markers={[{ at: now, label: `${formatUtcTime(now)} now` }]}
            start={nowMs - WINDOW_MS}
          />
        ) : (
          <p className="type-secondary text-muted">Nothing is running or queued right now.</p>
        )}
      </div>
      {lanes.length ? (
        <p className="type-annotation flex flex-wrap justify-between gap-2 border-t border-border px-4 py-3 text-muted sm:px-5">
          <span>
            {ordered.length > lanes.length
              ? `Showing the ${lanes.length} that need attention first, of ${formatCount(ordered.length)}${counts.runningTruncated || counts.queuedTruncated ? "+" : ""} in flight. `
              : ""}
            Times are UTC. Bars start at the left edge when a run began more than an hour ago.
          </span>
        </p>
      ) : null}
    </div>
  );
}

function inFlightLane(
  run: WorkspaceRunCatalogItem,
  { workspaceSlug, query, factoryQuery, now }: Scope,
  factoryNames?: Record<string, string>,
): TimelineLane {
  const nowMs = Date.parse(now);
  const harness = RUN_PROVIDER_LABELS[run.modelProvider] ?? run.modelProvider;
  const quiet = runIsQuiet(run);
  const quietFor = runQuietMs(run, now);
  const observed = run.recovery?.activity.observedAt ?? run.lastActivityAt;
  const start = run.startedAt ?? run.createdAt;
  const elapsed = formatDurationMs(Math.max(0, nowMs - Date.parse(start)));
  const spans: NonNullable<TimelineLane["spans"]> =
    run.status === "queued"
      ? [{ start: run.createdAt, label: "Queued", tone: "idle" }]
      : quiet && observed
        ? [
            { start, end: observed, label: "Working" },
            { start: observed, label: "No recent activity", tone: "warn" },
          ]
        : [{ start, label: run.status === "started" ? "Starting" : "Working" }];
  return {
    key: run.id,
    label: run.sessionTitle,
    href: runFromListHref(workspaceSlug, run.id, query, factoryQuery),
    // The sublabel would squeeze the track to nothing beside a phone-width label.
    sublabel: (
      <span className="max-sm:hidden">
        {[
          `#${run.sessionNumber}`,
          run.stageName ?? "Session run",
          run.stageOrdinal === null ? null : `attempt ${run.stageOrdinal}`,
          harness,
          factoryNames?.[run.factoryId],
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    ),
    spans,
    value:
      run.status === "queued"
        ? `Queued ${elapsed}`
        : run.status === "started"
          ? "Starting"
          : quiet && quietFor !== null
            ? `${elapsed}, quiet ${formatDurationMs(quietFor)}`
            : isRunActive(run.status)
              ? elapsed
              : null,
  };
}

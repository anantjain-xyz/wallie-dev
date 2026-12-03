import Link from "next/link";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { formatUtcDateTime, formatUtcDay, formatUtcTime, toDate, type DateInput } from "./format";
import { HeatStrip, type HeatCell } from "./marks";
import { clamp01, pct } from "./scale";

export type TimelineTone = "accent" | "bad" | "good" | "idle" | "warn";

const toneFill: Record<TimelineTone, string> = {
  accent: "var(--viz-1)",
  bad: "var(--viz-bad)",
  good: "var(--viz-good)",
  idle: "var(--viz-idle)",
  warn: "var(--viz-warn)",
};

export type TimelineSpan = {
  start: DateInput;
  /** Missing or `null` end: the span runs to the end of the axis (still in progress). */
  end?: DateInput;
  tone?: TimelineTone;
  /** What the span is, for the tooltip and screen readers: "Agent working". */
  label: string;
};

export type TimelineLane = {
  key: string;
  label: ReactNode;
  /** Muted text after or under the label: "#318 · build · attempt 1". */
  sublabel?: ReactNode;
  href?: string;
  spans?: readonly TimelineSpan[];
  /** Instead of spans: density per bucket ("Events per 5 min"). */
  heat?: readonly HeatCell[];
  /** Right-hand text: duration, "not reached", "Queued 3m". */
  value?: ReactNode;
};

export type TimelineTick = { at: DateInput; label: string };

const MINUTE = 60_000;
const TICK_INTERVALS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1_440, 2_880, 10_080].map(
  (minutes) => minutes * MINUTE,
);

/**
 * Round UTC ticks for a time axis: the smallest interval that keeps at most
 * `max` ticks, aligned to multiples of the interval. Day-sized intervals are
 * labelled with the date, shorter ones with the time.
 */
export function timeAxisTicks(startMs: number, endMs: number, max = 6): TimelineTick[] {
  if (!(endMs > startMs)) return [];
  // Count the aligned ticks themselves: span / interval undercounts by one when
  // both ends fall on a multiple, which let 13:00-14:00 get seven 10-minute ticks.
  const count = (interval: number) =>
    Math.floor(endMs / interval) - Math.ceil(startMs / interval) + 1;
  let interval = TICK_INTERVALS.find((candidate) => count(candidate) <= max);
  if (interval === undefined) {
    // Longer than the table covers (months): keep doubling the week.
    interval = TICK_INTERVALS[TICK_INTERVALS.length - 1]!;
    while (count(interval) > max) interval *= 2;
  }
  const ticks: TimelineTick[] = [];
  for (let at = Math.ceil(startMs / interval) * interval; at <= endMs; at += interval) {
    ticks.push({ at, label: interval >= 1_440 * MINUTE ? formatUtcDay(at) : formatUtcTime(at) });
  }
  return ticks;
}

export type PlacedTick = TimelineTick & {
  align: "end" | "start";
  /** A round tick (not a marker): hidden on narrow screens. */
  minor: boolean;
  position: number;
  /**
   * Label row, 0 at the top. Markers that would overlap (two events at the
   * same time) move down a row instead of printing on top of each other.
   */
  row?: number;
};

/**
 * Places axis labels so they do not overlap: markers always show, on extra
 * rows when they collide with each other; a round tick is dropped when its
 * label would collide with a kept label on the first row. Labels near the
 * right edge hang to the left of their tick. Widths are estimated from the
 * label length against a typical 400px track.
 */
export function placeAxisLabels(
  ticks: readonly (TimelineTick & { position: number })[],
  markers: readonly (TimelineTick & { position: number })[],
): PlacedTick[] {
  const place = (
    tick: TimelineTick & { position: number },
    minor: boolean,
  ): PlacedTick & { from: number; to: number } => {
    const width = Math.max(0.08, tick.label.length * 0.016) + 0.02;
    const align = tick.position > 0.85 ? "end" : "start";
    return {
      ...tick,
      align,
      minor,
      from: align === "end" ? tick.position - width : tick.position,
      to: align === "end" ? tick.position : tick.position + width,
    };
  };
  type Placed = ReturnType<typeof place> & { row: number };
  const clear = (a: Placed, b: Placed) => a.to <= b.from || a.from >= b.to;
  const kept: Placed[] = [];
  for (const marker of markers.map((marker) => place(marker, false))) {
    let row = 0;
    while (kept.some((other) => other.row === row && !clear({ ...marker, row }, other))) row += 1;
    kept.push({ ...marker, row });
  }
  for (const tick of ticks.map((tick) => ({ ...place(tick, markers.length > 0), row: 0 }))) {
    if (kept.every((other) => other.row !== 0 || clear(tick, other))) kept.push(tick);
  }
  return kept
    .sort((a, b) => a.row - b.row || a.position - b.position)
    .map((tick) => ({
      align: tick.align,
      at: tick.at,
      label: tick.label,
      minor: tick.minor,
      position: tick.position,
      row: tick.row,
    }));
}

/**
 * Lanes on one UTC time axis (a gantt): an attempt from queue to end, or runs
 * in flight over the last hour. Spans carry a tone and a label; each lane ends
 * with a value. Times are UTC; say so in the section or caption.
 */
export function Timeline({
  className,
  end,
  label,
  lanes,
  markers = [],
  start,
  ticks,
}: {
  className?: string;
  start: DateInput;
  end: DateInput;
  /** Names the timeline for screen readers: "Timeline of this attempt". */
  label: string;
  lanes: readonly TimelineLane[];
  /** Labelled points on the axis: "13:06 started", "now". */
  markers?: readonly TimelineTick[];
  /** Axis ticks; default round UTC times. Pass `[]` to show only markers. */
  ticks?: readonly TimelineTick[];
}) {
  const startDate = toDate(start);
  const endDate = toDate(end);
  if (!startDate || !endDate || endDate <= startDate) {
    return (
      <p className="text-[13px] text-muted">
        Timeline unavailable: the start or end time was not recorded.
      </p>
    );
  }
  const from = startDate.getTime();
  const to = endDate.getTime();
  const at = (value: DateInput) => {
    const date = toDate(value);
    return date ? clamp01((date.getTime() - from) / (to - from)) : null;
  };
  const positioned = (list: readonly TimelineTick[]) =>
    list
      .map((tick) => ({ ...tick, position: at(tick.at) }))
      .filter((tick): tick is TimelineTick & { position: number } => tick.position !== null);
  const visibleMarkers = positioned(markers);
  const axis = placeAxisLabels(positioned(ticks ?? timeAxisTicks(from, to)), visibleMarkers);
  const rows = Math.max(1, ...axis.map((tick) => (tick.row ?? 0) + 1));

  return (
    <div aria-label={label} className={cn("min-w-0", className)} role="group">
      <ul className="grid grid-cols-[minmax(0,max-content)_minmax(120px,1fr)_max-content] items-center gap-x-3 gap-y-1.5 text-[13px] leading-5">
        <li aria-hidden="true" className="col-span-3 grid grid-cols-subgrid">
          <span />
          <span className="relative" style={{ height: rows * 20 }}>
            {axis.map((tick) => (
              <span
                className={cn(
                  "type-annotation absolute top-0 whitespace-nowrap border-border-strong text-muted tabular-nums",
                  tick.align === "end" ? "-translate-x-full border-r pr-1.5" : "border-l pl-1.5",
                  tick.minor && "max-sm:hidden",
                )}
                key={`${tick.position}-${tick.label}-${tick.row ?? 0}`}
                style={{ left: pct(tick.position), top: (tick.row ?? 0) * 20 }}
              >
                {tick.label}
              </span>
            ))}
          </span>
          <span />
        </li>
        {lanes.map((lane) => (
          <li className="col-span-3 grid grid-cols-subgrid items-center" key={lane.key}>
            <span className="min-w-0">
              {lane.href ? (
                <Link
                  className="text-foreground underline decoration-border-strong underline-offset-4 hover:text-accent"
                  href={lane.href}
                >
                  {lane.label}
                </Link>
              ) : (
                <span className="text-foreground">{lane.label}</span>
              )}
              {lane.sublabel ? (
                <span className="ml-1.5 text-xs text-muted">{lane.sublabel}</span>
              ) : null}
            </span>
            {lane.heat ? (
              <HeatStrip
                cells={lane.heat}
                label={typeof lane.label === "string" ? lane.label : "Density"}
                size="fill"
              />
            ) : (
              <span className="relative block h-4 rounded-[3px] bg-control-muted">
                {(lane.spans ?? []).map((span, index) => {
                  // In-flight runs pass `end: null` from the database; treat it like a missing end.
                  const open = span.end === undefined || span.end === null;
                  const startMs = toDate(span.start)?.getTime() ?? null;
                  const endMs = open ? to : (toDate(span.end)?.getTime() ?? null);
                  if (startMs === null || endMs === null) return null;
                  const visibleFrom = Math.max(startMs, from);
                  const visibleTo = Math.min(endMs, to);
                  // Clip to the window, and drop spans wholly outside it instead of
                  // drawing a 3px sliver at the edge. An instant inside the window stays.
                  if (visibleTo < visibleFrom || (visibleTo === visibleFrom && endMs > startMs)) {
                    return null;
                  }
                  const left = (visibleFrom - from) / (to - from);
                  const right = (visibleTo - from) / (to - from);
                  const title = `${span.label}: ${formatUtcTime(span.start, { seconds: true })} to ${
                    open ? "now" : formatUtcTime(span.end, { seconds: true })
                  } UTC`;
                  return (
                    <i
                      className="absolute inset-y-0 min-w-[3px] rounded-[3px]"
                      key={index}
                      style={{
                        background: toneFill[span.tone ?? "accent"],
                        left: pct(left),
                        width: pct(right - left),
                      }}
                      title={title}
                    >
                      <span className="sr-only">{title}</span>
                    </i>
                  );
                })}
              </span>
            )}
            <span className="whitespace-nowrap text-right tabular-nums text-muted">
              {lane.value}
            </span>
          </li>
        ))}
      </ul>
      {visibleMarkers.length > 0 ? (
        // The axis row is decorative, but its markers are events ("Release #9"): list them in words.
        <ul aria-label={`Marked times on ${label}`} className="sr-only">
          {visibleMarkers.map((marker, index) => (
            <li key={index}>
              {marker.label}, {formatUtcDateTime(marker.at)}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

import Link from "next/link";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";
import { Tooltip } from "@/components/ui/tooltip";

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
  /** Muted text under the label: "#318 · build · attempt 1". */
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

type PositionedTick = TimelineTick & { position: number };

type PlacedTick = PositionedTick & {
  align: "center" | "end" | "start";
  hideClass?: string;
  minor: boolean;
  /**
   * Label row, 0 at the top. Markers that would overlap (two events at the
   * same time) move down a row instead of printing on top of each other.
   */
  row: number;
};

// Match the minimum grid track and spell out each query for Tailwind's scanner.
const MIN_TRACK_PX = 120;
const TICK_WIDTHS = [
  [MIN_TRACK_PX, undefined],
  [160, "@max-[160px]:hidden"],
  [200, "@max-[200px]:hidden"],
  [240, "@max-[240px]:hidden"],
  [280, "@max-[280px]:hidden"],
  [320, "@max-[320px]:hidden"],
  [360, "@max-[360px]:hidden"],
  [420, "@max-[420px]:hidden"],
  [480, "@max-[480px]:hidden"],
  [560, "@max-[560px]:hidden"],
  [640, "@max-[640px]:hidden"],
] as const;
const LABEL_GAP_PX = 14;

/**
 * Markers reserve space at the minimum track width, stacking when necessary.
 * Ticks join row zero as the track widens, favoring every other tick first.
 * Once two labels fit, their clearance only grows with the track width.
 */
export function placeAxisLabels(
  ticks: readonly PositionedTick[],
  markers: readonly PositionedTick[],
): PlacedTick[] {
  const place = (tick: PositionedTick, minor: boolean) => {
    const width = Math.max(28, tick.label.length * 7);
    const { position } = tick;
    const reference = minor ? 240 : MIN_TRACK_PX;
    // If centering wouldn't fit, hang the label toward the roomier edge.
    const align: PlacedTick["align"] =
      position < 1 / 3 && position * reference < width / 2
        ? "start"
        : position > 2 / 3 && (1 - position) * reference < width / 2
          ? "end"
          : "center";
    return {
      ...tick,
      align,
      minor,
      left: align === "start" ? 0 : align === "end" ? width : width / 2,
      right: align === "end" ? 0 : align === "start" ? width : width / 2,
    };
  };
  type Label = ReturnType<typeof place>;
  type Placed = Label & { row: number; hideClass?: string };
  const clear = (a: Label, b: Label, width: number) => {
    const [first, second] = a.position <= b.position ? [a, b] : [b, a];
    return (second.position - first.position) * width >= first.right + second.left + LABEL_GAP_PX;
  };
  const kept: Placed[] = [];
  for (const marker of markers.map((marker) => place(marker, false))) {
    let row = 0;
    while (kept.some((other) => other.row === row && !clear(marker, other, MIN_TRACK_PX))) row += 1;
    kept.push({ ...marker, row });
  }

  const ordered = ticks.map((tick) => place(tick, true)).sort((a, b) => a.position - b.position);
  const remaining = new Set([
    ...ordered.filter((_, i) => i % 2 === 0),
    ...ordered.filter((_, i) => i % 2 === 1),
  ]);
  for (const [width, hideClass] of TICK_WIDTHS) {
    for (const tick of remaining) {
      if (
        tick.position * width >= tick.left &&
        (1 - tick.position) * width >= tick.right &&
        kept.every((other) => other.row !== 0 || clear(tick, other, width))
      ) {
        kept.push({ ...tick, row: 0, hideClass });
        remaining.delete(tick);
      }
    }
  }
  return kept
    .sort((a, b) => a.row - b.row || a.position - b.position)
    .map(({ align, at, hideClass, label, minor, position, row }) => ({
      align,
      at,
      hideClass,
      label,
      minor,
      position,
      row,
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
      .filter((tick): tick is PositionedTick => tick.position !== null);
  const visibleMarkers = positioned(markers);
  const axis = placeAxisLabels(positioned(ticks ?? timeAxisTicks(from, to)), visibleMarkers);
  const rows = Math.max(1, ...axis.map((tick) => tick.row + 1));
  const guides = axis.filter((tick) => tick.position > 0 && tick.position < 1);

  return (
    <div aria-label={label} className={cn("min-w-0", className)} role="group">
      {/* The extra 1.25rem covers the parent sheet's insets when reserving 44% for the ruler. */}
      <ul className="grid grid-cols-[minmax(0,max-content)_minmax(120px,1fr)_max-content] items-center gap-x-3 gap-y-1.5 text-[13px] leading-5 md:grid-cols-[minmax(0,max-content)_minmax(max(120px,calc(44%_+_1.25rem)),1fr)_max-content]">
        <li aria-hidden="true" className="col-span-3 grid grid-cols-subgrid pb-1.5">
          <span />
          <span
            className="@container relative border-b border-border"
            style={{ height: rows * 20 }}
          >
            {axis.map((tick) => {
              const room =
                tick.align === "start"
                  ? 1 - tick.position
                  : tick.align === "end"
                    ? tick.position
                    : 2 * Math.min(tick.position, 1 - tick.position);
              return (
                <span
                  className={cn("absolute inset-y-0", tick.hideClass)}
                  key={`${tick.position}-${tick.row}`}
                  style={{ left: pct(tick.position) }}
                >
                  <Tooltip content={tick.label} disabled={tick.minor}>
                    <span
                      className={cn(
                        "type-annotation absolute left-0 w-max truncate tabular-nums",
                        tick.minor ? "text-muted" : "font-medium text-foreground",
                        tick.align === "end" && "-translate-x-full",
                        tick.align === "center" && "-translate-x-1/2",
                      )}
                      style={{ maxWidth: `${room * 100}cqw`, top: tick.row * 20 }}
                    >
                      {tick.label}
                    </span>
                  </Tooltip>
                  <span
                    className={cn(
                      "absolute top-full h-1.5 w-px",
                      tick.position === 1 && "-translate-x-full",
                      tick.minor ? "bg-viz-axis" : "bg-foreground/60",
                    )}
                  />
                </span>
              );
            })}
          </span>
          <span />
        </li>
        {lanes.map((lane) => {
          const title = typeof lane.label === "string" ? lane.label : undefined;
          return (
            <li className="col-span-3 grid grid-cols-subgrid items-center" key={lane.key}>
              <span className="min-w-0">
                {lane.href ? (
                  <Tooltip content={title} disabled={!title}>
                    <Link
                      className="block truncate text-foreground hover:text-accent"
                      href={lane.href}
                    >
                      {lane.label}
                    </Link>
                  </Tooltip>
                ) : (
                  <Tooltip content={title} disabled={!title}>
                    <span className="block truncate text-foreground">{lane.label}</span>
                  </Tooltip>
                )}
                {lane.sublabel ? (
                  <span className="block truncate text-xs text-muted">{lane.sublabel}</span>
                ) : null}
              </span>
              {lane.heat ? (
                <HeatStrip
                  cells={lane.heat}
                  label={typeof lane.label === "string" ? lane.label : "Density"}
                  size="fill"
                />
              ) : (
                <span className="@container relative block h-4 rounded-content bg-control-muted">
                  {guides.map((tick) => (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "pointer-events-none absolute inset-y-0 w-px",
                        tick.minor ? "bg-viz-axis/50" : "bg-foreground/20",
                        tick.hideClass,
                      )}
                      key={`${tick.position}-${tick.row}`}
                      style={{ left: pct(tick.position) }}
                    />
                  ))}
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
                      <Tooltip content={title} key={index}>
                        <i
                          className="absolute inset-y-0 z-[1] min-w-[3px] rounded-content"
                          style={{
                            background: toneFill[span.tone ?? "accent"],
                            left: pct(left),
                            width: pct(right - left),
                          }}
                        >
                          <span className="sr-only">{title}</span>
                        </i>
                      </Tooltip>
                    );
                  })}
                </span>
              )}
              <span className="whitespace-nowrap text-right tabular-nums text-muted">
                {lane.value}
              </span>
            </li>
          );
        })}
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

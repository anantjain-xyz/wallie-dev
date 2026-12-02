import Link from "next/link";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { formatUtcDay, formatUtcTime, toDate, type DateInput } from "./format";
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
  /** Missing end: the span runs to the end of the axis (still in progress). */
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
  const span = endMs - startMs;
  const interval =
    TICK_INTERVALS.find((candidate) => span / candidate <= max) ??
    TICK_INTERVALS[TICK_INTERVALS.length - 1]!;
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
};

/**
 * Places axis labels so they do not overlap: markers always show; a round tick
 * is dropped when its label would collide with a kept one. Labels near the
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
  const kept = markers.map((marker) => place(marker, false));
  for (const tick of ticks.map((tick) => place(tick, markers.length > 0))) {
    if (kept.every((other) => tick.to <= other.from || tick.from >= other.to)) kept.push(tick);
  }
  return kept
    .sort((a, b) => a.position - b.position)
    .map((tick) => ({
      align: tick.align,
      at: tick.at,
      label: tick.label,
      minor: tick.minor,
      position: tick.position,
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
  const axis = placeAxisLabels(positioned(ticks ?? timeAxisTicks(from, to)), positioned(markers));

  return (
    <div aria-label={label} className={cn("min-w-0", className)} role="group">
      <ul className="grid grid-cols-[minmax(0,max-content)_minmax(120px,1fr)_max-content] items-center gap-x-3 gap-y-1.5 text-[13px] leading-5">
        <li aria-hidden="true" className="col-span-3 grid grid-cols-subgrid">
          <span />
          <span className="relative h-5">
            {axis.map((tick) => (
              <span
                className={cn(
                  "type-annotation absolute top-0 whitespace-nowrap border-border-strong text-muted tabular-nums",
                  tick.align === "end" ? "-translate-x-full border-r pr-1.5" : "border-l pl-1.5",
                  tick.minor && "max-sm:hidden",
                )}
                key={`${tick.position}-${tick.label}`}
                style={{ left: pct(tick.position) }}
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
                  const left = at(span.start);
                  const right = span.end === undefined ? 1 : at(span.end);
                  if (left === null || right === null) return null;
                  const title = `${span.label}: ${formatUtcTime(span.start, { seconds: true })} to ${
                    span.end === undefined ? "now" : formatUtcTime(span.end, { seconds: true })
                  } UTC`;
                  return (
                    <i
                      className="absolute inset-y-0 min-w-[3px] rounded-[3px]"
                      key={index}
                      style={{
                        background: toneFill[span.tone ?? "accent"],
                        left: pct(left),
                        width: pct(Math.max(0, right - left)),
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
    </div>
  );
}

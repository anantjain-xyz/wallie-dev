import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";

import {
  formatCount,
  formatValue,
  isAvailable,
  UNAVAILABLE,
  type Measure,
  type ValueFormat,
} from "./format";
import { clamp01, pct, seriesColor, type SeriesColor } from "./scale";
import { Tooltip } from "@/components/ui/tooltip";

/*
 * Small server-rendered data marks for sheets and table cells. Each carries its
 * own accessible text; colour is never the only signal.
 */

/** Colour for a single-hue mark: the first series slot or a status. */
export type MarkTone = "accent" | "bad" | "good" | "muted" | "warn";

export function markColor(tone: MarkTone | SeriesColor = "accent"): string {
  if (tone === "accent") return "var(--viz-1)";
  return seriesColor(tone, 0);
}

function soft(color: string, amount = 16) {
  return `color-mix(in srgb, ${color} ${amount}%, var(--surface-sheet))`;
}

function Unavailable({ className }: { className?: string }) {
  return <span className={cn("text-[13px] text-muted", className)}>{UNAVAILABLE}</span>;
}

/* ----------------------------------------------------------------- meter */

export type MeterProps = {
  /** Names the measure for screen readers: "Repair attempts used". */
  label: string;
  value: Measure;
  /** The limit or whole. A missing or non-positive limit renders "unavailable". */
  max: Measure;
  /** A goal tick on the track. */
  target?: number;
  tone?: MarkTone;
  /** Spoken value; defaults to "3 of 20". */
  valueText?: string;
  size?: "default" | "thin";
  className?: string;
};

/** A ratio against a limit: "11 of 20 sessions", "62% of the budget". */
export function Meter({
  className,
  label,
  max,
  size = "default",
  target,
  tone = "accent",
  value,
  valueText,
}: MeterProps) {
  if (!isAvailable(value) || !isAvailable(max) || max <= 0)
    return <Unavailable className={className} />;
  const color = markColor(tone);
  const fraction = clamp01(value / max);
  return (
    <span
      aria-label={label}
      aria-valuemax={max}
      aria-valuemin={0}
      aria-valuenow={Math.min(Math.max(value, 0), max)}
      aria-valuetext={valueText ?? `${formatCount(value)} of ${formatCount(max)}`}
      className={cn(
        "relative block min-w-[60px] rounded-full",
        size === "thin" ? "h-1" : "h-2",
        className,
      )}
      role="meter"
      style={{ background: soft(color, tone === "accent" ? 16 : 20) }}
    >
      <span
        className="absolute inset-y-0 left-0 rounded-full"
        style={{ background: color, width: pct(fraction) }}
      />
      {target !== undefined ? (
        <span
          aria-hidden="true"
          className="absolute -top-[3px] -bottom-[3px] z-[1] w-0.5 -translate-x-1/2 rounded-content bg-foreground"
          style={{ left: pct(clamp01(target / max)) }}
        />
      ) : null}
    </span>
  );
}

/* ----------------------------------------------------------- segment bar */

export type Segment = {
  label: string;
  value: Measure;
  color?: SeriesColor;
};

export type SegmentBarProps = {
  /** Names the whole for screen readers: "Merged PRs by outcome". */
  label: string;
  segments: readonly Segment[];
  /** A limit the parts fill toward; the rest shows as an empty track. */
  total?: Measure;
  format?: ValueFormat;
  /** `thin` (8px) for parts of a whole; `tall` (28px) prints labels inside. */
  size?: "tall" | "thin";
  className?: string;
};

/** Parts of one whole in one bar, or parts of a limit with `total`. */
export function SegmentBar({
  className,
  format = "int",
  label,
  segments,
  size = "thin",
  total,
}: SegmentBarProps) {
  const live = segments
    .map((segment, index) => ({ ...segment, index }))
    .filter(
      (segment): segment is Segment & { index: number; value: number } =>
        isAvailable(segment.value) && segment.value > 0,
    );
  const sum = live.reduce((acc, segment) => acc + segment.value, 0);
  const remaining = isAvailable(total) ? Math.max(0, total - sum) : 0;
  // Grow factors that sum below 1 leave part of a flex track empty, so a
  // fractional total (0.5 hours) would not fill the bar. Weigh in percent of the whole.
  const whole = sum + remaining;
  const weight = (value: number): CSSProperties => ({
    flexBasis: 0,
    flexGrow: Number(((value / whole) * 100).toFixed(4)),
    flexShrink: 0,
  });
  const spoken = [
    ...segments.map((segment) => `${segment.label} ${formatValue(segment.value, format)}`),
    ...(isAvailable(total)
      ? [`${formatValue(remaining, format)} left of ${formatValue(total, format)}`]
      : []),
  ].join(", ");
  const tall = size === "tall";
  return (
    <div
      aria-label={`${label}: ${spoken}`}
      className={cn(
        "flex min-w-0 gap-0.5",
        tall ? "h-7" : "h-2 overflow-hidden rounded-full",
        className,
      )}
      role="img"
    >
      {live.map((segment) => {
        const color = seriesColor(segment.color, segment.index);
        const text = `${formatValue(segment.value, format)} ${segment.label}`;
        return (
          <Tooltip content={text} key={segment.index}>
            <span
              className={cn(
                "min-w-0.5",
                tall &&
                  "overflow-hidden whitespace-nowrap rounded-content px-2 text-xs font-semibold leading-7",
                // White reads only on the light theme's indigo; black on every other fill.
                tall &&
                  (segment.color === "muted"
                    ? "text-foreground"
                    : color === "var(--viz-1)"
                      ? "text-white dark:text-black"
                      : "text-black"),
              )}
              style={{ background: color, ...weight(segment.value) }}
            >
              {tall ? text : null}
            </span>
          </Tooltip>
        );
      })}
      {remaining > 0 ? (
        <span
          className={cn("min-w-0.5 bg-control-muted", tall && "rounded-content")}
          style={weight(remaining)}
        />
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------ step track */

export type StepTrackState = "current" | "done" | "failed" | "upcoming";

const stepColors: Record<StepTrackState, string> = {
  current: "var(--viz-1)",
  done: "var(--viz-good)",
  failed: "var(--viz-bad)",
  upcoming: "var(--control-muted)",
};

const stepWords: Record<StepTrackState, string> = {
  current: "current",
  done: "done",
  failed: "failed",
  upcoming: "not reached",
};

/** A compact row of equal steps for a table cell, e.g. "4 of 5 · Adoption". */
export function StepTrack({
  caption,
  className,
  label = "Progress",
  steps,
}: {
  caption?: ReactNode;
  className?: string;
  label?: string;
  steps: readonly { label: string; state: StepTrackState }[];
}) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <div
        aria-label={`${label}: ${steps.map((step) => `${step.label} ${stepWords[step.state]}`).join(", ")}`}
        className="flex h-1.5 w-[120px] max-w-full gap-0.5"
        role="img"
      >
        {steps.map((step, index) => (
          <span
            className="flex-1 rounded-content"
            key={index}
            style={{ background: stepColors[step.state] }}
          />
        ))}
      </div>
      {caption ? <p className="type-label font-normal text-muted">{caption}</p> : null}
    </div>
  );
}

/* ----------------------------------------------------------- ranked bars */

export type RankedBarRow = {
  /** Stable React key; defaults to the row index. */
  key?: string;
  label: ReactNode;
  /** Muted second line under the label. */
  sublabel?: ReactNode;
  /** Makes the label a link (to the filtered evidence). */
  href?: string;
  value: Measure;
  /** Previous-period value, drawn as a tick on the bar. */
  previous?: Measure;
  /** Share of the whole, as a 0..1 ratio, printed small after the value. */
  share?: Measure;
  /** Small muted text after the value: "of 58 · 19%", "13 not merged yet". */
  note?: ReactNode;
  tone?: MarkTone | SeriesColor;
  /** Extra cells after the value; pair with `columns`. */
  cells?: readonly ReactNode[];
};

export type RankedBarsProps = {
  /** Table caption for screen readers: "Failed runs by stage". */
  label: string;
  rows: readonly RankedBarRow[];
  format?: ValueFormat;
  /** Scale maximum. Default: the largest value or previous value. */
  max?: number;
  tone?: MarkTone | SeriesColor;
  /** Show the header row. Headers are always present for screen readers. */
  showHeader?: boolean;
  nameHeader?: string;
  barHeader?: string;
  valueHeader?: string;
  /** Headers for `cells`, in order. */
  columns?: readonly { label: string; numeric?: boolean }[];
  className?: string;
};

/**
 * Horizontal bars ranked by size, first row first to fix. Rendered as a table
 * (name, bar, value, extra cells) so each number stays with its label.
 *
 * Put it in a scroller, or in an `@container` where long names wrap once the
 * container is narrow, so the values stay in view.
 */
export function RankedBars({
  barHeader = "Share",
  className,
  columns = [],
  format = "int",
  label,
  max,
  nameHeader = "Name",
  rows,
  showHeader = false,
  tone = "accent",
  valueHeader = "Value",
}: RankedBarsProps) {
  const scaleMax =
    max ?? Math.max(0, ...rows.flatMap((row) => [row.value, row.previous]).filter(isAvailable));
  const width = (value: number) => (scaleMax > 0 ? clamp01(value / scaleMax) : 0);
  const head = showHeader
    ? "border-b border-border type-label font-semibold uppercase tracking-[0.06em] text-muted"
    : "sr-only";
  // 9.5rem holds the shortest bar, the value and its note.
  const nameClass =
    "block truncate text-foreground @max-[27rem]:w-max @max-[27rem]:max-w-[min(15rem,100cqw-9.5rem)] @max-[27rem]:whitespace-normal @max-[27rem]:wrap-anywhere";
  return (
    // Positioned, so screen-reader-only text stays inside a scrolling wrapper.
    <table className={cn("relative w-full border-collapse text-[13px] leading-5", className)}>
      <caption className="sr-only">{label}</caption>
      <thead className={showHeader ? undefined : "sr-only"}>
        <tr>
          <th className={cn(head, "pb-2 pr-3 text-left")} scope="col">
            {nameHeader}
          </th>
          <th className={cn(head, "pb-2 pr-3 text-left")} scope="col">
            {barHeader}
          </th>
          <th className={cn(head, "pb-2 text-right")} scope="col">
            {valueHeader}
          </th>
          {columns.map((column) => (
            <th
              className={cn(head, "pb-2 pl-4", column.numeric ? "text-right" : "text-left")}
              key={column.label}
              scope="col"
            >
              {column.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => {
          const available = isAvailable(row.value);
          const color = markColor(row.tone ?? tone);
          return (
            <tr key={row.key ?? index}>
              <th className="max-w-64 py-1 pr-3 text-left align-middle font-normal" scope="row">
                {row.href ? (
                  <Link className={cn(nameClass, "hover:text-accent")} href={row.href}>
                    {row.label}
                  </Link>
                ) : (
                  <span className={nameClass}>{row.label}</span>
                )}
                {row.sublabel ? (
                  <span className="block text-xs text-muted">{row.sublabel}</span>
                ) : null}
              </th>
              <td
                aria-hidden="true"
                className="w-full min-w-20 py-1 pr-3 align-middle @max-[27rem]:min-w-9"
              >
                <span className="relative block h-3.5">
                  {available ? (
                    <span
                      className="absolute inset-y-0 left-0 min-w-0.5 rounded-r-content"
                      style={{ background: color, width: pct(width(row.value as number)) }}
                    />
                  ) : null}
                  {isAvailable(row.previous) ? (
                    <span
                      className="absolute -top-[3px] -bottom-[3px] w-0.5 rounded-content bg-foreground"
                      style={{ left: `calc(${pct(width(row.previous))} - 1px)` }}
                    />
                  ) : null}
                </span>
              </td>
              {/* Phones may wrap the share and note under the value instead of widening the row. */}
              <td className="whitespace-nowrap py-1 text-right align-middle tabular-nums max-sm:whitespace-normal">
                <span className={cn("font-semibold", !available && "font-normal text-muted")}>
                  {formatValue(row.value, format)}
                </span>
                {isAvailable(row.share) ? (
                  <small className="ml-1 whitespace-nowrap text-xs font-normal text-muted">
                    {formatValue(row.share, "pct")}
                  </small>
                ) : null}
                {row.note ? (
                  <small className="ml-1.5 whitespace-nowrap text-xs font-normal text-muted">
                    {row.note}
                  </small>
                ) : null}
                {row.previous !== undefined ? (
                  <span className="sr-only">
                    , previous period {formatValue(row.previous, format)}
                  </span>
                ) : null}
              </td>
              {(row.cells ?? []).map((cell, cellIndex) => (
                <td
                  className={cn(
                    "py-1 pl-4 align-middle",
                    columns[cellIndex]?.numeric && "whitespace-nowrap text-right tabular-nums",
                  )}
                  key={cellIndex}
                >
                  {cell}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/* -------------------------------------------------------------- dumbbell */

export type Better = "higher" | "lower" | "neither";

/** Whether moving from `before` to `after` is better, worse or unchanged. */
export function changeSentiment(before: number, after: number, better: Better) {
  if (after === before || better === "neither") return "neutral" as const;
  return after > before === (better === "higher") ? ("good" as const) : ("bad" as const);
}

export type DumbbellProps = {
  /** Names the measure: "Approval rate, baseline to adopted". */
  label: string;
  before: Measure;
  after: Measure;
  /** Scale bounds; default 0..1 for ratios. */
  min?: number;
  max?: number;
  better: Better;
  format?: ValueFormat;
  className?: string;
};

/**
 * Before → after on one scale: gray dot is before, the coloured dot is after,
 * green when the change is the good direction, red when it is not.
 */
export function Dumbbell({
  after,
  before,
  better,
  className,
  format = "pct",
  label,
  max = 1,
  min = 0,
}: DumbbellProps) {
  if (!isAvailable(before) || !isAvailable(after)) return <Unavailable className={className} />;
  const sentiment = changeSentiment(before, after, better);
  const color =
    sentiment === "good"
      ? "var(--viz-good)"
      : sentiment === "bad"
        ? "var(--viz-bad)"
        : "var(--viz-1)";
  const a = clamp01((before - min) / (max - min || 1));
  const b = clamp01((after - min) / (max - min || 1));
  const word =
    sentiment === "good" ? "better" : sentiment === "bad" ? "worse" : "no better or worse";
  return (
    <span
      aria-label={`${label}: ${formatValue(before, format)} to ${formatValue(after, format)}, ${word}`}
      className={cn("relative block h-3 min-w-[120px]", className)}
      role="img"
    >
      <span className="absolute inset-x-0 top-[5.5px] h-px bg-viz-grid" />
      <span
        className="absolute top-1 h-1"
        style={{
          background: soft(color, 45),
          left: pct(Math.min(a, b)),
          width: pct(Math.abs(b - a)),
        }}
      />
      <span
        className="absolute top-px z-[1] -ml-[5px] h-2.5 w-2.5 rounded-full bg-viz-muted shadow-[0_0_0_2px_var(--surface-sheet)]"
        style={{ left: pct(a) }}
      />
      <span
        className="absolute top-px z-[1] -ml-[5px] h-2.5 w-2.5 rounded-full shadow-[0_0_0_2px_var(--surface-sheet)]"
        style={{ background: color, left: pct(b) }}
      />
    </span>
  );
}

/* ------------------------------------------------------------ range mark */

export type RangeMarkProps = {
  label: string;
  /** The point estimate (pass rate over all trials). */
  value: Measure;
  /** Lowest and highest repeat. */
  low: Measure;
  high: Measure;
  min?: number;
  max?: number;
  /** A floor or target drawn as a dashed tick. */
  reference?: number;
  format?: ValueFormat;
  tone?: MarkTone;
  className?: string;
};

/** A value with its spread (lowest to highest repeat) and an optional floor tick. */
export function RangeMark({
  className,
  format = "pct",
  high,
  label,
  low,
  max = 1,
  min = 0,
  reference,
  tone = "accent",
  value,
}: RangeMarkProps) {
  if (!isAvailable(value)) return <Unavailable className={className} />;
  const at = (v: number) => clamp01((v - min) / (max - min || 1));
  const color = markColor(tone);
  const hasRange = isAvailable(low) && isAvailable(high);
  return (
    <span
      aria-label={`${label}: ${formatValue(value, format)}${
        hasRange ? `, range ${formatValue(low, format)} to ${formatValue(high, format)}` : ""
      }${reference !== undefined ? `, reference ${formatValue(reference, format)}` : ""}`}
      className={cn("relative block h-3.5 min-w-[120px]", className)}
      role="img"
    >
      <span className="absolute inset-x-0 top-[6.5px] h-px bg-viz-grid" />
      {reference !== undefined ? (
        <span
          className="absolute -top-0.5 -bottom-0.5 border-l border-dashed border-foreground/60"
          style={{ left: pct(at(reference)) }}
        />
      ) : null}
      {hasRange ? (
        <span
          className="absolute top-[3.5px] h-[7px] rounded-full"
          style={{
            background: soft(color, 40),
            left: pct(at(Math.min(low, high))),
            width: pct(Math.abs(at(high) - at(low))),
          }}
        />
      ) : null}
      <span
        className="absolute top-[2px] z-[1] -ml-[5px] h-2.5 w-2.5 rounded-full shadow-[0_0_0_2px_var(--surface-sheet)]"
        style={{ background: color, left: pct(at(value)) }}
      />
    </span>
  );
}

/* ------------------------------------------------------------ heat strip */

export type HeatCell = { label: string; value: Measure };

/** Level 0 (nothing) to 5 (the maximum) on the sequential ramp. */
export function heatLevel(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.min(5, Math.max(1, Math.ceil((value / max) * 5)));
}

export type HeatStripProps = {
  /** Names the series: "Failed runs per day, last 14 days". */
  label: string;
  cells: readonly HeatCell[];
  /** Ramp maximum; default the largest value. */
  max?: number;
  format?: ValueFormat;
  /** `sm`: 8px squares for a table cell. `md`: squares that fill `columns`. `fill`: one row stretched to its container. */
  size?: "fill" | "md" | "sm";
  /** Columns per row for `md` (7 for a week, 14 for two weeks). */
  columns?: number;
  className?: string;
};

/** Density over time on the sequential ramp; unavailable cells are outlined, not empty. */
export function HeatStrip({
  cells,
  className,
  columns,
  format = "int",
  label,
  max,
  size = "sm",
}: HeatStripProps) {
  const values = cells.map((cell) => cell.value).filter(isAvailable);
  // The spoken peak is the highest observed cell; `max` only sets the colour ramp.
  const peak = Math.max(0, ...values);
  const top = max ?? peak;
  const peakIndex = cells.findIndex(
    (cell) => isAvailable(cell.value) && cell.value === peak && peak > 0,
  );
  const missing = cells.length - values.length;
  const summary = [
    `${cells.length} cells`,
    peakIndex >= 0
      ? `highest ${formatValue(peak, format)} on ${cells[peakIndex]!.label}`
      : "none above zero",
    ...(missing > 0 ? [`${missing} unavailable`] : []),
  ].join(", ");
  return (
    <>
      <div
        aria-label={`${label}: ${summary}`}
        className={cn(
          size === "sm" && "inline-flex gap-0.5",
          size === "md" && "grid gap-0.5",
          size === "fill" && "flex h-4 gap-0.5",
          className,
        )}
        role="img"
        style={
          size === "md"
            ? ({ gridTemplateColumns: `repeat(${columns ?? 7}, minmax(0, 1fr))` } as CSSProperties)
            : undefined
        }
      >
        {cells.map((cell, index) => {
          const available = isAvailable(cell.value);
          const level = available ? heatLevel(cell.value as number, top) : 0;
          return (
            <Tooltip content={`${cell.label}: ${formatValue(cell.value, format)}`} key={index}>
              <i
                className={cn(
                  "block rounded-[3px]",
                  size === "sm" && "h-2 w-2",
                  size === "md" && "aspect-square max-h-[22px]",
                  size === "fill" && "flex-1",
                  !available && "border border-dashed border-border-strong",
                )}
                style={{
                  background: !available
                    ? "transparent"
                    : level === 0
                      ? "var(--control-muted)"
                      : `var(--viz-seq-${level})`,
                }}
              />
            </Tooltip>
          );
        })}
      </div>
      {cells.length > 0 ? (
        // The image is named by its summary; each reading the tooltips show is
        // listed here too. sr-only is absolutely positioned, so it takes no grid
        // or flex slot next to the strip.
        <ul aria-label={`${label}, each value`} className="sr-only">
          {cells.map((cell, index) => (
            <li key={index}>
              {cell.label}: {formatValue(cell.value, format)}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

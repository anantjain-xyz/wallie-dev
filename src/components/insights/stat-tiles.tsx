import Link from "next/link";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import {
  formatPercent,
  formatPoints,
  formatValue,
  isAvailable,
  type Measure,
  type ValueFormat,
} from "./format";
import {
  changeSentiment,
  markColor,
  Meter,
  type Better,
  type MarkTone,
  type MeterProps,
} from "./marks";

/* ----------------------------------------------------------------- delta */

export type DeltaDirection = "down" | "flat" | "up";
export type DeltaSentiment = "bad" | "good" | "neutral";

export type DeltaProps = {
  /** The magnitude, already formatted, without a sign: "9", "5h", "2.8 pts". */
  text: string;
  direction: DeltaDirection;
  /** Whether this direction is good. Default neutral (muted). */
  sentiment?: DeltaSentiment;
  /** Names the comparison: "vs previous 30 days (37)". Required by the design rules. */
  versus?: ReactNode;
  className?: string;
  /** Extra classes for the comparison text. */
  versusClassName?: string;
};

const arrows: Record<DeltaDirection, string> = { down: "↓", flat: "→", up: "↑" };
const directionWords: Record<DeltaDirection, string> = {
  down: "Down",
  flat: "No change,",
  up: "Up",
};
const sentimentWords: Record<DeltaSentiment, string> = {
  bad: ", worse",
  good: ", better",
  neutral: "",
};

/** A change: arrow, magnitude, whether it is good, and what it compares against. */
export function Delta({
  className,
  direction,
  sentiment = "neutral",
  text,
  versus,
  versusClassName,
}: DeltaProps) {
  return (
    <span className={cn("inline-flex flex-wrap items-baseline gap-x-2", className)}>
      <span
        className={cn(
          "inline-flex items-baseline gap-[3px] text-xs font-semibold tabular-nums",
          sentiment === "good" && "text-success",
          sentiment === "bad" && "text-danger",
          sentiment === "neutral" && "text-muted",
        )}
      >
        <span aria-hidden="true" className="font-normal">
          {arrows[direction]}
        </span>
        <span className="sr-only">{directionWords[direction]} </span>
        {text}
        <span className="sr-only">{sentimentWords[sentiment]}</span>
      </span>
      {/* Keeps the comparison a separate word in accessible names. */}{" "}
      {versus ? <span className={cn("text-xs text-muted", versusClassName)}>{versus}</span> : null}
    </span>
  );
}

/**
 * Compares two measurements. Returns `null` when either is unavailable, so a
 * delta is never computed against an unknown. `mode`:
 * - `difference` (default): the absolute change in `format`;
 * - `relative`: the change as a share of `previous` (null when previous is 0);
 * - `points`: for ratios, the change in percentage points.
 */
export function compareMeasures(
  current: Measure,
  previous: Measure,
  {
    better,
    format = "int",
    mode = "difference",
  }: { better: Better; format?: ValueFormat; mode?: "difference" | "points" | "relative" },
): Omit<DeltaProps, "versus"> | null {
  if (!isAvailable(current) || !isAvailable(previous)) return null;
  const change = current - previous;
  const direction: DeltaDirection = change > 0 ? "up" : change < 0 ? "down" : "flat";
  const sentiment = changeSentiment(previous, current, better);
  let text: string;
  if (mode === "relative") {
    if (previous === 0) return null;
    text = formatPercent(Math.abs(change / previous));
  } else if (mode === "points") {
    text = formatPoints(Math.abs(change));
  } else {
    text = formatValue(Math.abs(change), format);
  }
  return { direction, sentiment, text };
}

/* ------------------------------------------------------------- sparkline */

export type SparklineProps = {
  values: readonly Measure[];
  /** Colour of the end dot. The line itself stays muted. */
  tone?: MarkTone;
  width?: number;
  height?: number;
  /** Start the scale at zero (default). `false` fits the scale to the values. */
  zeroBased?: boolean;
  /** Give it a name only when no nearby number says the same thing. */
  label?: string;
  className?: string;
};

/** A small trend line with its latest point marked. Decorative unless `label` is set. */
export function Sparkline({
  className,
  height = 24,
  label,
  tone = "accent",
  values,
  width = 96,
  zeroBased = true,
}: SparklineProps) {
  const available = values.filter(isAvailable);
  if (available.length < 2) return null;
  // Zero-based means the domain includes zero at either end, so an all-negative
  // series sits below a zero top instead of stretching to the full height.
  const max = zeroBased ? Math.max(0, ...available) : Math.max(...available);
  const min = zeroBased ? Math.min(0, ...available) : Math.min(...available);
  const x = (index: number) => 3 + ((width - 6) * index) / Math.max(1, values.length - 1);
  const y = (value: number) => height - 3 - ((height - 6) * (value - min)) / (max - min || 1);
  let d = "";
  let pen = false;
  let last = -1;
  values.forEach((value, index) => {
    if (!isAvailable(value)) {
      pen = false;
      return;
    }
    d += `${pen ? "L" : "M"}${x(index).toFixed(1)} ${y(value).toFixed(1)}`;
    pen = true;
    last = index;
  });
  return (
    <svg
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={cn("inline-block align-middle", className)}
      height={height}
      role={label ? "img" : undefined}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
    >
      <path
        d={d}
        fill="none"
        stroke="var(--viz-muted)"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.5"
      />
      <circle cx={x(last)} cy={y(values[last] as number)} fill={markColor(tone)} r="2.5" />
    </svg>
  );
}

/* ------------------------------------------------------------- stat tile */

export type StatTileProps = {
  label: ReactNode;
  /**
   * The formatted value ("46", "1d 2h", "$8.40"). `null` renders
   * "Unavailable": say why in `note`. Never pass "0" for an unknown.
   */
  value: string | null;
  /** Replaces "Unavailable" for a null value when a word or two says why ("Not connected"). */
  unavailableLabel?: string;
  /** Small text after the value: "%", "of 46", "+". */
  unit?: ReactNode;
  /** The page's one headline number. At most one per page. */
  hero?: boolean;
  /** A small badge after the label, e.g. "Partial". */
  badge?: ReactNode;
  /** A status dot before the label, for a tile that counts a state (always with the label). */
  status?: "bad" | "good" | "warn";
  delta?: DeltaProps;
  /** One or two short muted lines. */
  note?: ReactNode;
  spark?: SparklineProps;
  meter?: MeterProps;
  /** Makes the whole tile a link to the section or evidence behind it. */
  href?: string;
  className?: string;
};

const statusDots = { bad: "bg-viz-bad", good: "bg-viz-good", warn: "bg-viz-warn" } as const;

function TileBody({
  badge,
  delta,
  hero,
  label,
  meter,
  note,
  spark,
  status,
  unavailableLabel,
  unit,
  value,
}: StatTileProps) {
  return (
    <>
      <span className="type-label flex min-w-0 items-center gap-1.5 text-muted">
        {status ? (
          <i
            aria-hidden="true"
            className={cn("h-2 w-2 shrink-0 rounded-full", statusDots[status])}
          />
        ) : null}
        {/* Phones keep a long label to two lines. */}
        <span className="min-w-0 max-sm:line-clamp-2">{label}</span>{" "}
        {badge ? (
          <span className="type-annotation shrink-0 rounded-full bg-control-muted px-1.5 font-medium text-muted max-sm:text-xs">
            {badge}
          </span>
        ) : null}
      </span>{" "}
      {value === null ? (
        <span
          className={cn(
            "font-semibold tracking-[-0.02em] text-muted",
            // Phones say "Unavailable" at body size, not as a headline number.
            hero
              ? "text-[48px] leading-[52px] max-sm:text-[15px] max-sm:leading-[22px]"
              : "text-[26px] leading-8 max-sm:text-[15px] max-sm:leading-[22px]",
          )}
        >
          {unavailableLabel ?? "Unavailable"}
        </span>
      ) : (
        <span
          className={cn(
            "font-semibold tabular-nums text-foreground",
            hero
              ? "text-[48px] leading-[52px] tracking-[-0.03em] max-sm:text-[28px] max-sm:leading-[34px] max-sm:tracking-[-0.02em]"
              : "text-[26px] leading-8 tracking-[-0.02em] max-sm:text-[22px] max-sm:leading-7",
          )}
        >
          {value}
          {unit ? (
            <small className="ml-0.5 text-sm font-medium tracking-normal text-muted">{unit}</small>
          ) : null}
        </span>
      )}
      {/* Spaces keep label, value, delta and note separate words in accessible names. */}{" "}
      {delta ? (
        <Delta
          {...delta}
          // Phones state a shared comparison once, above the tiles (StatTiles `comparison`).
          versusClassName={cn("max-sm:group-data-[comparison]/tiles:hidden", delta.versusClassName)}
        />
      ) : null}{" "}
      {note ? <span className="text-xs leading-4 text-muted">{note}</span> : null}{" "}
      {meter ? <Meter {...meter} className={cn("mt-1.5", meter.className)} /> : null}
      {spark ? <Sparkline {...spark} className={cn("mt-1.5", spark.className)} /> : null}
    </>
  );
}

/** One number in a `StatTiles` row. */
export function StatTile(props: StatTileProps) {
  const body = "flex h-full min-w-0 flex-col gap-1 px-5 py-4 max-sm:px-3.5 max-sm:py-3";
  return (
    <li
      className={cn(
        "min-w-0 shadow-[-1px_0_0_var(--border),0_1px_0_var(--border)]",
        // The headline number spans both phone columns.
        props.hero && "max-sm:col-span-2",
        props.className,
      )}
    >
      {props.href ? (
        <Link
          className={cn(
            body,
            // The sheet clips a ring drawn outside the tile.
            "transition-colors hover:bg-control-hover focus-visible:-outline-offset-2!",
          )}
          href={props.href}
        >
          <TileBody {...props} />
        </Link>
      ) : (
        <div className={body}>
          <TileBody {...props} />
        </div>
      )}
    </li>
  );
}

/**
 * A row of stat tiles divided by rules, meant as the top band of a section's
 * sheet (`<div className="ui-sheet"><StatTiles>…</StatTiles>…</div>`). Tiles
 * wrap at 170px; the rules follow the wrap. Phones always show two columns.
 */
export function StatTiles({
  children,
  className,
  comparison,
  label,
}: {
  children: ReactNode;
  className?: string;
  /**
   * The comparison every tile's delta shares: "vs previous 21 days". Phones
   * state it once above the tiles and drop each delta's `versus` text.
   */
  comparison?: ReactNode;
  /** Names the group: "Outcomes, this period". */
  label?: string;
}) {
  const list = (
    <ul
      aria-label={label}
      className={cn(
        "group/tiles grid grid-cols-2 overflow-hidden sm:grid-cols-[repeat(auto-fit,minmax(170px,1fr))]",
        className,
      )}
      data-comparison={comparison ? "" : undefined}
    >
      {children}
    </ul>
  );
  if (!comparison) return list;
  return (
    <>
      <p className="border-b border-border px-3.5 py-2 text-xs text-muted sm:hidden">
        {comparison}
      </p>
      {list}
    </>
  );
}

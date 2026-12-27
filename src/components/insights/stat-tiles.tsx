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
import { changeSentiment, Meter, type Better, type MeterProps } from "./marks";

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
export function Delta({ className, direction, sentiment = "neutral", text, versus }: DeltaProps) {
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
      {versus ? <span className="text-xs text-muted">{versus}</span> : null}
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
  meter?: MeterProps;
  /** Makes the whole tile a link to the section or evidence behind it. */
  href?: string;
};

const statusDots = { bad: "bg-viz-bad", good: "bg-viz-good", warn: "bg-viz-warn" } as const;

function TileBody({
  badge,
  delta,
  hero,
  label,
  meter,
  note,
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
      {delta ? <Delta {...delta} /> : null}{" "}
      {note ? <span className="text-xs leading-4 text-muted">{note}</span> : null}{" "}
      {meter ? <Meter {...meter} className={cn("mt-1.5", meter.className)} /> : null}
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
  label,
}: {
  children: ReactNode;
  className?: string;
  /** Names the group: "Outcomes, this period". */
  label?: string;
}) {
  return (
    <ul
      aria-label={label}
      className={cn(
        "grid grid-cols-2 overflow-hidden sm:grid-cols-[repeat(auto-fit,minmax(170px,1fr))]",
        className,
      )}
    >
      {children}
    </ul>
  );
}

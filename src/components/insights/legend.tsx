import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { seriesColor, type SeriesColor } from "./scale";

/**
 * How a legend key is drawn: `square` for columns and bars, `dot` for points
 * and status, `tick` for a previous-period marker on ranked bars.
 */
export type LegendShape = "dot" | "square" | "tick";

export type LegendItem = {
  color?: SeriesColor;
  label: ReactNode;
  shape?: LegendShape;
  /** A bold count after the label ("Measured 131"). */
  value?: ReactNode;
};

export function LegendKey({
  color,
  index = 0,
  shape = "square",
}: {
  color?: SeriesColor;
  index?: number;
  shape?: LegendShape;
}) {
  const background = seriesColor(color, index);
  return (
    <i
      aria-hidden="true"
      className={cn(
        "inline-block shrink-0",
        shape === "square" && "h-[9px] w-[9px] rounded-[3px]",
        shape === "dot" && "h-2 w-2 rounded-full",
        shape === "tick" && "h-3 w-0.5 rounded-content",
      )}
      style={{ background: shape === "tick" ? "var(--foreground)" : background }}
    />
  );
}

/**
 * A row of colour keys. Charts draw their own legend when they have two or
 * more series; use this directly beside ranked bars, segment bars and timelines.
 */
export function Legend({
  items,
  label,
}: {
  items: readonly LegendItem[];
  /** Names the list for screen readers, e.g. "Series". */
  label?: string;
}) {
  if (items.length === 0) return null;
  return (
    <ul
      aria-label={label ?? "Legend"}
      className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-muted"
    >
      {items.map((item, index) => (
        <li className="inline-flex items-center gap-1.5" key={index}>
          <LegendKey color={item.color} index={index} shape={item.shape} />
          <span>{item.label}</span>
          {item.value !== undefined ? (
            <b className="font-semibold tabular-nums text-foreground">{item.value}</b>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

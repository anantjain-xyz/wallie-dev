import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { seriesColor, type SeriesColor } from "./scale";

/**
 * How a legend key is drawn: `square` for columns and bars, `dot` for points
 * and status, `line` / `dashed` for line series, `tick` for a previous-period
 * marker on ranked bars.
 */
export type LegendShape = "dashed" | "dot" | "line" | "square" | "tick";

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
  if (shape === "line" || shape === "dashed") {
    return (
      <svg aria-hidden="true" className="shrink-0" height="2" width="12">
        <line
          stroke={background}
          strokeDasharray={shape === "dashed" ? "3 2" : undefined}
          strokeWidth="2"
          x1="0"
          x2="12"
          y1="1"
          y2="1"
        />
      </svg>
    );
  }
  return (
    <i
      aria-hidden="true"
      className={cn(
        "inline-block shrink-0",
        shape === "square" && "h-[9px] w-[9px] rounded-content",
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
  className,
  items,
  label,
}: {
  className?: string;
  items: readonly LegendItem[];
  /** Names the list for screen readers, e.g. "Series". */
  label?: string;
}) {
  if (items.length === 0) return null;
  return (
    <ul
      aria-label={label ?? "Legend"}
      className={cn("flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-muted", className)}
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

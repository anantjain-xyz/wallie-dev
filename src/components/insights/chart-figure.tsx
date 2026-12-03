"use client";

import { useId, useRef, useState, type PointerEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";

type TipRow = { color?: string; name: string; value: string };
type Tip = { right: number | null; rows: TipRow[]; title: string; x: number; y: number };

function readRows(value: string | undefined): TipRow[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter(
          (row): row is TipRow =>
            typeof row === "object" &&
            row !== null &&
            typeof (row as TipRow).name === "string" &&
            typeof (row as TipRow).value === "string",
        )
      : [];
  } catch {
    return [];
  }
}

/**
 * The interactive frame around a server-rendered chart: caption, legend, the
 * Chart/Table toggle and the pointer tooltip. The chart and its table twin are
 * passed in already rendered; the table stays in the DOM for screen readers
 * while the chart is shown. Marks opt into the tooltip with `data-tip` (the
 * title) and `data-tip-rows` (JSON `[{ name, value, color? }]`).
 */
export function ChartFigure({
  chart,
  className,
  defaultView = "chart",
  description,
  legend,
  table,
  title,
}: {
  chart: ReactNode;
  className?: string;
  defaultView?: "chart" | "table";
  description?: ReactNode;
  legend?: ReactNode;
  table: ReactNode;
  title: string;
}) {
  const [view, setView] = useState(defaultView);
  const [tip, setTip] = useState<Tip | null>(null);
  const figureRef = useRef<HTMLElement>(null);
  const titleId = useId();
  const tableId = useId();
  const showTable = view === "table";

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const figure = figureRef.current;
    const target = event.target instanceof Element ? event.target.closest("[data-tip]") : null;
    if (!figure || !target || !figure.contains(target)) {
      setTip(null);
      return;
    }
    const box = figure.getBoundingClientRect();
    const x = event.clientX - box.left;
    setTip({
      // Near the right edge the tip opens to the left of the pointer.
      right: x > box.width - 220 ? box.width - x + 14 : null,
      rows: readRows(target.getAttribute("data-tip-rows") ?? undefined),
      title: target.getAttribute("data-tip") ?? "",
      x,
      y: event.clientY - box.top,
    });
  }

  return (
    <figure
      aria-labelledby={titleId}
      className={cn("relative min-w-0", className)}
      onPointerLeave={() => setTip(null)}
      onPointerMove={onPointerMove}
      ref={figureRef}
    >
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <strong className="text-[13px] font-semibold text-foreground" id={titleId}>
            {title}
          </strong>
          {description ? (
            <span className="type-label font-normal text-muted">{description}</span>
          ) : null}
        </span>
        <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
          {legend && !showTable ? legend : null}
          <button
            aria-controls={tableId}
            aria-label={showTable ? `Show ${title} as a chart` : `Show ${title} as a table`}
            className="text-xs text-muted underline decoration-border-strong underline-offset-[3px] hover:text-foreground"
            onClick={() => {
              setTip(null);
              setView(showTable ? "chart" : "table");
            }}
            type="button"
          >
            {showTable ? "Chart" : "Table"}
          </button>
        </span>
      </figcaption>
      <div className={cn(showTable && "hidden")}>{chart}</div>
      <div className={cn(!showTable && "sr-only")} id={tableId}>
        {table}
      </div>
      {tip && !showTable ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute z-10 max-w-[280px] rounded-[10px] border border-border bg-overlay px-2.5 py-2 text-xs leading-[18px] shadow-[var(--shadow-elevated)]"
          style={{
            left: tip.right === null ? tip.x + 14 : undefined,
            right: tip.right ?? undefined,
            top: tip.y + 14,
          }}
        >
          {tip.title ? <div className="mb-0.5 text-muted">{tip.title}</div> : null}
          {tip.rows.map((row) => (
            <div className="flex items-center justify-between gap-3" key={row.name}>
              <span className="flex min-w-0 items-center gap-1.5">
                {row.color ? (
                  <i
                    className="inline-block h-0.5 w-2.5 rounded-full"
                    style={{ background: row.color }}
                  />
                ) : null}
                {row.name}
              </span>
              <b className="font-semibold tabular-nums">{row.value}</b>
            </div>
          ))}
        </div>
      ) : null}
    </figure>
  );
}

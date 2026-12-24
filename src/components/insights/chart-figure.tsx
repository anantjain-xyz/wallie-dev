"use client";

import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";

import { ArrowLeftIcon } from "@/components/shared/icons/arrow-left-icon";
import { ArrowRightIcon } from "@/components/shared/icons/arrow-right-icon";
import { cn } from "@/lib/utils";

type TipRow = { color?: string; name: string; value: string };
type Tip = {
  rows: TipRow[];
  style: CSSProperties;
  title: string;
  /** Opened by a tap or drag, not a hovering mouse. */
  touch: boolean;
};
type Reading = { index: number; rows: TipRow[]; title: string };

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

function readMark(mark: Element, index: number): Reading {
  return {
    index,
    rows: readRows(mark.getAttribute("data-tip-rows") ?? undefined),
    title: mark.getAttribute("data-tip") ?? "",
  };
}

function isTouch(event: PointerEvent<HTMLElement>) {
  return event.pointerType === "touch" || event.pointerType === "pen";
}

/** Opens the tip towards the figure's middle: the panel around a chart clips what leaves it. */
function tipStyle(box: DOMRect, x: number, y: number): CSSProperties {
  const opensLeft = x > box.width / 2;
  return {
    ...(opensLeft ? { right: box.width - x + 14 } : { left: x + 14 }),
    ...(y > box.height / 2 ? { bottom: box.height - y + 14 } : { top: y + 14 }),
    maxWidth: Math.min(280, (opensLeft ? x : box.width - x) - 14),
  };
}

/**
 * The interactive frame around a server-rendered chart: caption, legend, the
 * Chart/Table toggle and the value read-out. The chart and its table twin are
 * passed in already rendered; the table stays in the DOM for screen readers
 * while the chart is shown. Marks opt into the read-out with `data-tip` (the
 * title) and `data-tip-rows` (JSON `[{ name, value, color? }]`).
 *
 * A mouse shows the values in a tooltip on hover. A tap or a drag selects the
 * mark under the finger: on phones its values fill a row above the plot, with
 * previous and next buttons; on wider touch screens the tooltip stays open.
 */
export function ChartFigure({
  chart,
  className,
  dataKey,
  defaultView = "chart",
  description,
  legend,
  markCount,
  table,
  title,
}: {
  chart: ReactNode;
  className?: string;
  defaultView?: "chart" | "table";
  description?: ReactNode;
  legend?: ReactNode;
  /** How many marks carry `data-tip`; the phone read-out is drawn when there are any. */
  markCount: number;
  /** Identifies the plotted data; a new value drops a selection made on the old data. */
  dataKey: string;
  table: ReactNode;
  title: string;
}) {
  const [view, setView] = useState(defaultView);
  const [tip, setTip] = useState<Tip | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const figureRef = useRef<HTMLElement>(null);
  const chartRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<Element | null>(null);
  const [readingKey, setReadingKey] = useState(dataKey);
  // New data (another period or scorer) reuses the marks, so an old reading would
  // contradict the plot: drop it during render, and its highlight after commit.
  if (readingKey !== dataKey) {
    setReadingKey(dataKey);
    setReading(null);
    setTip(null);
  }
  useEffect(() => {
    selectedRef.current?.removeAttribute("data-selected");
    selectedRef.current = null;
  }, [dataKey]);
  const titleId = useId();
  const tableId = useId();
  const showTable = view === "table";

  function marks(): Element[] {
    return chartRef.current ? [...chartRef.current.querySelectorAll("[data-tip]")] : [];
  }

  // Marks the selected mark so CSS highlights it the way hover does.
  function highlight(mark: Element | null) {
    if (selectedRef.current === mark) return;
    selectedRef.current?.removeAttribute("data-selected");
    mark?.setAttribute("data-selected", "");
    selectedRef.current = mark;
  }

  function clearSelection() {
    highlight(null);
    setReading(null);
    setTip(null);
  }

  function select(mark: Element | null | undefined) {
    const figure = figureRef.current;
    const index = mark ? marks().indexOf(mark) : -1;
    if (!figure || !mark || index < 0) {
      clearSelection();
      return;
    }
    if (selectedRef.current === mark) return;
    highlight(mark);
    const next = readMark(mark, index);
    setReading(next);
    const box = figure.getBoundingClientRect();
    const markBox = mark.getBoundingClientRect();
    const x = markBox.left + markBox.width / 2 - box.left;
    setTip({
      style: tipStyle(box, x, Math.max(0, markBox.top - box.top + markBox.height / 2)),
      rows: next.rows,
      title: next.title,
      touch: true,
    });
  }

  function step(delta: number) {
    const list = marks();
    if (list.length === 0) return;
    const from = reading?.index ?? (delta > 0 ? -1 : list.length);
    const index = Math.min(list.length - 1, Math.max(0, from + delta));
    select(list[index]);
  }

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    if (!isTouch(event) || !(event.target instanceof Element)) return;
    // Only taps on the plot change the selection, not taps on the caption or buttons.
    if (!chartRef.current?.contains(event.target)) return;
    select(event.target.closest("[data-tip]"));
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    if (isTouch(event)) {
      // A touch keeps its first target, so find the mark under the finger.
      const under = document.elementFromPoint(event.clientX, event.clientY);
      const mark = under?.closest("[data-tip]");
      if (mark && chartRef.current?.contains(mark)) select(mark);
      return;
    }
    const figure = figureRef.current;
    const target = event.target instanceof Element ? event.target.closest("[data-tip]") : null;
    if (!figure || !target || !figure.contains(target)) {
      setTip(null);
      return;
    }
    const box = figure.getBoundingClientRect();
    setTip({
      style: tipStyle(box, event.clientX - box.left, event.clientY - box.top),
      rows: readRows(target.getAttribute("data-tip-rows") ?? undefined),
      title: target.getAttribute("data-tip") ?? "",
      touch: false,
    });
  }

  return (
    <figure
      aria-labelledby={titleId}
      className={cn("relative min-w-0", className)}
      onPointerDown={onPointerDown}
      onPointerLeave={(event) => {
        // A lifted finger leaves too; its selection stays.
        if (!isTouch(event)) setTip(null);
      }}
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
              clearSelection();
              setView(showTable ? "chart" : "table");
            }}
            type="button"
          >
            {showTable ? "Chart" : "Table"}
          </button>
        </span>
      </figcaption>
      {markCount > 0 && !showTable ? (
        <div
          aria-label={`Values in ${title}`}
          className="mb-2 flex min-h-11 items-center rounded-content border border-border bg-control-hover sm:hidden"
          role="group"
        >
          <button
            aria-label="Previous point"
            className="grid h-11 w-11 shrink-0 place-items-center text-foreground disabled:text-muted"
            disabled={reading?.index === 0}
            onClick={() => step(-1)}
            type="button"
          >
            <ArrowLeftIcon />
          </button>
          <p
            aria-live="polite"
            className="min-w-0 flex-1 py-1 text-center text-[13px] leading-[18px] tabular-nums"
          >
            {reading ? (
              <>
                {reading.title ? (
                  <b className="block font-semibold text-foreground">{reading.title}</b>
                ) : null}{" "}
                <span className="flex flex-wrap justify-center gap-x-2.5 text-xs">
                  {reading.rows.map((row) => (
                    <Fragment key={row.name}>
                      <span className="inline-flex items-center gap-1.5">
                        {row.color ? (
                          <i
                            aria-hidden="true"
                            className="inline-block h-2 w-2 shrink-0 rounded-[3px]"
                            style={{ background: row.color }}
                          />
                        ) : null}
                        <span className="text-muted">{row.name}</span>{" "}
                        {row.value ? (
                          <b className="font-semibold text-foreground">{row.value}</b>
                        ) : null}
                      </span>{" "}
                    </Fragment>
                  ))}
                </span>
              </>
            ) : (
              <span className="text-muted">Tap for exact values</span>
            )}
          </p>
          <button
            aria-label="Next point"
            className="grid h-11 w-11 shrink-0 place-items-center text-foreground disabled:text-muted"
            disabled={reading?.index === markCount - 1}
            onClick={() => step(1)}
            type="button"
          >
            <ArrowRightIcon />
          </button>
        </div>
      ) : null}
      <div className={cn(showTable && "hidden")} ref={chartRef}>
        {chart}
      </div>
      <div className={cn(!showTable && "sr-only")} id={tableId}>
        {table}
      </div>
      {tip && !showTable ? (
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute z-10 rounded-content border border-(--glass-edge) bg-(--glass-fill) px-2.5 py-2 text-xs leading-[18px] shadow-(--shadow-elevated) [backdrop-filter:var(--glass-filter)]",
            // Phones show a selection in the read-out row instead.
            tip.touch && "max-sm:hidden",
          )}
          style={tip.style}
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

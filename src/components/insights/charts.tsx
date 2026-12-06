import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";

import { ChartFigure } from "./chart-figure";
import { formatValue, isAvailable, type Measure, type ValueFormat } from "./format";
import { Legend, type LegendItem, type LegendShape } from "./legend";
import {
  axisFraction,
  clamp01,
  narrowLabelClasses,
  pct,
  seriesColor,
  thinLabels,
  tickLabels,
  valueAxis,
  type AxisLabel,
  type SeriesColor,
  type ValueAxis,
} from "./scale";

/*
 * Server-rendered SVG charts. Marks are positioned in percentages of the plot
 * so the markup needs no viewport width; only the Chart/Table toggle and the
 * tooltip (ChartFigure) run on the client. Every chart renders a table twin
 * with the same numbers, kept in the DOM for screen readers.
 */

export type ChartSeries = {
  /** Category-aligned values; `null` is unavailable (a gap, never zero). */
  values: readonly Measure[];
  name: string;
  /** Fixed slot 1..6 or a role colour. Defaults to slot `index + 1`. */
  color?: SeriesColor;
  /** Line charts: dashed stroke, for a previous period. */
  dashed?: boolean;
  /** Line charts: tint the area under the line. */
  area?: boolean;
};

/** A labelled vertical rule at a category, e.g. `{ index: 14, label: "Release #14" }`. */
export type ChartMarker = { index: number; label: string };

/** A labelled horizontal rule at a value, e.g. a floor or limit. */
export type ChartReference = { label: string; value: number };

type CommonProps = {
  /** States measure and unit: "Merged PRs per week". */
  title: string;
  /** Short muted text beside the title: "Count of merged PRs, by merge date". */
  description?: ReactNode;
  /** Overrides the generated accessible name of the SVG. */
  ariaLabel?: string;
  className?: string;
  /** Start in the table view. */
  defaultView?: "chart" | "table";
  /** Total height in px including axis labels. Default 200. */
  height?: number;
  /**
   * Replaces the automatic legend (drawn only for two or more named series).
   * `false` hides it.
   */
  legend?: readonly LegendItem[] | false;
};

type CategoryProps = CommonProps & {
  /** X-axis labels, one per value. */
  categories: readonly string[];
  /** First column header of the table twin. Default "Period". */
  categoryTitle?: string;
  format?: ValueFormat;
  markers?: readonly ChartMarker[];
  reference?: ChartReference;
  series: readonly ChartSeries[];
  /** Number of tick intervals on the value axis. */
  ticks?: number;
  yMax?: number;
  yMin?: number;
};

const PLOT_INSET_Y = 32;
const LABEL_BUDGET = 8;

function plotHeight(height = 200) {
  return Math.max(60, height - PLOT_INSET_Y);
}

function tipRows(series: readonly ChartSeries[], index: number, format: ValueFormat): string {
  return JSON.stringify(
    series.map((item, seriesIndex) => ({
      color: seriesColor(item.color, seriesIndex),
      name: item.name,
      value: formatValue(item.values[index], format),
    })),
  );
}

function autoLegend(
  series: readonly ChartSeries[],
  legend: CommonProps["legend"],
  shape: (item: ChartSeries) => LegendShape,
): ReactNode {
  if (legend === false) return null;
  const items: readonly LegendItem[] =
    legend ??
    (series.length > 1
      ? series.map((item) => ({
          // Leave an unset colour unset: the legend resolves it from the item's
          // index exactly as the marks do, so a 7th series is muted there too.
          color: item.color,
          label: item.name,
          shape: shape(item),
        }))
      : []);
  return items.length > 0 ? <Legend items={items} label="Series" /> : null;
}

/** The value axis: grid lines and tick labels in the left gutter. */
function ValueGrid({
  axis,
  format,
  height,
}: {
  axis: ValueAxis;
  format: ValueFormat;
  height: number;
}) {
  const labels = tickLabels(axis, format);
  return (
    <g>
      {axis.ticks.map((tick, index) => {
        const y = height * (1 - axisFraction(axis, tick));
        return (
          <g key={tick}>
            <line
              className={index === 0 ? "ui-viz-axis" : "ui-viz-grid"}
              x1="0"
              x2="100%"
              y1={y}
              y2={y}
            />
            <text textAnchor="end" x="-8" y={y + 4}>
              {labels[index]}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function CategoryLabels({
  categories,
  height,
  position,
  spread,
}: {
  categories: readonly string[];
  height: number;
  position: (index: number) => number;
  /** Line charts align the first and last labels to the plot edges. */
  spread?: boolean;
}) {
  const shown = thinLabels(categories.length, LABEL_BUDGET);
  const last = categories.length - 1;
  const anchors = shown.map((index): AxisLabel["anchor"] =>
    spread && last > 0 ? (index === 0 ? "start" : index === last ? "end" : "middle") : "middle",
  );
  // On phones a centred last label would hang past the plot, so it ends at its column.
  const phoneEnd = (order: number) => !spread && shown.length > 1 && shown[order] === last;
  // Narrow plots (phones only) drop labels until the rest fit.
  const narrow = narrowLabelClasses(
    shown.map((index, order) => ({
      anchor: phoneEnd(order) ? "end" : anchors[order]!,
      position: position(index),
      text: categories[index] ?? "",
    })),
  );
  return (
    <g>
      {shown.map((index, order) => (
        <text
          className={cn(narrow[order], phoneEnd(order) && "max-sm:[text-anchor:end]") || undefined}
          key={index}
          textAnchor={anchors[order]}
          x={pct(position(index))}
          y={height + 17}
        >
          {categories[index]}
        </text>
      ))}
    </g>
  );
}

function Markers({
  height,
  markers,
  position,
}: {
  height: number;
  markers: readonly ChartMarker[] | undefined;
  position: (index: number) => number;
}) {
  if (!markers?.length) return null;
  return (
    <g>
      {markers.map((marker) => {
        const x = position(marker.index);
        const end = x > 0.8;
        // Phone plots are narrow: past the middle, the label reads leftwards.
        const phoneEnd = x > 0.5;
        const label = (anchorEnd: boolean, className: string) => (
          <text
            className={cn("ui-viz-label", className)}
            dx={anchorEnd ? -6 : 6}
            textAnchor={anchorEnd ? "end" : "start"}
            x={pct(x)}
            y="4"
          >
            {marker.label}
          </text>
        );
        return (
          <g className="ui-viz-marker" key={`${marker.index}-${marker.label}`}>
            <line x1={pct(x)} x2={pct(x)} y1="0" y2={height} />
            <circle cx={pct(x)} cy="0" r="3" />
            {end === phoneEnd ? (
              label(end, "")
            ) : (
              <>
                {label(end, "max-sm:hidden")}
                <g aria-hidden="true" className="sm:hidden">
                  {label(phoneEnd, "")}
                </g>
              </>
            )}
          </g>
        );
      })}
    </g>
  );
}

function ReferenceRule({
  axis,
  height,
  reference,
}: {
  axis: ValueAxis;
  height: number;
  reference: ChartReference | undefined;
}) {
  if (!reference) return null;
  const y = height * (1 - clamp01(axisFraction(axis, reference.value)));
  return (
    <g className="ui-viz-reference">
      <line x1="0" x2="100%" y1={y} y2={y} />
      <text className="ui-viz-label" textAnchor="end" x="100%" y={y - 5}>
        {reference.label}
      </text>
    </g>
  );
}

function TwinTable({
  caption,
  columns,
  rows,
}: {
  caption: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
}) {
  return (
    // Positioned, so screen-reader-only text inside scrolls with the table.
    <div className="relative overflow-x-auto">
      <table className="w-full border-collapse text-[13px] leading-5">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th
                className={cn(
                  "border-b border-border px-3 py-2 type-annotation max-sm:text-xs font-semibold uppercase tracking-[0.06em] text-muted whitespace-nowrap first:pl-0 last:pr-0",
                  index === 0 ? "text-left" : "text-right",
                )}
                key={column}
                scope="col"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr className="border-b border-border last:border-b-0" key={rowIndex}>
              {row.map((cell, index) =>
                index === 0 ? (
                  <th
                    className="px-3 py-2 text-left font-normal first:pl-0"
                    key={index}
                    scope="row"
                  >
                    {cell}
                  </th>
                ) : (
                  <td
                    className={cn(
                      "px-3 py-2 text-right tabular-nums last:pr-0",
                      cell === "unavailable" && "text-muted",
                    )}
                    key={index}
                  >
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function categoryTable(
  props: Pick<CategoryProps, "categories" | "categoryTitle" | "series" | "title">,
  format: ValueFormat,
  withTotal: boolean,
) {
  const columns = [
    props.categoryTitle ?? "Period",
    ...props.series.map((item) => item.name),
    ...(withTotal ? ["Total"] : []),
  ];
  const rows = props.categories.map((category, index) => {
    const values = props.series.map((item) => item.values[index]);
    const cells = values.map((value) => formatValue(value, format));
    if (withTotal) {
      cells.push(
        values.every(isAvailable)
          ? formatValue(
              values.reduce<number>((sum, value) => sum + (value as number), 0),
              format,
            )
          : "unavailable",
      );
    }
    return [category, ...cells];
  });
  return <TwinTable caption={props.title} columns={columns} rows={rows} />;
}

function defaultAriaLabel(kind: string, title: string, categories: readonly string[]) {
  if (categories.length === 0) return `${kind}: ${title}. No data.`;
  const span =
    categories.length === 1
      ? categories[0]
      : `${categories.length} points from ${categories[0]} to ${categories[categories.length - 1]}`;
  return `${kind}: ${title}, ${span}. The same numbers are in the table.`;
}

/* ---------------------------------------------------------------- column */

export type ColumnChartProps = CategoryProps & {
  /** Stack the series in each column (parts of one total). Default: grouped. */
  stacked?: boolean;
};

/**
 * Columns per category: one series, grouped series, or `stacked` parts of a
 * total. Values must be zero or more. Bars cap at 24px wide.
 */
export function ColumnChart(props: ColumnChartProps) {
  const { categories, format = "int", series, stacked = false } = props;
  const height = plotHeight(props.height);
  const count = Math.max(1, categories.length);
  const totals = categories.map((_, index) =>
    stacked
      ? series.reduce(
          (sum, item) =>
            sum + (isAvailable(item.values[index]) ? (item.values[index] as number) : 0),
          0,
        )
      : Math.max(
          0,
          ...series.map((item) =>
            isAvailable(item.values[index]) ? (item.values[index] as number) : 0,
          ),
        ),
  );
  const axis = valueAxis([...totals, props.reference?.value ?? 0], {
    format,
    max: props.yMax,
    min: props.yMin,
    ticks: props.ticks,
  });
  const band = 100 / count;
  const center = (index: number) => (index + 0.5) / count;
  const y = (value: number) => height * (1 - clamp01(axisFraction(axis, value)));
  const seriesCount = Math.max(1, series.length);
  const groupPx = stacked ? 24 : 24 * seriesCount + 2 * (seriesCount - 1);
  const groupPct = band * (stacked ? 0.6 : 0.7);
  const group = `min(${groupPx}px, ${groupPct.toFixed(3)}%)`;
  const gaps = seriesCount - 1;
  // A fixed 2px gap goes negative once a group is narrower than its gaps (many
  // categories on a narrow chart), and CSS then clamps every bar to zero width.
  // Cap the gaps at a fifth of the group so bars always keep some width.
  const gap = gaps > 0 ? `min(2px, ${group} * ${(0.2 / gaps).toFixed(4)})` : "0px";
  const barWidth = stacked ? group : `((${group} - ${gaps} * ${gap}) / ${seriesCount})`;

  function barStyle(index: number, slot: number): CSSProperties {
    const left = stacked
      ? `calc(${(center(index) * 100).toFixed(3)}% - ${group} / 2)`
      : `calc(${(center(index) * 100).toFixed(3)}% - ${group} / 2 + ${slot} * (${barWidth} + ${gap}))`;
    return { width: `calc(${barWidth})`, x: left } as CSSProperties;
  }
  // Attribute fallback for renderers without CSS geometry: the same bar without the 24px cap.
  function barAttrs(index: number, slot: number) {
    const width = stacked ? groupPct : groupPct / seriesCount;
    const left = center(index) * 100 - groupPct / 2 + slot * width;
    return { width: `${width.toFixed(3)}%`, x: `${left.toFixed(3)}%` };
  }

  const chart = (
    <div className="ui-viz @container relative touch-pan-y touch-pinch-zoom pb-[22px] pl-11 pr-3 pt-2.5">
      <svg
        aria-label={
          props.ariaLabel ??
          defaultAriaLabel(
            stacked ? "Stacked column chart" : "Column chart",
            props.title,
            categories,
          )
        }
        className="block w-full overflow-visible"
        height={height}
        role="img"
      >
        <ValueGrid axis={axis} format={format} height={height} />
        <CategoryLabels categories={categories} height={height} position={center} />
        {categories.map((category, index) => {
          let stackedTop = 0;
          const live = series
            .map((item, slot) => ({ slot, value: item.values[index] }))
            .filter(
              (entry): entry is { slot: number; value: number } =>
                isAvailable(entry.value) && entry.value > 0,
            );
          const topSlot = live[live.length - 1]?.slot;
          return (
            <g
              className="ui-viz-col"
              data-tip={category}
              data-tip-rows={tipRows(series, index, format)}
              key={index}
            >
              {live.map(({ slot, value }) => {
                const color = seriesColor(series[slot]!.color, slot);
                const bottom = stacked ? stackedTop : 0;
                const top = bottom + value;
                if (stacked) stackedTop = top;
                const y1 = y(top);
                const gap = stacked && bottom > 0 ? 2 : 0;
                const barHeight = Math.max(0, y(bottom) - y1 - gap);
                if (barHeight <= 0) return null;
                const rounded = !stacked || slot === topSlot;
                const radius = rounded ? Math.min(3, barHeight / 2) : 0;
                return (
                  <g key={slot}>
                    <rect
                      {...barAttrs(index, stacked ? 0 : slot)}
                      className="ui-viz-bar"
                      fill={color}
                      height={barHeight}
                      rx={radius}
                      style={barStyle(index, stacked ? 0 : slot)}
                      y={y1}
                    />
                    {radius > 0 ? (
                      // Squares off the bottom corners so only the top is rounded.
                      <rect
                        {...barAttrs(index, stacked ? 0 : slot)}
                        className="ui-viz-bar"
                        fill={color}
                        height={radius}
                        style={barStyle(index, stacked ? 0 : slot)}
                        y={y1 + barHeight - radius}
                      />
                    ) : null}
                  </g>
                );
              })}
              <rect
                className="ui-viz-hit"
                fill="transparent"
                height={height}
                width={`${band.toFixed(3)}%`}
                x={`${(index * band).toFixed(3)}%`}
                y="0"
              />
            </g>
          );
        })}
        <ReferenceRule axis={axis} height={height} reference={props.reference} />
        <Markers height={height} markers={props.markers} position={center} />
      </svg>
    </div>
  );

  return (
    <ChartFigure
      chart={chart}
      className={props.className}
      defaultView={props.defaultView}
      description={props.description}
      legend={autoLegend(series, props.legend, () => "square")}
      dataKey={JSON.stringify([categories, series.map((item) => item.values)])}
      markCount={categories.length}
      table={categoryTable(props, format, stacked && series.length > 1)}
      title={props.title}
    />
  );
}

/* ------------------------------------------------------------------ line */

/**
 * Lines over ordered categories. Put the current period first and a previous
 * period as `{ color: "muted", dashed: true }`. `null` values break the line.
 */
export function LineChart(props: CategoryProps) {
  const { categories, format = "num", series } = props;
  const height = plotHeight(props.height);
  const last = Math.max(1, categories.length - 1);
  const position = (index: number) => (categories.length === 1 ? 0.5 : index / last);
  const axis = valueAxis([...series.flatMap((item) => item.values), props.reference?.value ?? 0], {
    format,
    max: props.yMax,
    min: props.yMin,
    ticks: props.ticks,
  });
  const y = (value: number) => height * (1 - clamp01(axisFraction(axis, value)));
  const X = (index: number) => position(index) * 1000;

  const lines = series.map((item, slot) => {
    const color = seriesColor(item.color, slot);
    // Contiguous runs of available values; a gap starts a new run.
    const runs: [number, number][][] = [];
    let run: [number, number][] = [];
    item.values.forEach((value, index) => {
      if (isAvailable(value)) {
        run.push([index, value]);
      } else if (run.length) {
        runs.push(run);
        run = [];
      }
    });
    if (run.length) runs.push(run);
    const path = (points: [number, number][]) =>
      points
        .map(
          ([index, value], order) =>
            `${order ? "L" : "M"}${X(index).toFixed(1)} ${y(value).toFixed(1)}`,
        )
        .join("");
    const d = runs.map(path).join("");
    const area = runs
      .filter((points) => points.length > 1)
      .map(
        (points) =>
          `${path(points)}L${X(points[points.length - 1]![0]).toFixed(1)} ${height}L${X(points[0]![0]).toFixed(1)} ${height}Z`,
      )
      .join("");
    const isolated = runs.filter((points) => points.length === 1).map((points) => points[0]!);
    const lastIndex = runs.length
      ? runs[runs.length - 1]![runs[runs.length - 1]!.length - 1]![0]
      : null;
    return { area, color, d, isolated, item, lastIndex, slot };
  });

  const chart = (
    <div className="ui-viz @container relative touch-pan-y touch-pinch-zoom pb-[22px] pl-11 pr-3 pt-2.5">
      <svg
        aria-label={props.ariaLabel ?? defaultAriaLabel("Line chart", props.title, categories)}
        className="block w-full overflow-visible"
        height={height}
        role="img"
      >
        <ValueGrid axis={axis} format={format} height={height} />
        <CategoryLabels categories={categories} height={height} position={position} spread />
        <ReferenceRule axis={axis} height={height} reference={props.reference} />
        <svg
          height={height}
          overflow="visible"
          preserveAspectRatio="none"
          viewBox={`0 0 1000 ${height}`}
          width="100%"
        >
          {lines.map(({ area, color, d, item, slot }) =>
            d ? (
              <g key={slot}>
                {item.area && area ? <path d={area} fill={color} opacity="0.1" /> : null}
                <path
                  d={d}
                  fill="none"
                  stroke={color}
                  strokeDasharray={item.dashed ? "4 4" : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={item.color === "muted" ? 1.5 : 2}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            ) : null,
          )}
        </svg>
        {lines.flatMap(({ color, isolated, slot }) =>
          isolated.map(([index, value]) => (
            <circle
              cx={pct(position(index))}
              cy={y(value)}
              fill={color}
              key={`${slot}-${index}`}
              r="2.5"
            />
          )),
        )}
        {lines.map(({ color, item, lastIndex, slot }) =>
          lastIndex !== null && item.color !== "muted" ? (
            <circle
              className="ui-viz-dot"
              cx={pct(position(lastIndex))}
              cy={y(item.values[lastIndex] as number)}
              fill={color}
              key={slot}
              r="4"
            />
          ) : null,
        )}
        <Markers height={height} markers={props.markers} position={position} />
        {categories.map((category, index) => {
          const half = categories.length === 1 ? 0.5 : 0.5 / last;
          const left = clamp01(position(index) - half);
          const right = clamp01(position(index) + half);
          return (
            <g
              className="ui-viz-col"
              data-tip={category}
              data-tip-rows={tipRows(series, index, format)}
              key={index}
            >
              <line
                className="ui-viz-cross"
                x1={pct(position(index))}
                x2={pct(position(index))}
                y1="0"
                y2={height}
              />
              <rect
                fill="transparent"
                height={height}
                width={pct(right - left)}
                x={pct(left)}
                y="0"
              />
            </g>
          );
        })}
      </svg>
    </div>
  );

  return (
    <ChartFigure
      chart={chart}
      className={props.className}
      defaultView={props.defaultView}
      description={props.description}
      legend={autoLegend(series, props.legend, (item) => (item.dashed ? "dashed" : "line"))}
      dataKey={JSON.stringify([categories, series.map((item) => item.values)])}
      markCount={categories.length}
      table={categoryTable(props, format, false)}
      title={props.title}
    />
  );
}

/* --------------------------------------------------------------- scatter */

export type ScatterPoint = {
  label: string;
  x: number;
  y: number;
  /** On the frontier: drawn in slot 1 and joined by the step line. */
  frontier?: boolean;
  /** The one point to look at (the recommendation): larger, ringed, labelled. */
  emphasis?: boolean;
  /** Print the label even off the frontier. */
  showLabel?: boolean;
  /** Overrides the colour (default: slot 1 on the frontier, muted otherwise). */
  color?: SeriesColor;
  /** Extra tooltip and table line. */
  note?: string;
  /** Vertical label offset in px (default −9, above the point). */
  labelDy?: number;
};

export type ScatterChartProps = CommonProps & {
  points: readonly ScatterPoint[];
  xFormat: ValueFormat;
  yFormat: ValueFormat;
  /** Axis names: "Cost per trial", "Pass rate". */
  xLabel: string;
  yLabel: string;
  /** First column header of the table twin. Default "Item". */
  pointTitle?: string;
  reference?: ChartReference;
  xMax?: number;
  xMin?: number;
  yMax?: number;
  yMin?: number;
};

/**
 * Points on two measured axes, with an optional frontier step line through the
 * points nothing beats on both. Pass a `legend` when colours carry meaning.
 */
export function ScatterChart(props: ScatterChartProps) {
  const { points, xFormat, yFormat } = props;
  const height = plotHeight(props.height ?? 240);
  const yAxis = valueAxis(
    [...points.map((point) => point.y), props.reference?.value ?? props.yMin ?? 0],
    { format: yFormat, max: props.yMax, min: props.yMin },
  );
  const xAxis = valueAxis(
    points.map((point) => point.x),
    { format: xFormat, max: props.xMax, min: props.xMin, ticks: 4 },
  );
  const xLabels = tickLabels(xAxis, xFormat);
  const fx = (value: number) => clamp01(axisFraction(xAxis, value));
  const xTicks: AxisLabel[] = xAxis.ticks.map((tick, index) => ({
    anchor: index === 0 ? "start" : index === xAxis.ticks.length - 1 ? "end" : "middle",
    position: fx(tick),
    text: xLabels[index] ?? "",
  }));
  const xNarrow = narrowLabelClasses(xTicks);
  const y = (value: number) => height * (1 - clamp01(axisFraction(yAxis, value)));
  const frontier = points.filter((point) => point.frontier).sort((a, b) => a.x - b.x);
  const step = frontier
    .map((point, index) =>
      index === 0
        ? `M${(fx(point.x) * 1000).toFixed(1)} ${y(point.y).toFixed(1)}`
        : `H${(fx(point.x) * 1000).toFixed(1)}V${y(point.y).toFixed(1)}`,
    )
    .join("");

  const chart = (
    <div className="ui-viz @container relative touch-pan-y touch-pinch-zoom pb-[22px] pl-11 pr-3 pt-2.5">
      <svg
        aria-label={
          props.ariaLabel ??
          `Scatter chart: ${props.title}. ${points.length} points, ${props.yLabel} against ${props.xLabel}. The same numbers are in the table.`
        }
        className="block w-full overflow-visible"
        height={height}
        role="img"
      >
        <ValueGrid axis={yAxis} format={yFormat} height={height} />
        {xTicks.map((tick, index) => (
          <text
            className={xNarrow[index]}
            key={xAxis.ticks[index]}
            textAnchor={tick.anchor}
            x={pct(tick.position)}
            y={height + 17}
          >
            {tick.text}
          </text>
        ))}
        <text x="6" y="4">
          ↑ {props.yLabel}
        </text>
        <text textAnchor="end" x="100%" y={height - 6}>
          {props.xLabel} →
        </text>
        <ReferenceRule axis={yAxis} height={height} reference={props.reference} />
        {frontier.length > 1 ? (
          <svg
            height={height}
            overflow="visible"
            preserveAspectRatio="none"
            viewBox={`0 0 1000 ${height}`}
            width="100%"
          >
            <path
              d={step}
              fill="none"
              opacity="0.5"
              stroke="var(--viz-1)"
              strokeLinejoin="round"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
        ) : null}
        {points.map((point, pointIndex) => {
          const color = point.color
            ? seriesColor(point.color, 0)
            : point.frontier
              ? "var(--viz-1)"
              : "var(--viz-muted)";
          const cx = pct(fx(point.x));
          const cy = y(point.y);
          const right = fx(point.x) < 0.6;
          return (
            <g
              data-tip={point.label}
              data-tip-rows={JSON.stringify([
                { name: props.xLabel, value: formatValue(point.x, xFormat) },
                { name: props.yLabel, value: formatValue(point.y, yFormat) },
                ...(point.note ? [{ name: point.note, value: "" }] : []),
              ])}
              // Labels can repeat (two configs with one name); the position cannot.
              key={pointIndex}
            >
              <circle
                className="ui-viz-dot"
                cx={cx}
                cy={cy}
                fill={color}
                r={point.emphasis ? 6 : 4.5}
              />
              {point.emphasis ? (
                <circle cx={cx} cy={cy} fill="none" r="9.5" stroke={color} strokeWidth="1.5" />
              ) : null}
              {point.emphasis || point.frontier || point.showLabel ? (
                <text
                  className="ui-viz-label"
                  dx={right ? 9 : -9}
                  dy={point.labelDy ?? -9}
                  textAnchor={right ? "start" : "end"}
                  x={cx}
                  y={cy}
                >
                  {point.label}
                </text>
              ) : null}
              <circle cx={cx} cy={cy} fill="transparent" r="13" />
            </g>
          );
        })}
      </svg>
    </div>
  );

  const hasNotes = points.some((point) => point.note);
  const table = (
    <TwinTable
      caption={props.title}
      columns={[
        props.pointTitle ?? "Item",
        props.xLabel,
        props.yLabel,
        ...(hasNotes ? ["Note"] : []),
      ]}
      rows={points.map((point) => [
        point.label,
        formatValue(point.x, xFormat),
        formatValue(point.y, yFormat),
        ...(hasNotes ? [point.note ?? ""] : []),
      ])}
    />
  );

  return (
    <ChartFigure
      chart={chart}
      className={props.className}
      defaultView={props.defaultView}
      description={props.description}
      legend={props.legend ? <Legend items={props.legend} label="Series" /> : null}
      dataKey={JSON.stringify(points.map((point) => [point.label, point.x, point.y]))}
      markCount={points.length}
      table={table}
      title={props.title}
    />
  );
}

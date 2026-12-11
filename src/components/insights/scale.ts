import {
  formatNumber,
  formatPercent,
  formatPoints,
  formatTick,
  formatUsd,
  isAvailable,
  type Measure,
  type ValueFormat,
} from "./format";

/**
 * Pure chart geometry: value axes, label thinning and the series palette.
 * Components position marks in percentages of the plot area so the SVG can be
 * rendered on the server without knowing the viewport width.
 */

/** Categorical slots 1..6, in fixed order; or a role colour. */
export type SeriesColor = 1 | 2 | 3 | 4 | 5 | 6 | "bad" | "good" | "muted" | "warn";

export const MAX_CATEGORICAL_SERIES = 6;

/**
 * The CSS colour for a series. Without an explicit colour, series `index`
 * takes categorical slot `index + 1`. Slots never cycle: a seventh unnamed
 * series is drawn muted, so fold the tail into "Other" before charting it.
 */
export function seriesColor(color: SeriesColor | undefined, index: number): string {
  if (color === undefined) {
    return index < MAX_CATEGORICAL_SERIES ? `var(--viz-${index + 1})` : "var(--viz-muted)";
  }
  if (typeof color === "number") return `var(--viz-${color})`;
  switch (color) {
    case "muted":
      return "var(--viz-muted)";
    case "good":
      return "var(--viz-good)";
    case "warn":
      return "var(--viz-warn)";
    case "bad":
      return "var(--viz-bad)";
  }
}

/** Rounds a maximum up to 1, 2, 2.5 or 5 times a power of ten. */
export function niceCeil(max: number): number {
  if (!(max > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(max));
  const mantissa = max / power;
  const nice = [1, 2, 2.5, 5, 10].find((step) => mantissa <= step + 1e-9) ?? 10;
  return nice * power;
}

/** Duration axis maxima (seconds) and how many tick intervals read as whole units. */
const DURATION_STEPS: readonly (readonly [max: number, intervals: number])[] = [
  [60, 4],
  [300, 5],
  [600, 5],
  [900, 3],
  [1_800, 3],
  [3_600, 4],
  [7_200, 4],
  [14_400, 4],
  [21_600, 3],
  [43_200, 4],
  [86_400, 4],
  [172_800, 4],
  [345_600, 4],
  [604_800, 7],
  [1_209_600, 7],
];

export type ValueAxis = {
  max: number;
  min: number;
  /** Tick values from `min` to `max`, inclusive. */
  ticks: number[];
};

function intervalsFor(range: number, format: ValueFormat) {
  if (format === "int" && range <= 5 && Number.isInteger(range)) return Math.max(1, range);
  const power = 10 ** Math.floor(Math.log10(range));
  const mantissa = Math.round((range / power) * 100) / 100;
  if (mantissa === 2) return 4;
  return 5;
}

/**
 * A value axis that starts at zero (or `min`) and ends at a round number at or
 * above every value. Ratios (`pct`) cap at 100%. Explicit `max`/`ticks` win.
 */
export function valueAxis(
  values: readonly Measure[],
  {
    format = "num",
    max: fixedMax,
    min = 0,
    ticks: fixedIntervals,
  }: { format?: ValueFormat; max?: number; min?: number; ticks?: number } = {},
): ValueAxis {
  const available = values.filter(isAvailable);
  const dataMax = available.length ? Math.max(...available) : 0;
  let max: number;
  let intervals: number;
  if (fixedMax !== undefined) {
    max = fixedMax;
    intervals = fixedIntervals ?? intervalsFor(max - min, format);
  } else if (format === "dur" || format === "durPrecise") {
    const step = DURATION_STEPS.find(([limit]) => dataMax - min <= limit);
    if (step) {
      max = min + step[0];
      intervals = step[1];
    } else {
      const days = niceCeil((dataMax - min) / 86_400);
      max = min + days * 86_400;
      intervals = intervalsFor(days, "num");
    }
    if (fixedIntervals) intervals = fixedIntervals;
  } else {
    const range = niceCeil(dataMax - min);
    max = min + range;
    if ((format === "pct" || format === "pct1") && max > 1 && dataMax <= 1) max = 1;
    intervals = fixedIntervals ?? intervalsFor(max - min, format);
  }
  if (max <= min) max = min + 1;
  const ticks = Array.from(
    { length: intervals + 1 },
    (_, i) => min + ((max - min) * i) / intervals,
  );
  return { max, min, ticks };
}

/** Position of `value` on an axis as a fraction from the bottom (0) to the top (1). */
export function axisFraction(axis: Pick<ValueAxis, "max" | "min">, value: number): number {
  return (value - axis.min) / (axis.max - axis.min);
}

/** Extra decimals a tick label may gain before the short labels stand. */
const MAX_EXTRA_TICK_DIGITS = 8;

/**
 * Tick labels for an axis. The short tick format can round neighbouring ticks
 * to the same text (0.05% and 0.1% both print "0%"); when it does, the labels
 * get just enough extra precision to tell adjacent ticks apart.
 */
export function tickLabels(axis: ValueAxis, format: ValueFormat): string[] {
  const distinct = (labels: string[]) =>
    labels.every(
      (label, index) =>
        index === 0 || label !== labels[index - 1] || axis.ticks[index] === axis.ticks[index - 1],
    );
  const short = axis.ticks.map((tick) => formatTick(tick, format));
  if (distinct(short)) return short;
  let firstDistinct: string[] | null = null;
  for (let digits = 1; digits <= MAX_EXTRA_TICK_DIGITS; digits += 1) {
    const precise = axis.ticks.map((tick) => preciseTick(tick, format, digits));
    if (!distinct(precise)) continue;
    // A money label should also be the tick's exact amount: $0.013 against a
    // tick at $0.0125 would misstate where the grid line sits. Ticks with no
    // exact decimal (thirds of a cent) settle for the first distinct labels.
    if (format !== "usd" || exactAt(axis.ticks, 2 + digits)) return precise;
    firstDistinct ??= precise;
  }
  return firstDistinct ?? short;
}

function exactAt(ticks: number[], decimals: number): boolean {
  const scale = 10 ** decimals;
  return ticks.every((tick) => Math.abs(Math.round(tick * scale) - tick * scale) < 1e-6);
}

function preciseTick(value: number, format: ValueFormat, digits: number): string {
  switch (format) {
    case "pct":
    case "pct1":
      return formatPercent(value, { digits });
    case "pts":
      return formatPoints(value, { digits });
    case "int":
    case "num":
    case "score":
      return formatNumber(value, { digits });
    case "usd":
      // Money already prints two decimals, so extra precision starts at the third.
      return formatUsd(value, { digits: 2 + digits });
    default:
      return formatTick(value, format);
  }
}

/**
 * Which category labels to print under an x axis so they do not collide:
 * every `step`-th label, plus the last one when it is not crowded. `max` is the
 * label budget for a desktop-width chart.
 */
export function thinLabels(count: number, max = 8): number[] {
  if (count <= 0) return [];
  const step = Math.ceil(count / Math.max(2, max));
  const shown: number[] = [];
  for (let index = 0; index < count; index += step) shown.push(index);
  const last = count - 1;
  // Add the last label only when it cannot crowd the one before it.
  if (
    shown[shown.length - 1] !== last &&
    last - shown[shown.length - 1]! >= Math.max(1, step * 0.75)
  ) {
    shown.push(last);
  }
  return shown;
}

export type AxisLabel = {
  /** Where the label sits along the plot, 0..1. */
  position: number;
  text: string;
  anchor: "end" | "middle" | "start";
};

/** Rough width of axis text at the 12px phone size, in px. */
const NARROW_CHAR_PX = 6.2;
/** Minimum space between two neighbouring axis labels, in px. */
const NARROW_LABEL_GAP = 6;

/*
 * Phone-only classes that hide an axis label when the plot (the chart's
 * `@container`) is narrower than the width at which it still fits. Written out
 * in full so Tailwind generates them. Widths are in plot px.
 */
const NARROW_HIDE_CLASSES: readonly (readonly [number, string])[] = [
  [120, "max-sm:@max-[120px]:hidden"],
  [160, "max-sm:@max-[160px]:hidden"],
  [200, "max-sm:@max-[200px]:hidden"],
  [240, "max-sm:@max-[240px]:hidden"],
  [280, "max-sm:@max-[280px]:hidden"],
  [320, "max-sm:@max-[320px]:hidden"],
  [360, "max-sm:@max-[360px]:hidden"],
  [420, "max-sm:@max-[420px]:hidden"],
  [480, "max-sm:@max-[480px]:hidden"],
  [560, "max-sm:@max-[560px]:hidden"],
  [640, "max-sm:hidden"],
];

function labelExtent(label: AxisLabel) {
  const width = label.text.length * NARROW_CHAR_PX;
  if (label.anchor === "start") return { left: 0, right: width };
  if (label.anchor === "end") return { left: width, right: 0 };
  return { left: width / 2, right: width / 2 };
}

/** The narrowest plot, in px, at which no two neighbouring labels overlap. */
function fitWidth(labels: readonly AxisLabel[], order: readonly number[]): number {
  let width = 0;
  for (let index = 1; index < order.length; index += 1) {
    const a = labels[order[index - 1]!]!;
    const b = labels[order[index]!]!;
    const span = b.position - a.position;
    const need = labelExtent(a).right + labelExtent(b).left + NARROW_LABEL_GAP;
    width = Math.max(width, span > 0 ? need / span : Infinity);
  }
  return width;
}

/** Every other label, always keeping the first and the last. */
function halve(order: readonly number[]): number[] {
  const kept = order.filter((_, index) => index % 2 === 0);
  const last = order[order.length - 1]!;
  if (kept[kept.length - 1] !== last) {
    // The last label is kept in place of its neighbour, which would crowd it.
    if (kept.length > 1) kept.pop();
    kept.push(last);
  }
  return kept;
}

/**
 * For each axis label (sorted by position), the class that hides it on a phone
 * when the plot is too narrow for it, or `undefined` when it always shows.
 * Labels are dropped in rounds (every other one, keeping the first and last)
 * until the rest fit; the chart needs an `@container` around its plot.
 */
export function narrowLabelClasses(labels: readonly AxisLabel[]): (string | undefined)[] {
  const rounds: { dropped: number[]; width: number }[] = [];
  let order = labels.map((_, index) => index);
  while (order.length > 2) {
    const next = halve(order);
    rounds.push({
      dropped: order.filter((index) => !next.includes(index)),
      width: fitWidth(labels, order),
    });
    order = next;
  }
  // A label dropped in an early round must hide at least wherever a later round hides.
  for (let round = rounds.length - 2; round >= 0; round -= 1) {
    rounds[round]!.width = Math.max(rounds[round]!.width, rounds[round + 1]!.width);
  }
  const classes: (string | undefined)[] = labels.map(() => undefined);
  for (const { dropped, width } of rounds) {
    if (width < NARROW_HIDE_CLASSES[0]![0]) continue;
    const hide =
      NARROW_HIDE_CLASSES.find(([threshold]) => threshold >= width)?.[1] ??
      NARROW_HIDE_CLASSES[NARROW_HIDE_CLASSES.length - 1]![1];
    for (const index of dropped) classes[index] = hide;
  }
  return classes;
}

/** Percentage string for SVG coordinates, rounded to keep markup small. */
export function pct(fraction: number): string {
  return `${Math.round(fraction * 10_000) / 100}%`;
}

/** Clamps a fraction into 0..1. */
export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

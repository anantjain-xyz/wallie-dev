import { formatRelativeTimestamp } from "@/components/shared/time-format";

/**
 * One set of formatters for Insights numbers, durations, money and UTC dates.
 *
 * A missing measurement is `null` (or `undefined`, or a non-finite number) and
 * always formats as {@link UNAVAILABLE}: never "0", "$0.00" or a blank cell,
 * because Insights must not present an unknown value as a real one.
 */
export const UNAVAILABLE = "unavailable";

/** A measured number, or `null` when it was not measured. */
export type Measure = number | null | undefined;

/**
 * Value formats shared by charts, tiles and tables.
 * - `int`: whole count, grouped ("1,234")
 * - `num`: up to one decimal ("12.5")
 * - `compact`: three significant digits with K/M ("2.05M")
 * - `pct` / `pct1`: a 0..1 ratio as "86%" / "86.1%"
 * - `pts`: a ratio difference as percentage points ("2.8 pts")
 * - `dur` / `durPrecise`: seconds as "1d 4h" / "54m 43s"
 * - `usd`: dollars ("$0.31", "$148.20")
 * - `tok`: token count ("212K", "2.05M")
 * - `score`: two decimals ("0.86")
 */
export type ValueFormat =
  | "compact"
  | "dur"
  | "durPrecise"
  | "int"
  | "num"
  | "pct"
  | "pct1"
  | "pts"
  | "score"
  | "tok"
  | "usd";

export function isAvailable(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Reads a number or a Postgres decimal string; anything unparseable is unavailable. */
export function toMeasure(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

const MINUS = "−";
const grouped = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

function signed(value: number, text: (magnitude: number) => string) {
  const out = text(Math.abs(value));
  // Rounding can turn a tiny negative into "0"; never print "−0".
  return value < 0 && /[1-9]/.test(out) ? `${MINUS}${out}` : out;
}

export function formatCount(value: Measure): string {
  if (!isAvailable(value)) return UNAVAILABLE;
  return signed(value, (v) => grouped.format(Math.round(v)));
}

export function formatNumber(value: Measure, { digits = 1 }: { digits?: number } = {}): string {
  if (!isAvailable(value)) return UNAVAILABLE;
  const format =
    digits === 1 ? oneDecimal : new Intl.NumberFormat("en-US", { maximumFractionDigits: digits });
  return signed(value, (v) => format.format(v));
}

function trimZeros(text: string) {
  return text.includes(".") ? text.replace(/\.?0+$/, "") : text;
}

/** Three significant digits with K / M / B: 980, 12.5K, 212K, 2.05M. */
export function formatCompact(value: Measure): string {
  if (!isAvailable(value)) return UNAVAILABLE;
  return signed(value, (v) => {
    if (v < 1_000) return grouped.format(Math.round(v));
    const [unit, divisor] = v >= 999_500_000 ? ["B", 1e9] : v >= 999_500 ? ["M", 1e6] : ["K", 1e3];
    return `${trimZeros((v / divisor).toPrecision(3))}${unit}`;
  });
}

export const formatTokens = formatCompact;

/** A 0..1 ratio as a percentage: 0.861 → "86%" (or "86.1%" with `digits: 1`). */
export function formatPercent(ratio: Measure, { digits = 0 }: { digits?: number } = {}): string {
  if (!isAvailable(ratio)) return UNAVAILABLE;
  return signed(ratio, (v) => `${trimZeros((v * 100).toFixed(digits))}%`);
}

/** Basis points (10,000 = 100%), as several Insights RPCs return them. */
export function formatPercentFromBps(bps: Measure, options: { digits?: number } = {}): string {
  return formatPercent(isAvailable(bps) ? bps / 10_000 : null, options);
}

/** A difference between two ratios, in percentage points: 0.028 → "2.8 pts". */
export function formatPoints(delta: Measure, { digits = 1 }: { digits?: number } = {}): string {
  if (!isAvailable(delta)) return UNAVAILABLE;
  return signed(delta, (v) => {
    const text = trimZeros((v * 100).toFixed(digits));
    return `${text} ${text === "1" ? "pt" : "pts"}`;
  });
}

export type UsdPrecision = "auto" | "cents" | "compact";

/**
 * Dollars from a number or a Postgres decimal string.
 * `auto`: cents, with up to four decimals below one cent ("$0.0042") and whole
 * dollars from $10,000. `cents`: always two decimals. `compact`: axis ticks ("$1.2K").
 */
export function formatUsd(
  value: number | string | null | undefined,
  { digits, precision = "auto" }: { digits?: number; precision?: UsdPrecision } = {},
): string {
  const amount = toMeasure(value);
  if (amount === null) return UNAVAILABLE;
  return signed(amount, (v) => {
    if (digits !== undefined) {
      return `$${v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits })}`;
    }
    if (precision === "compact" && v >= 1_000) return `$${formatCompact(v)}`;
    if (precision === "auto" && v > 0 && v < 0.01) {
      const small = trimZeros(v.toFixed(4));
      return small === "0" ? "<$0.0001" : `$${small}`;
    }
    if (precision === "auto" && v >= 10_000) return `$${grouped.format(Math.round(v))}`;
    return `$${v.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
  });
}

export type DurationStyle = "precise" | "short";

const pad2 = (value: number) => String(value).padStart(2, "0");

/**
 * Seconds on one unit ladder (s, m, h, d), at most two units.
 * `short` (charts, tiles): "45s", "12m", "1h 5m", "1d 4h".
 * `precise` (run tables): "45s", "12m 04s", "1h 09m", "1d 04h".
 */
export function formatDuration(
  seconds: Measure,
  { style = "short" }: { style?: DurationStyle } = {},
): string {
  if (!isAvailable(seconds)) return UNAVAILABLE;
  return signed(seconds, (raw) => {
    const total = Math.round(raw);
    if (total < 60) return `${total}s`;
    const second = style === "precise" ? (s: number) => pad2(s) : (s: number) => String(s);
    if (total < 3_600) {
      if (style === "short") {
        const minutes = Math.round(total / 60);
        return minutes === 60 ? "1h" : `${minutes}m`;
      }
      return `${Math.floor(total / 60)}m ${second(total % 60)}s`;
    }
    if (total < 86_400) {
      let hours = Math.floor(total / 3_600);
      let minutes =
        style === "short" ? Math.round((total % 3_600) / 60) : Math.floor((total % 3_600) / 60);
      if (minutes === 60) {
        hours += 1;
        minutes = 0;
      }
      if (hours === 24) return "1d";
      return minutes || style === "precise" ? `${hours}h ${second(minutes)}m` : `${hours}h`;
    }
    let days = Math.floor(total / 86_400);
    let hours =
      style === "short"
        ? Math.round((total % 86_400) / 3_600)
        : Math.floor((total % 86_400) / 3_600);
    if (hours === 24) {
      days += 1;
      hours = 0;
    }
    return hours || style === "precise" ? `${days}d ${second(hours)}h` : `${days}d`;
  });
}

export function formatDurationMs(ms: Measure, options: { style?: DurationStyle } = {}): string {
  return formatDuration(isAvailable(ms) ? ms / 1000 : null, options);
}

export function formatScore(value: Measure, { digits = 2 }: { digits?: number } = {}): string {
  if (!isAvailable(value)) return UNAVAILABLE;
  return signed(value, (v) => v.toFixed(digits));
}

/** Formats a value for display in a cell, tile, tooltip or table twin. */
export function formatValue(value: Measure, format: ValueFormat = "num"): string {
  switch (format) {
    case "int":
      return formatCount(value);
    case "num":
      return formatNumber(value);
    case "compact":
    case "tok":
      return formatCompact(value);
    case "pct":
      return formatPercent(value);
    case "pct1":
      return formatPercent(value, { digits: 1 });
    case "pts":
      return formatPoints(value);
    case "dur":
      return formatDuration(value);
    case "durPrecise":
      return formatDuration(value, { style: "precise" });
    case "usd":
      return formatUsd(value);
    case "score":
      return formatScore(value);
  }
}

/** Shorter variant for axis ticks: compact counts and money, short durations. */
export function formatTick(value: number, format: ValueFormat = "num"): string {
  switch (format) {
    case "int":
    case "num":
      return Math.abs(value) >= 10_000 ? formatCompact(value) : formatNumber(value);
    case "usd":
      return formatUsd(value, { precision: "compact" });
    case "durPrecise":
      return formatDuration(value);
    case "pct1":
      return formatPercent(value);
    default:
      return formatValue(value, format);
  }
}

/* ------------------------------------------------------------------ dates */

/** An ISO timestamp, epoch milliseconds or a Date. */
export type DateInput = Date | number | string | null | undefined;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** "2 Dec" */
export function formatUtcDay(value: DateInput): string {
  const date = toDate(value);
  if (!date) return UNAVAILABLE;
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

/** "2 Dec 2026" */
export function formatUtcDate(value: DateInput): string {
  const date = toDate(value);
  if (!date) return UNAVAILABLE;
  return `${formatUtcDay(date)} ${date.getUTCFullYear()}`;
}

/** "Thu 26", for day columns inside a short window. */
export function formatUtcWeekday(value: DateInput): string {
  const date = toDate(value);
  if (!date) return UNAVAILABLE;
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()}`;
}

/** "14:05", or "13:45:40" with `seconds`. No zone suffix: say "UTC" once nearby. */
export function formatUtcTime(value: DateInput, { seconds = false }: { seconds?: boolean } = {}) {
  const date = toDate(value);
  if (!date) return UNAVAILABLE;
  const time = `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}`;
  return seconds ? `${time}:${pad2(date.getUTCSeconds())}` : time;
}

/** "2 Dec, 14:05 UTC"; `year: true` gives "2 Dec 2026, 14:05 UTC". */
export function formatUtcDateTime(
  value: DateInput,
  { seconds = false, year = false }: { seconds?: boolean; year?: boolean } = {},
): string {
  const date = toDate(value);
  if (!date) return UNAVAILABLE;
  const day = year ? formatUtcDate(date) : formatUtcDay(date);
  return `${day}, ${formatUtcTime(date, { seconds })} UTC`;
}

/**
 * A reporting window: "2 Nov to 1 Dec 2026, UTC". With `endExclusive` (the
 * Analytics `to` parameter), the last day shown is the day before `to`.
 * The first year is printed only when the window crosses a year.
 */
export function formatUtcRange(
  from: DateInput,
  to: DateInput,
  { endExclusive = false }: { endExclusive?: boolean } = {},
): string {
  const start = toDate(from);
  const rawEnd = toDate(to);
  if (!start || !rawEnd) return UNAVAILABLE;
  const end = endExclusive ? new Date(rawEnd.getTime() - 86_400_000) : rawEnd;
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  return `${sameYear ? formatUtcDay(start) : formatUtcDate(start)} to ${formatUtcDate(end)}, UTC`;
}

/** "3m ago"; reuses the app-wide relative formatter. */
export function formatRelativeAge(value: string, now: number | string): string {
  return formatRelativeTimestamp(value, now);
}

import { describe, expect, it } from "vitest";

import {
  formatCompact,
  formatCount,
  formatDuration,
  formatDurationMs,
  formatNumber,
  formatPercent,
  formatPercentFromBps,
  formatPoints,
  formatScore,
  formatTick,
  formatTokens,
  formatUsd,
  formatUtcDate,
  formatUtcDateTime,
  formatUtcDay,
  formatUtcRange,
  formatUtcTime,
  formatUtcWeekday,
  formatValue,
  isAvailable,
  toMeasure,
  UNAVAILABLE,
  type ValueFormat,
} from "./format";

const FORMATS: ValueFormat[] = [
  "compact",
  "dur",
  "durPrecise",
  "int",
  "num",
  "pct",
  "pct1",
  "pts",
  "score",
  "tok",
  "usd",
];

describe("unavailable values", () => {
  it.each(FORMATS)("formats null, undefined and NaN as unavailable in %s", (format) => {
    expect(formatValue(null, format)).toBe(UNAVAILABLE);
    expect(formatValue(undefined, format)).toBe(UNAVAILABLE);
    expect(formatValue(Number.NaN, format)).toBe(UNAVAILABLE);
    expect(formatValue(Number.POSITIVE_INFINITY, format)).toBe(UNAVAILABLE);
  });

  it("formats a real zero as zero", () => {
    expect(formatValue(0, "int")).toBe("0");
    expect(formatValue(0, "usd")).toBe("$0.00");
    expect(formatValue(0, "pct")).toBe("0%");
    expect(formatValue(0, "dur")).toBe("0s");
  });

  it("reads decimal strings and rejects junk", () => {
    expect(toMeasure("12.50")).toBe(12.5);
    expect(toMeasure(" ")).toBeNull();
    expect(toMeasure("n/a")).toBeNull();
    expect(toMeasure(null)).toBeNull();
    expect(isAvailable(3)).toBe(true);
    expect(isAvailable("3")).toBe(false);
  });

  it("formats unknown dates as unavailable", () => {
    expect(formatUtcDay(null)).toBe(UNAVAILABLE);
    expect(formatUtcDateTime("not a date")).toBe(UNAVAILABLE);
    expect(formatUtcRange(null, "2026-01-01")).toBe(UNAVAILABLE);
  });
});

describe("numbers", () => {
  it("groups counts and keeps one decimal for plain numbers", () => {
    expect(formatCount(1234.4)).toBe("1,234");
    expect(formatCount(-12)).toBe("−12");
    expect(formatNumber(2.46)).toBe("2.5");
    expect(formatNumber(2.456, { digits: 2 })).toBe("2.46");
  });

  it("compacts to three significant digits", () => {
    expect(formatCompact(980)).toBe("980");
    expect(formatCompact(12_500)).toBe("12.5K");
    expect(formatCompact(212_000)).toBe("212K");
    expect(formatCompact(2_048_000)).toBe("2.05M");
    expect(formatCompact(6_000_000)).toBe("6M");
    expect(formatCompact(999_999)).toBe("1M");
    expect(formatTokens(1_840_000)).toBe("1.84M");
  });

  it("formats ratios as percentages and points", () => {
    expect(formatPercent(0.861)).toBe("86%");
    expect(formatPercent(0.861, { digits: 1 })).toBe("86.1%");
    expect(formatPercent(0.5, { digits: 1 })).toBe("50%");
    expect(formatPercentFromBps(8_610)).toBe("86%");
    expect(formatPoints(0.028)).toBe("2.8 pts");
    expect(formatPoints(0.01)).toBe("1 pt");
    expect(formatPoints(-0.05)).toBe("−5 pts");
  });

  it("never prints a negative zero", () => {
    expect(formatPercent(-0.001)).toBe("0%");
    expect(formatCount(-0.2)).toBe("0");
  });

  it("formats dollars from numbers and decimal strings", () => {
    expect(formatUsd(0.31)).toBe("$0.31");
    expect(formatUsd("148.2")).toBe("$148.20");
    expect(formatUsd(0.0042)).toBe("$0.0042");
    expect(formatUsd(0.00001)).toBe("<$0.0001");
    expect(formatUsd(12_345.6)).toBe("$12,346");
    expect(formatUsd(1_234.5, { precision: "cents" })).toBe("$1,234.50");
    expect(formatUsd(1_200, { precision: "compact" })).toBe("$1.2K");
    expect(formatUsd("")).toBe(UNAVAILABLE);
  });

  it("formats scores with two decimals", () => {
    expect(formatScore(0.8567)).toBe("0.86");
  });
});

describe("durations", () => {
  it("uses one unit ladder with at most two units", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(720)).toBe("12m");
    expect(formatDuration(3_570)).toBe("1h");
    expect(formatDuration(3_900)).toBe("1h 5m");
    expect(formatDuration(7_200)).toBe("2h");
    expect(formatDuration(86_400 + 4 * 3_600)).toBe("1d 4h");
    expect(formatDuration(86_400 * 2)).toBe("2d");
  });

  it("keeps seconds in the precise style", () => {
    expect(formatDuration(3_283, { style: "precise" })).toBe("54m 43s");
    expect(formatDuration(185, { style: "precise" })).toBe("3m 05s");
    expect(formatDuration(4_140, { style: "precise" })).toBe("1h 09m");
    expect(formatDuration(30, { style: "precise" })).toBe("30s");
    expect(formatValue(3_283, "durPrecise")).toBe("54m 43s");
  });

  it("converts milliseconds", () => {
    expect(formatDurationMs(90_000)).toBe("2m");
    expect(formatDurationMs(null)).toBe(UNAVAILABLE);
  });
});

describe("axis ticks", () => {
  it("shortens money and large counts", () => {
    expect(formatTick(2_500, "usd")).toBe("$2.5K");
    expect(formatTick(0.25, "usd")).toBe("$0.25");
    expect(formatTick(20_000, "int")).toBe("20K");
    expect(formatTick(0.8, "pct1")).toBe("80%");
    expect(formatTick(900, "durPrecise")).toBe("15m");
  });
});

describe("UTC dates", () => {
  const instant = "2026-12-02T14:05:09Z";

  it("formats days, dates and times in UTC", () => {
    expect(formatUtcDay(instant)).toBe("2 Dec");
    expect(formatUtcDate(instant)).toBe("2 Dec 2026");
    expect(formatUtcWeekday(instant)).toBe("Wed 2");
    expect(formatUtcTime(instant)).toBe("14:05");
    expect(formatUtcTime(instant, { seconds: true })).toBe("14:05:09");
    expect(formatUtcDateTime(instant)).toBe("2 Dec, 14:05 UTC");
    expect(formatUtcDateTime(Date.parse(instant), { year: true })).toBe("2 Dec 2026, 14:05 UTC");
  });

  it("does not shift across midnight in other zones", () => {
    expect(formatUtcDay("2026-12-02T23:30:00Z")).toBe("2 Dec");
    expect(formatUtcDay("2026-12-03T00:30:00+02:00")).toBe("2 Dec");
  });

  it("formats a window, honouring an exclusive end", () => {
    expect(formatUtcRange("2026-11-02", "2026-12-02", { endExclusive: true })).toBe(
      "2 Nov to 1 Dec 2026, UTC",
    );
    expect(formatUtcRange("2025-12-20", "2026-01-05")).toBe("20 Dec 2025 to 5 Jan 2026, UTC");
  });
});

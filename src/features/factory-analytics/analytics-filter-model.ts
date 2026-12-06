import type { applyAnalyticsFields } from "./analytics-navigation";

/** The filter changes the bar and the phone sheet write to the URL. */
export type AnalyticsFilterChanges = Parameters<typeof applyAnalyticsFields>[0];

export type AnalyticsPreset = {
  value: string;
  label: string;
  href: string;
  days: number;
  /** The `from` / `to` this preset writes (both omitted for the default 30 days). */
  changes: { from?: string; to?: string };
  /** "6 Nov to 5 Dec 2026, UTC". */
  rangeLabel: string;
};

export const ALL_ENVIRONMENTS = "__all__";
const DAY_MS = 86_400_000;

export function shiftDay(day: string, days: number) {
  return new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Checks a custom range given as first and last day (inclusive). */
export function checkCustomRange(
  first: string,
  last: string,
): { ok: true; days: number } | { ok: false; error: string } {
  if (!first || !last || last < first)
    return { ok: false, error: "Choose a first day on or before the last day." };
  const days = (Date.parse(shiftDay(last, 1)) - Date.parse(first)) / DAY_MS;
  if (days > 366) return { ok: false, error: "Choose 366 days or fewer." };
  return { ok: true, days };
}

/**
 * The phone summary row, in words: "Last 30 days · vs previous period", plus
 * the deploy environment when one is set.
 */
export function analyticsFilterSummary({
  preset,
  rangeLabel,
  days,
  comparing,
  environment,
}: {
  preset: string;
  rangeLabel: string;
  days: number;
  comparing: boolean;
  environment?: string;
}) {
  const unit = days === 1 ? "day" : "days";
  const custom = preset === "custom";
  return [
    custom ? rangeLabel : `Last ${days} ${unit}`,
    // A preset already says how long the period is.
    comparing ? (custom ? `vs previous ${days} ${unit}` : "vs previous period") : "No comparison",
    ...(environment ? [environment] : []),
  ].join(" · ");
}

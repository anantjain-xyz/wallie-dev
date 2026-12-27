import type { applyAnalyticsFields } from "./analytics-navigation";

/** The filter changes the bar and the phone sheet write to the URL. */
export type AnalyticsFilterChanges = Parameters<typeof applyAnalyticsFields>[0];

export type AnalyticsPreset = {
  value: string;
  label: string;
  href: string;
  days: number;
  /** The `from` / `to` this preset writes (both omitted for the default period). */
  changes: { from?: string; to?: string };
  /** "6 Nov to 5 Dec 2026, UTC". */
  rangeLabel: string;
};

/** The period a report covers when the URL names no dates: the last 7 days, UTC. */
export const DEFAULT_ANALYTICS_DAYS = 7;
/** The preset that writes no dates. */
export const DEFAULT_ANALYTICS_PRESET = `${DEFAULT_ANALYTICS_DAYS}d`;

export const ALL_ENVIRONMENTS = "__all__";
export const DAY_MS = 86_400_000;
export const MAX_ANALYTICS_DAYS = 366;

export type AnalyticsEnvironmentControl = {
  /** Saved and listed environments to choose from, without the "All" option. */
  options: { label: string; value: string }[];
  /**
   * Whether to show the control at all: only when it can narrow the report
   * (two or more recorded environments) or the URL already names one.
   */
  visible: boolean;
  /** The URL names an environment this factory has no recorded deployments for. */
  missing: boolean;
  /** The list couldn't load; worth saying only while the control is shown. */
  unavailable: boolean;
};

/**
 * The deploy environment control's state. `environments` is null when the
 * list couldn't load; `environment` is the URL's `environment` ("" for none).
 * A saved environment is always offered, so the URL contract never changes.
 */
export function analyticsEnvironmentControl(
  environments: readonly string[] | null,
  environment: string,
): AnalyticsEnvironmentControl {
  const missing = Boolean(environment && environments && !environments.includes(environment));
  const visible = Boolean(environment) || (environments?.length ?? 0) > 1;
  return {
    options: [
      ...(environment && (missing || !environments)
        ? [{ label: missing ? "Saved environment (not listed)" : environment, value: environment }]
        : []),
      ...(environments ?? []).map((value) => ({ label: value, value })),
    ],
    visible,
    missing,
    unavailable: visible && environments === null,
  };
}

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
  if (days > MAX_ANALYTICS_DAYS) return { ok: false, error: "Choose 366 days or fewer." };
  return { ok: true, days };
}

/**
 * The phone summary row, in words: "Last 7 days · vs previous period", plus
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

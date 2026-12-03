"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition, type ReactNode } from "react";

import { FilterBar, SegmentedControl } from "@/components/insights/filter-bar";
import { FilterSelect } from "@/components/insights/filter-select";
import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";
import { cn } from "@/lib/utils";

import { analyticsFieldsHref, applyAnalyticsFields } from "./analytics-navigation";

type Fields = Record<string, string | undefined>;
export type AnalyticsPreset = { value: string; label: string; href: string };

const ALL_ENVIRONMENTS = "__all__";
const DAY_MS = 86_400_000;

function shiftDay(day: string, days: number) {
  return new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The one filter row: period presets (links), a custom range, comparison and
 * deploy environment. Every change writes the same URL parameters the page has
 * always used (`from`, `to` exclusive, `compare`, `environment`), so saved links
 * and exports keep working.
 */
export function AnalyticsFilterBar({
  action,
  core,
  scorer,
  presets,
  preset,
  rangeLabel,
  days,
  environments,
  comparing,
  freshness,
}: {
  action: string;
  core: Fields;
  scorer: Fields;
  presets: readonly AnalyticsPreset[];
  /** The selected preset, or "custom". */
  preset: string;
  rangeLabel: string;
  days: number;
  environments: string[] | null;
  /** Whether this report compares with the previous period (by default or by choice). */
  comparing: boolean;
  freshness?: ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [customOpen, setCustomOpen] = useState(false);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const formId = useId();
  const environment = core.environment ?? "";
  const missingEnvironment = Boolean(
    environment && environments && !environments.includes(environment),
  );
  const href = (changes: Parameters<typeof applyAnalyticsFields>[0]) =>
    analyticsFieldsHref(action, applyAnalyticsFields(changes, core, {}, scorer));
  const go = (next: string) => startTransition(() => router.push(next, { scroll: false }));

  const environmentOptions = [
    { label: "All", value: ALL_ENVIRONMENTS },
    ...(environment && (missingEnvironment || !environments)
      ? [
          {
            label: missingEnvironment ? "Saved environment (not listed)" : environment,
            value: environment,
          },
        ]
      : []),
    ...(environments ?? []).map((value) => ({ label: value, value })),
  ];

  return (
    <FilterBar
      className={cn(pending && "opacity-80")}
      freshness={
        <>
          {freshness}
          {missingEnvironment ? (
            <p className="text-xs leading-4 text-muted">
              The saved environment <code className="break-all">{environment}</code> has no recorded
              deployments for this factory.{" "}
              <a
                className="text-accent underline underline-offset-2"
                href={href({ environment: undefined })}
              >
                Clear environment
              </a>
            </p>
          ) : null}
          {environments === null ? (
            <p className="text-xs leading-4 text-muted">
              Couldn’t load deploy environments.{" "}
              <button
                className="cursor-pointer text-accent underline underline-offset-2"
                disabled={pending}
                onClick={() => startTransition(() => router.refresh())}
                type="button"
              >
                Try again
              </button>
            </p>
          ) : null}
        </>
      }
      label="Reporting filters"
    >
      <SegmentedControl
        items={[
          ...presets,
          { value: "custom", label: "Custom", expanded: customOpen, controls: formId },
        ]}
        label="Period"
        onValueChange={(value) => {
          if (value === "custom") setCustomOpen((open) => !open);
        }}
        // The applied period stays selected while the form is open; it changes
        // only when a range is applied.
        value={preset}
      />
      <span aria-live="polite" className="type-secondary whitespace-nowrap text-muted">
        {rangeLabel}
      </span>
      {customOpen ? (
        <form
          aria-label="Custom dates"
          className="flex flex-wrap items-center gap-2"
          id={formId}
          // A new applied range (a preset, say) resets the inputs to it.
          key={`${core.from ?? ""}/${core.to ?? ""}`}
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const first = form.get("from")?.toString() ?? "";
            const last = form.get("last")?.toString() ?? "";
            if (!first || !last || last < first) {
              setRangeError("Choose a first day on or before the last day.");
              return;
            }
            const to = shiftDay(last, 1);
            if ((Date.parse(to) - Date.parse(first)) / DAY_MS > 366) {
              setRangeError("Choose 366 days or fewer.");
              return;
            }
            setRangeError(null);
            setCustomOpen(false);
            go(href({ from: first, to }));
          }}
        >
          <label className="flex items-center gap-1.5 text-xs text-muted">
            First day
            <input
              aria-describedby={rangeError ? `${formId}-error` : undefined}
              aria-invalid={rangeError ? true : undefined}
              className={cn("ui-input w-auto py-0", FILTER_CONTROL_CLASS)}
              defaultValue={core.from}
              name="from"
              required
              type="date"
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted">
            Last day
            <input
              aria-describedby={rangeError ? `${formId}-error` : undefined}
              aria-invalid={rangeError ? true : undefined}
              className={cn("ui-input w-auto py-0", FILTER_CONTROL_CLASS)}
              defaultValue={core.to ? shiftDay(core.to, -1) : undefined}
              name="last"
              required
              type="date"
            />
          </label>
          <button
            className={cn("ui-button shrink-0 px-3 py-0", FILTER_CONTROL_CLASS)}
            disabled={pending}
            type="submit"
          >
            Apply dates
          </button>
          {rangeError ? (
            <span className="text-xs text-danger" id={`${formId}-error`} role="alert">
              {rangeError}
            </span>
          ) : null}
        </form>
      ) : null}
      <FilterSelect
        label="Compare"
        onValueChange={(value) => go(href({ compare: value }))}
        options={[
          { label: `Previous ${days} ${days === 1 ? "day" : "days"}`, value: "previous" },
          { label: "Off", value: "off" },
        ]}
        value={comparing ? "previous" : "off"}
      />
      <FilterSelect
        label="Deploy environment"
        onValueChange={(value) =>
          go(href({ environment: value === ALL_ENVIRONMENTS ? undefined : value }))
        }
        options={environmentOptions}
        value={environment || ALL_ENVIRONMENTS}
      />
    </FilterBar>
  );
}

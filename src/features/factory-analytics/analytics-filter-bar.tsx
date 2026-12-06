"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type ReactNode } from "react";

import { FilterBar, SegmentedControl } from "@/components/insights/filter-bar";
import { FilterSelect } from "@/components/insights/filter-select";
import { SlidersIcon } from "@/components/shared/icons/sliders-icon";
import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";
import { cn } from "@/lib/utils";

import {
  ALL_ENVIRONMENTS,
  type AnalyticsFilterChanges,
  type AnalyticsPreset,
  analyticsFilterSummary,
  checkCustomRange,
  shiftDay,
} from "./analytics-filter-model";
import { analyticsFieldsHref, applyAnalyticsFields } from "./analytics-navigation";

export type { AnalyticsPreset } from "./analytics-filter-model";

type Fields = Record<string, string | undefined>;

// Phones only, after a tap: the sheet's code loads on first open.
const AnalyticsFilterSheet = dynamic(
  () => import("./analytics-filter-sheet").then((mod) => mod.AnalyticsFilterSheet),
  { ssr: false },
);

/**
 * The one filter row: period presets (links), a custom range, comparison and
 * deploy environment. Every change writes the same URL parameters the page has
 * always used (`from`, `to` exclusive, `compare`, `environment`), so saved links
 * and exports keep working.
 *
 * Below `sm` the controls give way to one summary row ("Last 30 days · vs
 * previous 30 days") that opens them in a bottom sheet, with Export beside it.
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
  exportMenu,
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
  /** The Export control, shown on the phone summary row (the page header has it from `sm`). */
  exportMenu?: ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [customOpen, setCustomOpen] = useState(false);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetLoaded, setSheetLoaded] = useState(false);
  const summaryButton = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const environment = core.environment ?? "";
  const missingEnvironment = Boolean(
    environment && environments && !environments.includes(environment),
  );
  const href = (changes: AnalyticsFilterChanges) =>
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
      <div className="flex w-full min-w-0 items-center gap-2 sm:hidden">
        <button
          aria-expanded={sheetOpen}
          aria-haspopup="dialog"
          className="ui-button min-h-11 min-w-0 flex-1 justify-start gap-2 px-3 py-1.5 text-left text-sm"
          data-analytics-filter-summary=""
          onClick={() => {
            setSheetLoaded(true);
            setSheetOpen(true);
          }}
          ref={summaryButton}
          type="button"
        >
          <SlidersIcon className="h-4 w-4 shrink-0 text-muted" />
          <span className="min-w-0">
            <span className="sr-only">Filters: </span>
            {analyticsFilterSummary({
              preset,
              rangeLabel,
              days,
              comparing,
              environment: environment || undefined,
            })}
          </span>
        </button>
        {exportMenu}
      </div>
      {sheetLoaded ? (
        <AnalyticsFilterSheet
          comparing={comparing}
          core={core}
          days={days}
          environmentOptions={environmentOptions}
          environmentsUnavailable={environments === null}
          onApply={(changes) => {
            setSheetOpen(false);
            go(href(changes));
          }}
          onOpenChange={setSheetOpen}
          open={sheetOpen}
          preset={preset}
          presets={presets}
          rangeLabel={rangeLabel}
          returnFocus={summaryButton}
        />
      ) : null}
      <div className="contents max-sm:hidden">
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
              const range = checkCustomRange(first, last);
              if (!range.ok) {
                setRangeError(range.error);
                return;
              }
              setRangeError(null);
              setCustomOpen(false);
              go(href({ from: first, to: shiftDay(last, 1) }));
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
      </div>
    </FilterBar>
  );
}

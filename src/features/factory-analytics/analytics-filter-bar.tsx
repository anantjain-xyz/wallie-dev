"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type ReactNode } from "react";

import { FilterBar, FilterChip, SegmentedControl } from "@/components/insights/filter-bar";
import { FilterSelect } from "@/components/insights/filter-select";
import { SlidersIcon } from "@/components/shared/icons/sliders-icon";
import { Button } from "@/components/ui/button";
import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";
import { cn } from "@/lib/utils";

import {
  ALL_ENVIRONMENTS,
  type AnalyticsFilterChanges,
  type AnalyticsPreset,
  analyticsEnvironmentControl,
  analyticsFilterSummary,
  checkCustomRange,
  shiftDay,
} from "./analytics-filter-model";
import { analyticsFieldsHref, applyAnalyticsFields } from "./analytics-navigation";

type Fields = Record<string, string | undefined>;

// Phones only, after a tap: the sheet's code loads on first open.
const AnalyticsFilterSheet = dynamic(
  () => import("./analytics-filter-sheet").then((mod) => mod.AnalyticsFilterSheet),
  { ssr: false },
);

/**
 * The one borderless filter row: period presets (links), a custom range, a
 * comparison toggle and, only when it can narrow the report, the deploy
 * environment. Every change writes the same URL parameters the page has always
 * used (`from`, `to` exclusive, `compare`, `environment`), so saved links and
 * exports keep working.
 *
 * Below `sm` the controls give way to one summary row ("Last 7 days · No
 * comparison") that opens them in a bottom sheet, with Export beside it.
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
  /** Recorded deploy environments, or null when the list couldn't load. */
  environments: string[] | null;
  /** Whether this report compares with the previous period. */
  comparing: boolean;
  /** The Export control, shown on the phone summary row (the page header has it from `sm`). */
  exportMenu?: ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [requested, setRequested] = useState<AnalyticsFilterChanges>({});
  const [customOpen, setCustomOpen] = useState(false);
  const [rejectedRange, setRejectedRange] = useState<{ key: string; error: string } | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetLoaded, setSheetLoaded] = useState(false);
  const summaryButton = useRef<HTMLButtonElement>(null);
  const formId = useId();
  // A new applied range (a preset, say) resets the date inputs to it, and drops their error.
  const rangeKey = `${core.from ?? ""}/${core.to ?? ""}`;
  const rangeError = rejectedRange?.key === rangeKey ? rejectedRange.error : null;
  const environment = core.environment ?? "";
  const environmentControl = analyticsEnvironmentControl(environments, environment);
  // Until a requested filter has loaded, `core` still holds the old ones, so the
  // next choice starts from what was requested.
  const withRequested = (changes: AnalyticsFilterChanges) =>
    pending ? { ...requested, ...changes } : changes;
  const href = (changes: AnalyticsFilterChanges) =>
    analyticsFieldsHref(action, applyAnalyticsFields(withRequested(changes), core, scorer));
  const go = (changes: AnalyticsFilterChanges) => {
    setRequested(withRequested(changes));
    startTransition(() => router.push(href(changes), { scroll: false }));
  };

  const environmentOptions = [
    { label: "All", value: ALL_ENVIRONMENTS },
    ...environmentControl.options,
  ];
  const unit = days === 1 ? "day" : "days";

  return (
    <FilterBar
      className={cn(pending && "opacity-80")}
      freshness={
        <>
          {environmentControl.missing ? (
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
          {environmentControl.unavailable ? (
            <p className="text-xs leading-4 text-muted">
              Couldn’t load deploy environments.{" "}
              <button
                // The 44px touch target overhangs the line instead of growing it.
                className="cursor-pointer max-md:-my-3.5 pointer-coarse:-my-3.5 text-accent underline underline-offset-2"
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
      variant="plain"
    >
      <div className="flex w-full min-w-0 items-center gap-2 sm:hidden">
        <Button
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
        </Button>
        {exportMenu}
      </div>
      {sheetLoaded ? (
        <AnalyticsFilterSheet
          core={core}
          days={days}
          environmentOptions={environmentControl.visible ? environmentOptions : []}
          environmentsUnavailable={environmentControl.unavailable}
          onApply={(changes) => {
            setSheetOpen(false);
            go(changes);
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
            ...presets.map((item) => (pending ? { ...item, href: href(item.changes) } : item)),
            { value: "custom", label: "Custom", expanded: customOpen, controls: formId },
          ]}
          label="Period"
          onValueChange={(value) => {
            if (value !== "custom") return;
            setRejectedRange(null);
            setCustomOpen((open) => !open);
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
            key={rangeKey}
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const first = form.get("from")?.toString() ?? "";
              const last = form.get("last")?.toString() ?? "";
              const range = checkCustomRange(first, last);
              if (!range.ok) {
                setRejectedRange({ key: rangeKey, error: range.error });
                return;
              }
              setRejectedRange(null);
              setCustomOpen(false);
              go({ from: first, to: shiftDay(last, 1) });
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
            <Button
              className={cn("ui-button shrink-0 px-3 py-0", FILTER_CONTROL_CLASS)}
              disabled={pending}
              type="submit"
            >
              Apply dates
            </Button>
            {rangeError ? (
              <span className="text-xs text-danger" id={`${formId}-error`} role="alert">
                {rangeError}
              </span>
            ) : null}
          </form>
        ) : null}
        <FilterChip
          // Comparison is opt-in: turning it off drops `compare` from the URL.
          onClick={() => go({ compare: comparing ? undefined : "previous" })}
          pressed={comparing}
        >
          {`Compare to previous ${days} ${unit}`}
        </FilterChip>
        {environmentControl.visible ? (
          <FilterSelect
            label="Deploy environment"
            onValueChange={(value) =>
              go({ environment: value === ALL_ENVIRONMENTS ? undefined : value })
            }
            options={environmentOptions}
            value={environment || ALL_ENVIRONMENTS}
          />
        ) : null}
      </div>
    </FilterBar>
  );
}

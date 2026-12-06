"use client";

import { useId, useState, type RefObject } from "react";

import { FilterChip, SegmentedControl } from "@/components/insights/filter-bar";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";
import { cn } from "@/lib/utils";

import {
  ALL_ENVIRONMENTS,
  type AnalyticsFilterChanges,
  type AnalyticsPreset,
  checkCustomRange,
  shiftDay,
} from "./analytics-filter-model";

type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Gets focus back when the sheet closes (the summary row that opened it). */
  returnFocus: RefObject<HTMLElement | null>;
  onApply: (changes: AnalyticsFilterChanges) => void;
  core: Record<string, string | undefined>;
  presets: readonly AnalyticsPreset[];
  preset: string;
  rangeLabel: string;
  days: number;
  comparing: boolean;
  environmentOptions: readonly { label: string; value: string }[];
  environmentsUnavailable: boolean;
};

/**
 * The phone filter sheet: the same period, comparison and environment controls
 * as the desktop row, batched behind Apply. Lazy-loaded by the filter bar on
 * first open; the URL parameters it writes are the desktop row's.
 */
export function AnalyticsFilterSheet({ open, onOpenChange, returnFocus, ...props }: SheetProps) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        closeLabel="Close filters"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus.current?.focus();
        }}
        title="Filters"
        variant="sheet"
      >
        <SheetBody {...props} />
      </DialogContent>
    </Dialog>
  );
}

const ROW_ITEMS = "w-full h-auto md:h-auto [&>*]:min-h-11 [&>*]:flex-1 [&>*]:justify-center";

/** Mounted on each open, so the controls start from the applied filters. */
function SheetBody({
  onApply,
  core,
  presets,
  preset,
  rangeLabel,
  days,
  comparing,
  environmentOptions,
  environmentsUnavailable,
}: Omit<SheetProps, "open" | "onOpenChange" | "returnFocus">) {
  const appliedFirst = core.from ?? "";
  const appliedLast = core.to ? shiftDay(core.to, -1) : "";
  const [period, setPeriod] = useState(preset);
  const [first, setFirst] = useState(appliedFirst);
  const [last, setLast] = useState(appliedLast);
  const [compare, setCompare] = useState<string | undefined>(core.compare);
  const [environment, setEnvironment] = useState(core.environment || ALL_ENVIRONMENTS);
  const [rangeError, setRangeError] = useState<string | null>(null);
  const id = useId();

  const chosen = presets.find((option) => option.value === period);
  const custom = checkCustomRange(first, last);
  const periodDays = chosen ? chosen.days : custom.ok ? custom.days : days;
  const samePeriod =
    period === preset && (period !== "custom" || (first === appliedFirst && last === appliedLast));
  // An omitted comparison compares whenever the earlier period fits. The applied
  // report only says whether it fits when its own comparison was omitted too: an
  // explicit "off" that Reset has just cleared must preview the default.
  const earlierPeriodMissing = samePeriod && core.compare === undefined && !comparing;
  const shownCompare = compare ?? (earlierPeriodMissing ? "off" : "previous");
  const periodRange = chosen ? chosen.rangeLabel : period === preset ? rangeLabel : null;

  function apply() {
    const changes: AnalyticsFilterChanges = {
      compare,
      environment: environment === ALL_ENVIRONMENTS ? undefined : environment,
    };
    if (chosen) {
      Object.assign(changes, chosen.changes);
    } else {
      if (!custom.ok) {
        setRangeError(custom.error);
        return;
      }
      Object.assign(changes, { from: first, to: shiftDay(last, 1) });
    }
    onApply(changes);
  }

  const label = "type-label text-muted";
  return (
    <form
      className="space-y-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        apply();
      }}
    >
      <div className="space-y-2">
        <p aria-hidden="true" className={label}>
          Period
        </p>
        <SegmentedControl
          className={ROW_ITEMS}
          items={[
            ...presets.map(({ value, label }) => ({ value, label })),
            {
              value: "custom",
              label: "Custom",
              expanded: period === "custom",
              controls: `${id}-custom`,
            },
          ]}
          label="Period"
          onValueChange={(value) => {
            setPeriod(value);
            setRangeError(null);
          }}
          value={period}
        />
        {period === "custom" ? (
          <div className="grid grid-cols-2 gap-2" id={`${id}-custom`}>
            {(
              [
                ["First day", first, setFirst],
                ["Last day", last, setLast],
              ] as const
            ).map(([name, value, set]) => (
              <label className="min-w-0 space-y-1 text-xs text-muted" key={name}>
                <span className="block">{name}</span>
                <input
                  aria-describedby={rangeError ? `${id}-error` : undefined}
                  aria-invalid={rangeError ? true : undefined}
                  className={cn("ui-input w-full min-w-0 py-0", FILTER_CONTROL_CLASS)}
                  onChange={(event) => {
                    set(event.target.value);
                    setRangeError(null);
                  }}
                  required
                  type="date"
                  value={value}
                />
              </label>
            ))}
          </div>
        ) : null}
        {rangeError ? (
          <p className="text-xs text-danger" id={`${id}-error`} role="alert">
            {rangeError}
          </p>
        ) : periodRange ? (
          <p className="type-secondary text-muted">{periodRange}</p>
        ) : null}
      </div>
      <div className="space-y-2">
        <p aria-hidden="true" className={label}>
          Compare
        </p>
        <SegmentedControl
          className={ROW_ITEMS}
          items={[
            {
              value: "previous",
              label: `Previous ${periodDays} ${periodDays === 1 ? "day" : "days"}`,
            },
            { value: "off", label: "Off" },
          ]}
          label="Compare"
          onValueChange={setCompare}
          value={shownCompare}
        />
      </div>
      <div className="space-y-2">
        <p aria-hidden="true" className={label}>
          Deploy environment
        </p>
        <div aria-label="Deploy environment" className="flex flex-wrap gap-2" role="group">
          {environmentOptions.map((option) => (
            <FilterChip
              className="min-w-11 justify-center"
              key={option.value}
              onClick={() => setEnvironment(option.value)}
              pressed={environment === option.value}
            >
              {option.label}
            </FilterChip>
          ))}
        </div>
        {environmentsUnavailable ? (
          <p className="text-xs leading-4 text-muted">Couldn’t load deploy environments.</p>
        ) : null}
      </div>
      <DialogFooter>
        <button
          className="ui-button min-h-11"
          onClick={() => {
            setPeriod("30d");
            setCompare(undefined);
            setEnvironment(ALL_ENVIRONMENTS);
            setRangeError(null);
          }}
          type="button"
        >
          Reset
        </button>
        <button className="ui-button-primary min-h-11" type="submit">
          Apply
        </button>
      </DialogFooter>
    </form>
  );
}

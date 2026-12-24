"use client";

import { useRef, useState } from "react";

import { FilterSelect } from "@/components/insights/filter-select";
import { Button } from "@/components/ui/button";
import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";
import { cn } from "@/lib/utils";

const fieldClass = cn(
  "inline-flex items-center gap-2 rounded-content border border-border-control bg-sheet px-2.5 focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-accent",
  FILTER_CONTROL_CLASS,
);
const inputClass =
  "h-full min-w-0 bg-transparent text-right font-medium tabular-nums text-foreground outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none";

/**
 * The scoring basis is the page's one filter row: it scopes the verdict, the
 * chart, the configurations table and any routing draft. It stays a plain GET
 * form so the URL parameters other pages link to keep working. Choosing a
 * scorer applies at once; the two thresholds apply with "Apply".
 */
export function BenchmarkComparisonFilters({
  action,
  minimumResolved,
  preservedQuery,
  qualityFloorBps,
  requiresScorerChoice,
  scorerRevisionId,
  scorers,
}: {
  action: string;
  minimumResolved: number;
  preservedQuery: Readonly<Record<string, string | undefined>>;
  qualityFloorBps: number;
  requiresScorerChoice: boolean;
  scorerRevisionId: string | null;
  scorers: readonly { id: string; label: string }[];
}) {
  const form = useRef<HTMLFormElement>(null);
  const [scorer, setScorer] = useState(requiresScorerChoice ? "" : (scorerRevisionId ?? ""));

  return (
    <form action={action} className="flex flex-wrap items-center gap-2" method="get" ref={form}>
      {Object.entries(preservedQuery).map(([name, value]) =>
        value === undefined ? null : <input key={name} name={name} type="hidden" value={value} />,
      )}
      {scorer ? <input name="scorerRevisionId" type="hidden" value={scorer} /> : null}
      <FilterSelect
        className={cn("max-w-full", requiresScorerChoice && !scorer && "border-accent")}
        label="Scorer"
        onValueChange={(next) => {
          setScorer(next);
          // The hidden input renders on the next commit; submit after it.
          requestAnimationFrame(() => form.current?.requestSubmit());
        }}
        options={scorers.map(({ id, label }) => ({ label, value: id }))}
        value={scorer}
      />
      {requiresScorerChoice ? (
        <>
          <input name="qualityFloorPercent" type="hidden" value={qualityFloorBps / 100} />
          <input name="minResolvedTrials" type="hidden" value={minimumResolved} />
        </>
      ) : (
        <>
          <label className={fieldClass}>
            <span className="shrink-0 text-xs text-muted">Pass-rate floor</span>
            <input
              aria-label="Pass-rate floor (%)"
              className={cn(inputClass, "w-14")}
              defaultValue={qualityFloorBps / 100}
              key={`floor-${qualityFloorBps}`}
              max={100}
              min={0}
              name="qualityFloorPercent"
              required
              step={0.01}
              type="number"
            />
            <span aria-hidden="true" className="text-muted">
              %
            </span>
          </label>
          <label className={fieldClass}>
            <span className="shrink-0 text-xs text-muted">Minimum resolved trials</span>
            <input
              aria-label="Minimum resolved trials"
              className={cn(inputClass, "w-14")}
              defaultValue={minimumResolved}
              key={`minimum-${minimumResolved}`}
              max={10_000}
              min={2}
              name="minResolvedTrials"
              required
              step={1}
              type="number"
            />
          </label>
          <Button
            className={cn("ui-button shrink-0 px-3 py-0", FILTER_CONTROL_CLASS)}
            type="submit"
          >
            Apply
          </Button>
        </>
      )}
    </form>
  );
}

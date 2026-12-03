"use client";

import Link from "next/link";

import { FilterBar, FilterButton, FilterChip } from "@/components/insights/filter-bar";
import { FilterSelect } from "@/components/insights/filter-select";
import { useInsightFilters } from "@/features/insights/use-insight-filters";
import type {
  FailureRevisionOption,
  FailureRevisionPage,
} from "@/lib/factory-failures/cohort-contracts";

import { FailureRevisionPicker } from "./failure-revision-picker";

const DISPOSITIONS = [
  { value: "open", label: "Open" },
  { value: "dismissed", label: "Dismissed" },
  { value: "split", label: "Split" },
] as const;

export function FailureGroupFilters({
  path,
  factoryId,
  applied,
  revisions,
  pinned,
  clearHref,
  revisionProblem,
}: {
  path: string;
  factoryId: string;
  applied: { symptom: string; revision: string; disposition: string };
  revisions: FailureRevisionPage;
  pinned: FailureRevisionOption[];
  clearHref: string;
  revisionProblem?: "missing" | "malformed";
}) {
  const scope = { factory: factoryId, order: "failures" };
  const { filters, pending, update } = useInsightFilters(path, scope, applied);
  const filtered = filters.symptom || filters.disposition || (filters.revision && !revisionProblem);

  function href(next: typeof applied) {
    const params = new URLSearchParams(scope);
    for (const [key, value] of Object.entries(next)) if (value) params.set(key, value);
    return `${path}?${params}`;
  }

  return (
    <div aria-busy={pending}>
      <FilterBar
        freshness={
          revisionProblem ? (
            <p className="type-secondary text-muted" role="status">
              {revisionProblem === "missing"
                ? "This revision isn’t available in this factory. Choose another revision."
                : "The revision in this link is invalid. Showing all revisions."}{" "}
              <Link
                className="rounded-sm font-medium underline underline-offset-4 hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
                href={href({ ...filters, revision: "" })}
                prefetch={false}
                scroll={false}
              >
                Clear revision filter
              </Link>
            </p>
          ) : null
        }
        label="Failure group filters"
      >
        <FilterSelect
          label="Failure type"
          name="symptom"
          onValueChange={(value) => {
            if (value !== filters.symptom) update({ ...filters, symptom: value });
          }}
          options={[
            { label: "All", value: "" },
            { label: "Validation check", value: "validation" },
            { label: "Scorer", value: "scorer" },
          ]}
          value={filters.symptom}
        />
        <FailureRevisionPicker
          endpoint={`${path}/revisions?factory=${factoryId}`}
          initialPage={revisions}
          onValueChange={(value) => {
            if (value !== filters.revision || revisionProblem === "malformed") {
              update({ ...filters, revision: value });
            }
          }}
          pinned={pinned}
          selected={filters.revision}
        />
        {DISPOSITIONS.map(({ value, label }) => {
          const pressed = filters.disposition === value;
          return (
            <FilterChip
              href={href({ ...filters, disposition: pressed ? "" : value })}
              key={value}
              pressed={pressed}
            >
              {label}
            </FilterChip>
          );
        })}
        {filtered ? <FilterButton href={clearHref}>Clear filters</FilterButton> : null}
      </FilterBar>
    </div>
  );
}

"use client";

import { FilterBar, FilterButton } from "@/components/insights/filter-bar";
import { useInsightFilters } from "@/features/insights/use-insight-filters";
import type {
  FailureRevisionOption,
  FailureRevisionPage,
} from "@/lib/factory-failures/cohort-contracts";

import { FailureRevisionPicker } from "./failure-revision-picker";

/**
 * The group page's filter row. Changing the revision starts the run evidence
 * from its first page again, so the paging cursor is not carried over.
 */
export function FailureGroupDetailFilters({
  path,
  revisionsEndpoint,
  scope,
  revision,
  revisions,
  pinned,
  clearHref,
}: {
  path: string;
  revisionsEndpoint: string;
  /** Parameters kept on every change: factory, list filters and run filters. */
  scope: Record<string, string>;
  revision: string;
  revisions: FailureRevisionPage;
  pinned: FailureRevisionOption[];
  clearHref: string;
}) {
  const { filters, pending, update } = useInsightFilters(path, scope, { revision });
  return (
    <div aria-busy={pending}>
      <FilterBar label="Failure group filters">
        <FailureRevisionPicker
          endpoint={revisionsEndpoint}
          initialPage={revisions}
          onValueChange={(value) => {
            if (value !== filters.revision) update({ revision: value });
          }}
          pinned={pinned}
          selected={filters.revision}
        />
        {filters.revision ? <FilterButton href={clearHref}>View all revisions</FilterButton> : null}
      </FilterBar>
    </div>
  );
}

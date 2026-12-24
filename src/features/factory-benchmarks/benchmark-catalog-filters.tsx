"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { FilterBar, FilterChip } from "@/components/insights/filter-bar";
import { ButtonLink } from "@/components/ui/button";
import { FILTER_CONTROL_CLASS, FilterSearch } from "@/components/ui/filter-controls";
import { useInsightFilters } from "@/features/insights/use-insight-filters";

const purposes = [
  { label: "All", value: "" },
  { label: "Regression", value: "regression" },
  { label: "Holdout", value: "holdout" },
] as const;

export function BenchmarkCatalogFilters({
  path,
  clearHref,
  factoryId,
  freshness,
  name,
  purpose,
}: {
  path: string;
  clearHref: string;
  factoryId: string;
  /** The "current as of" caption under the controls. */
  freshness?: ReactNode;
  name: string;
  purpose: string;
}) {
  const { filters, pending, update } = useInsightFilters(
    path,
    { factory: factoryId },
    { q: name, purpose },
  );
  const [search, setSearch] = useState({ applied: name, draft: name, submitted: name });
  if (search.applied !== name) {
    setSearch({
      applied: name,
      draft: search.submitted === name ? search.draft : name,
      submitted: name,
    });
  }
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    function resetDraft() {
      window.clearTimeout(timer.current);
      setSearch(({ applied }) => ({ applied, draft: applied, submitted: applied }));
    }
    window.addEventListener("popstate", resetDraft);
    return () => {
      window.removeEventListener("popstate", resetDraft);
      window.clearTimeout(timer.current);
    };
  }, []);

  function apply(draft: string, nextPurpose: string) {
    window.clearTimeout(timer.current);
    const q = draft.trim();
    if (q === filters.q && nextPurpose === filters.purpose) return;
    setSearch((current) => ({ ...current, submitted: q }));
    update({ q, purpose: nextPurpose });
  }

  const clear = search.draft || filters.q || filters.purpose;
  return (
    <FilterBar freshness={freshness} label="Suite filters">
      <form
        action={path}
        aria-busy={pending}
        aria-label="Benchmark suites"
        className="flex w-full min-w-0 sm:w-80"
        onSubmit={(event) => {
          event.preventDefault();
          apply(search.draft, filters.purpose);
        }}
        role="search"
      >
        <input name="factory" type="hidden" value={factoryId} />
        {filters.purpose ? <input name="purpose" type="hidden" value={filters.purpose} /> : null}
        <FilterSearch
          aria-label="Suite name"
          autoComplete="off"
          description="Filters suites by name as you type."
          maxLength={120}
          name="q"
          onChange={(event) => {
            const draft = event.currentTarget.value;
            setSearch({ ...search, draft });
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => apply(draft, filters.purpose), 350);
          }}
          placeholder="Search suites…"
          value={search.draft}
        />
      </form>
      <div aria-label="Purpose" className="flex flex-wrap gap-2" role="group">
        {purposes.map(({ label, value }) => (
          <FilterChip
            key={value || "any"}
            onClick={() => apply(search.draft, value)}
            pressed={filters.purpose === value}
          >
            {label}
          </FilterChip>
        ))}
      </div>
      {clear ? (
        <ButtonLink
          className={`ui-button shrink-0 px-3 py-0 ${FILTER_CONTROL_CLASS}`}
          href={clearHref}
          onNavigate={(event) => {
            event.preventDefault();
            setSearch((current) => ({ ...current, draft: "", submitted: "" }));
            window.clearTimeout(timer.current);
            update({ q: "", purpose: "" });
          }}
          prefetch={false}
          scroll={false}
        >
          Clear filters
        </ButtonLink>
      ) : null}
    </FilterBar>
  );
}

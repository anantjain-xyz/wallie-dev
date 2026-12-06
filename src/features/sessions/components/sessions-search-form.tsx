"use client";

import { useState, type Ref } from "react";

import { XIcon } from "@/components/shared/icons/x-icon";
import {
  FILTER_CONTROL_CLASS,
  FILTER_SEARCH_CLASS,
  FilterSearch,
} from "@/components/ui/filter-controls";
import { cn } from "@/lib/utils";

export function useSessionsSearchDraft(appliedQuery: string) {
  const [search, setSearch] = useState({
    appliedQuery,
    draft: appliedQuery,
    submitted: null as string | null,
  });

  if (search.appliedQuery !== appliedQuery) {
    setSearch({
      appliedQuery,
      draft:
        search.submitted === appliedQuery.trim() && search.draft.trim() !== search.submitted
          ? search.draft
          : appliedQuery,
      submitted: null,
    });
  }

  return { search, setSearch };
}

export function SessionsSearchForm({
  accessibleLabel,
  appliedQuery,
  className,
  compactOnPhone = false,
  description,
  draft,
  inputId,
  inputRef,
  maxLength,
  onClear,
  onDraftChange,
  onSearch,
  pending,
  placeholder,
  showClear,
}: {
  accessibleLabel: string;
  appliedQuery: string;
  className?: string;
  /**
   * Below `sm`, drop the Search button (Enter submits; the keyboard shows a search key) and
   * shrink Clear search to a 44px icon button so the field shares one row with other controls.
   */
  compactOnPhone?: boolean;
  description: string;
  draft: string;
  inputId: string;
  inputRef: Ref<HTMLInputElement>;
  maxLength?: number;
  onClear: () => void;
  onDraftChange: (value: string) => void;
  onSearch: (value: string) => void;
  pending: boolean;
  placeholder: string;
  showClear: boolean;
}) {
  const value = draft.trim();
  const disabled = pending || value === appliedQuery.trim();
  const buttonClass = cn("ui-button shrink-0 px-2.5 md:px-3", FILTER_CONTROL_CLASS);

  return (
    <form
      aria-label="Search sessions"
      className={cn(FILTER_SEARCH_CLASS, className)}
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) onSearch(value);
      }}
    >
      <label className="sr-only" htmlFor={inputId}>
        Search
      </label>
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <FilterSearch
          aria-label={accessibleLabel}
          autoComplete="off"
          className="[&::-webkit-search-cancel-button]:hidden"
          description={description}
          enterKeyHint="search"
          id={inputId}
          maxLength={maxLength}
          name="q"
          onChange={(event) => onDraftChange(event.target.value)}
          placeholder={placeholder}
          ref={inputRef}
          value={draft}
        />
        <button
          className={cn(buttonClass, compactOnPhone && "max-sm:hidden")}
          disabled={disabled}
          type="submit"
        >
          Search
        </button>
        {showClear ? (
          <button
            className={cn(
              buttonClass,
              compactOnPhone && "max-sm:w-11 max-sm:justify-center max-sm:px-0",
            )}
            onClick={onClear}
            type="button"
          >
            {compactOnPhone ? (
              <>
                <XIcon className="h-4 w-4 sm:hidden" />
                <span className="max-sm:sr-only">Clear search</span>
              </>
            ) : (
              "Clear search"
            )}
          </button>
        ) : null}
      </div>
    </form>
  );
}

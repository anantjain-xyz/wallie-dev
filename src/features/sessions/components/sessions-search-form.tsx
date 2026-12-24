"use client";

import { useCallback, useMemo, useRef, useState, type Ref } from "react";

import { XIcon } from "@/components/shared/icons/x-icon";
import {
  useOptionalWorkspaceShortcuts,
  useRegisterShortcuts,
} from "@/components/app-shell/workspace-shortcuts-context";
import type { RegisteredShortcut } from "@/components/app-shell/workspace-shortcuts";
import { Button } from "@/components/ui/button";
import {
  FILTER_CONTROL_CLASS,
  FILTER_SEARCH_CLASS,
  FilterSearch,
} from "@/components/ui/filter-controls";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { cn } from "@/lib/utils";

function assignInputRef(ref: Ref<HTMLInputElement>, node: HTMLInputElement | null) {
  if (typeof ref === "function") {
    return ref(node);
  }
  if (ref) {
    (ref as { current: HTMLInputElement | null }).current = node;
  }
}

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
  const [focused, setFocused] = useState(false);
  const localInputRef = useRef<HTMLInputElement | null>(null);
  const shortcutsEnabled = useOptionalWorkspaceShortcuts()?.enabled ?? true;
  const value = draft.trim();
  const disabled = pending || value === appliedQuery.trim();
  const showHint = shortcutsEnabled && !focused && draft.length === 0;
  const buttonClass = cn("ui-button shrink-0 px-2.5 md:px-3", FILTER_CONTROL_CLASS);
  const setInputRef = useCallback(
    (node: HTMLInputElement | null) => {
      localInputRef.current = node;
      const cleanup = assignInputRef(inputRef, node);
      if (typeof cleanup === "function") {
        return () => {
          localInputRef.current = null;
          cleanup();
        };
      }
      return undefined;
    },
    [inputRef],
  );
  const focusSearch = useCallback(() => {
    localInputRef.current?.focus();
  }, []);
  const searchShortcuts = useMemo<RegisteredShortcut[]>(
    () => [
      {
        ariaKeyShortcuts: "/",
        id: "focus-sessions-search",
        keys: ["/"],
        label: "Search sessions",
        onTrigger: focusSearch,
        section: "page",
        sequence: ["/"],
      },
    ],
    [focusSearch],
  );
  useRegisterShortcuts("sessions-search", searchShortcuts);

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
          aria-keyshortcuts={shortcutsEnabled ? "/" : undefined}
          aria-label={accessibleLabel}
          autoComplete="off"
          className={cn("[&::-webkit-search-cancel-button]:hidden", showHint && "pr-9")}
          description={description}
          enterKeyHint="search"
          id={inputId}
          maxLength={maxLength}
          name="q"
          onBlur={() => setFocused(false)}
          onChange={(event) => onDraftChange(event.target.value)}
          onFocus={() => setFocused(true)}
          placeholder={placeholder}
          ref={setInputRef}
          trailing={
            showHint ? (
              <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2">
                <ShortcutHint keys={["/"]} tone="on-control" />
              </span>
            ) : null
          }
          value={draft}
        />
        <Button
          className={cn(buttonClass, compactOnPhone && "max-sm:hidden")}
          disabled={disabled}
          type="submit"
        >
          Search
        </Button>
        {showClear ? (
          <Button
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
          </Button>
        ) : null}
      </div>
    </form>
  );
}

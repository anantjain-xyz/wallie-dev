"use client";

import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";
import type { RunCatalogQuery } from "@/features/wallie/run-catalog-contracts";
import { useRunSessionSearch } from "@/features/wallie/run-session-filter";
import type { RunSessionOption } from "@/features/wallie/runs-list-options";
import { cn } from "@/lib/utils";

export type RunsFilterChoice = { label: string; value: string };

/**
 * The phone filter sheet for the runs list (loaded on demand by `RunsListFilters`). Every choice
 * applies at once, exactly like the desktop selects, so the list behind the sheet is already
 * filtered when "Show runs" closes it.
 */
export function RunsListFilterSheet({
  factory,
  freshness,
  harnessOptions,
  onApply,
  onClear,
  query,
  sessionOption,
  stageOptions,
  stagesFailed,
  statusOptions,
  workspaceId,
}: {
  factory: string;
  freshness?: ReactNode;
  harnessOptions: RunsFilterChoice[];
  onApply: (filters: Partial<RunCatalogQuery>, sessionOption?: RunSessionOption | null) => void;
  onClear: () => void;
  query: RunCatalogQuery;
  sessionOption?: RunSessionOption | null;
  stageOptions: RunsFilterChoice[];
  stagesFailed: boolean;
  statusOptions: RunsFilterChoice[];
  workspaceId: string;
}) {
  const { status, provider, stageId } = query;
  return (
    <DialogContent
      className="sm:max-w-lg"
      closeLabel="Close filters"
      title="Filters"
      variant="sheet"
    >
      <div className="space-y-5">
        <ChoiceGroup
          label="Status"
          onChange={(value) => choose("status", value)}
          options={statusOptions}
          value={status ?? ""}
        />
        <ChoiceGroup
          label="Stage"
          note={stagesFailed ? "Stage choices couldn’t load. Refresh to try again." : undefined}
          onChange={(value) => choose("stageId", value)}
          options={stageOptions}
          value={stageId ?? ""}
        />
        <ChoiceGroup
          label="Harness"
          onChange={(value) => choose("provider", value)}
          options={harnessOptions}
          value={provider ?? ""}
        />
        <SessionChoice
          factory={factory}
          onSelect={(option) => {
            if (option?.id !== query.sessionId) onApply({ sessionId: option?.id }, option);
          }}
          selectedId={query.sessionId}
          selectedOption={sessionOption}
          workspaceId={workspaceId}
        />
        {freshness}
      </div>
      <DialogFooter>
        <Button className="ui-button" onClick={onClear} type="button">
          Clear
        </Button>
        <DialogClose asChild>
          <Button className="ui-button-primary" type="button">
            Show runs
          </Button>
        </DialogClose>
      </DialogFooter>
    </DialogContent>
  );

  function choose(key: "provider" | "stageId" | "status", value: string) {
    if (value !== (query[key] ?? "")) {
      onApply({ [key]: value || undefined } as Partial<RunCatalogQuery>);
    }
  }
}

const choiceClass = cn(
  "ui-filter-chip whitespace-nowrap border-border-control px-3",
  FILTER_CONTROL_CLASS,
  // The radio itself is visually hidden, so its focus ring is drawn on the chip.
  "peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--focus-ring)]",
);

function ChoiceGroup({
  label,
  note,
  onChange,
  options,
  value,
}: {
  label: string;
  note?: string;
  onChange: (value: string) => void;
  options: RunsFilterChoice[];
  value: string;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0">
      <legend className="type-label mb-2">{label}</legend>
      {note ? <p className="mb-2 text-xs text-muted">{note}</p> : null}
      <div className="flex flex-wrap gap-2">
        {options.map((option) => {
          const checked = option.value === value;
          return (
            <label className="relative" key={option.value}>
              <input
                checked={checked}
                className="peer sr-only"
                name={name}
                onChange={() => onChange(option.value)}
                type="radio"
                value={option.value}
              />
              <span className={cn(choiceClass, checked && "ui-filter-chip-active")}>
                {option.label}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * The session filter as a searchable list inside the sheet: the matches render in the sheet body
 * (which scrolls) instead of a popup that can run past the bottom of the screen.
 */
function SessionChoice({
  factory,
  onSelect,
  selectedId,
  selectedOption,
  workspaceId,
}: {
  factory: string;
  onSelect: (option: RunSessionOption | null) => void;
  selectedId?: string;
  selectedOption?: RunSessionOption | null;
  workspaceId: string;
}) {
  const searchId = useId();
  const name = useId();
  const [search, setSearch] = useState("");
  const query = search.trim();
  const { failed, loading, options } = useRunSessionSearch({
    enabled: true,
    factory,
    query,
    workspaceId,
  });
  const selected: RunSessionOption | null = selectedId
    ? { id: selectedId, label: selectedOption?.label ?? "Session unavailable" }
    : null;
  // The current selection stays listed (first) even when the search does not match it.
  const choices = [
    ...(selected && !query ? [selected] : []),
    ...(options ?? []).filter((option) => !selected || query || option.id !== selected.id),
  ];
  const status = failed
    ? "Couldn’t load sessions. Change the search to try again."
    : loading
      ? "Searching sessions…"
      : choices.length === 0
        ? query
          ? "No matching sessions."
          : "No sessions to show."
        : "";

  return (
    <fieldset className="min-w-0">
      <legend className="type-label mb-2">Session</legend>
      <label className="sr-only" htmlFor={searchId}>
        Search sessions
      </label>
      <input
        autoComplete="off"
        className={cn("ui-input w-full px-3", FILTER_CONTROL_CLASS)}
        id={searchId}
        maxLength={120}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Title or session number"
        type="search"
        value={search}
      />
      <ul aria-label="Session matches" className="mt-2 divide-y divide-border">
        {[{ id: "", label: "Any session" } as RunSessionOption, ...choices].map((option) => (
          <li key={option.id || "any"}>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 py-2">
              <input
                checked={(selectedId ?? "") === option.id}
                className="h-4 w-4 shrink-0 accent-[var(--primary)]"
                name={name}
                onChange={() => onSelect(option.id ? option : null)}
                type="radio"
                value={option.id}
              />
              <span className="min-w-0">
                <span className="block text-sm text-foreground [overflow-wrap:anywhere]">
                  {option.label}
                </span>
                {option.factoryName ? (
                  <span className="block text-xs text-muted">{option.factoryName}</span>
                ) : null}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <p aria-live="polite" className="mt-1 text-xs text-muted empty:hidden" role="status">
        {status}
      </p>
    </fieldset>
  );
}

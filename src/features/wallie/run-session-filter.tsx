"use client";

import { useEffect, useId, useState } from "react";

import { EditableCombobox, type EditableComboboxOption } from "@/components/ui/editable-combobox";
import { FILTER_CONTROL_CLASS } from "@/components/ui/filter-controls";
import type { RunSessionOption } from "./runs-list-options";

const anySession: EditableComboboxOption = { value: "", label: "Any session" };

export function RunSessionFilter({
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
  const id = useId();
  const selection = selectedId
    ? { value: selectedId, label: selectedOption?.label ?? "Session unavailable" }
    : anySession;
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const query = search.trim();
  const { failed, loading, ...matches } = useRunSessionSearch({
    enabled: open,
    factory,
    query,
    workspaceId,
  });
  const options = [
    anySession,
    ...(matches.options ?? []).map(({ id, label, factoryName }) => ({
      value: id,
      label,
      description: factoryName,
    })),
  ];

  return (
    <div className="min-w-0 basis-full sm:basis-56">
      <label className="sr-only" htmlFor={id}>
        Session
      </label>
      <EditableCombobox
        className={FILTER_CONTROL_CLASS}
        defaultActiveValue={query ? options[1]?.value : anySession.value}
        id={id}
        listboxLabel="Session matches"
        maxLength={open ? 120 : undefined}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (!nextOpen) {
            setSearch("");
          }
        }}
        onOptionSelect={(option) =>
          onSelect(option.value ? { id: option.value, label: option.label } : null)
        }
        onValueChange={setSearch}
        open={open}
        options={options}
        placeholder={open ? "Search by title or session number…" : undefined}
        preventUnmatchedEnter
        selectedValue={selection.value}
        status={
          failed
            ? "Couldn’t load sessions. Reopen the search to try again."
            : loading
              ? "Searching sessions…"
              : options.length === 1
                ? query
                  ? "No matching sessions."
                  : "No sessions to show."
                : undefined
        }
        value={open ? search : selection.label}
      />
    </div>
  );
}

/**
 * Debounced session search for the run filters. Returns the options for `query` once they have
 * loaded (`null` while loading or after a failure); a new `query` never shows stale options.
 */
export function useRunSessionSearch({
  enabled,
  factory,
  query,
  workspaceId,
}: {
  enabled: boolean;
  factory: string;
  query: string;
  workspaceId: string;
}) {
  const [result, setResult] = useState<{ query: string; options: RunSessionOption[] } | null>(null);
  const [failedQuery, setFailedQuery] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = setTimeout(
      async () => {
        try {
          const response = await fetch(
            `/api/workspaces/${workspaceId}/runs/session-options?${new URLSearchParams({ factory, q: query })}`,
            { cache: "no-store", signal: controller.signal },
          );
          if (!response.ok) throw new Error("Session search unavailable.");
          const options: RunSessionOption[] = await response.json();
          if (controller.signal.aborted) return;
          setFailedQuery(null);
          setResult({ query, options });
        } catch {
          if (!controller.signal.aborted) {
            setResult(null);
            setFailedQuery(query);
          }
        }
      },
      query ? 180 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
      // A closed or re-queried search never shows an earlier answer.
      setResult(null);
      setFailedQuery(null);
    };
  }, [enabled, factory, query, workspaceId]);

  const failed = failedQuery === query;
  return {
    failed,
    loading: !failed && result?.query !== query,
    options: result?.query === query ? result.options : null,
  };
}

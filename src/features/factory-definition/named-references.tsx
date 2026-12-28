"use client";

import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select";
import {
  namedReferencePinBatchSize,
  namedReferencesResponseSchema,
  referenceKind,
  type NamedReference,
  type NamedReferencesRequest,
  type ReferenceKind,
} from "@/lib/factory-definitions/named-reference-contracts";

import { factoryEditorPost, fetchFactoryEditor } from "./editor-requests";

type Groups = Awaited<ReturnType<typeof requestReferences>>["groups"];

function requestReferences(url: string, body: NamedReferencesRequest, signal?: AbortSignal) {
  return fetchFactoryEditor(url, namedReferencesResponseSchema, {
    ...factoryEditorPost(body),
    signal,
  });
}

function mergeOptions(...pages: readonly (readonly NamedReference[])[]) {
  return [...new Map(pages.flat().map((choice) => [choice.id, choice] as const)).values()];
}

async function requestPins(
  url: string,
  ids: Extract<NamedReferencesRequest, { mode: "pins" }>["ids"],
  signal: AbortSignal,
) {
  const batches: (typeof ids)[] = [];
  for (const kind of referenceKind.options) {
    const pins = ids[kind] ?? [];
    for (let i = 0; i < pins.length; i += namedReferencePinBatchSize) {
      const batch = (batches[i / namedReferencePinBatchSize] ??= {});
      batch[kind] = pins.slice(i, i + namedReferencePinBatchSize);
    }
  }
  const groups: Groups = {};
  let failed = false;
  for (const batch of batches) {
    if (signal.aborted) break;
    try {
      const response = await requestReferences(url, { mode: "pins", ids: batch }, signal);
      for (const kind of referenceKind.options) {
        const result = response.groups[kind];
        if (result)
          groups[kind] = { options: mergeOptions(groups[kind]?.options ?? [], result.options) };
      }
    } catch {
      failed = true;
    }
  }
  return { groups, failed };
}

export function useNamedReferences(url: string | null, pinKey: string) {
  const [catalog, setCatalog] = useState<{ url: string; generation: number; pages: Groups } | null>(
    null,
  );
  const [pins, setPins] = useState<Groups>({});
  const [failed, setFailed] = useState(false);
  const [pinsFailed, setPinsFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [more, setMore] = useState<ReferenceKind | null>(null);
  const paging = useRef<AbortController | null>(null);
  const pages = catalog?.url === url ? catalog?.pages : undefined;
  const canPage = catalog?.url === url && catalog?.generation === retry;

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void requestReferences(url, { mode: "initial" }, controller.signal).then(
      ({ groups }) => {
        if (!controller.signal.aborted) {
          setCatalog({ url, generation: retry, pages: groups });
          setFailed(false);
        }
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => {
      controller.abort();
      paging.current?.abort();
    };
  }, [url, retry]);

  useEffect(() => {
    if (!url || pinKey === "{}") return;
    const controller = new AbortController();
    const ids = JSON.parse(pinKey) as Extract<NamedReferencesRequest, { mode: "pins" }>["ids"];
    void requestPins(url, ids, controller.signal).then(({ groups, failed }) => {
      if (!controller.signal.aborted) {
        setPins(groups);
        setPinsFailed(failed);
      }
    });
    return () => controller.abort();
  }, [url, pinKey, retry]);

  function loadMore(kind: ReferenceKind) {
    const after = pages?.[kind]?.next;
    if (!url || !canPage || !after || paging.current) return;
    const controller = new AbortController();
    paging.current = controller;
    setMore(kind);
    void requestReferences(url, { mode: "more", kind, after }, controller.signal)
      .then(
        ({ groups }) => {
          const group = groups[kind];
          if (!controller.signal.aborted && group) {
            setCatalog((current) =>
              current?.url === url && current.generation === retry
                ? {
                    ...current,
                    pages: {
                      ...current.pages,
                      [kind]: {
                        ...group,
                        options: mergeOptions(current.pages[kind]?.options ?? [], group.options),
                      },
                    },
                  }
                : current,
            );
            setFailed(false);
          }
        },
        () => {
          if (!controller.signal.aborted) setFailed(true);
        },
      )
      .finally(() => {
        if (paging.current === controller) {
          paging.current = null;
          setMore(null);
        }
      });
  }

  const options: Partial<Record<ReferenceKind, NamedReference[]>> = {};
  for (const kind of referenceKind.options) {
    if (pages?.[kind] || pins[kind])
      options[kind] = mergeOptions(pages?.[kind]?.options ?? [], pins[kind]?.options ?? []);
  }
  return {
    options,
    loadMore,
    hasMore: (kind: ReferenceKind) => canPage && Boolean(pages?.[kind]?.next),
    pending: more,
    loading: Boolean(url && !failed && !canPage),
    failed: failed || pinsFailed,
    retry: () => {
      paging.current?.abort();
      setFailed(false);
      setRetry((value) => value + 1);
    },
  };
}

export type ReferencePickerCatalog = Pick<
  ReturnType<typeof useNamedReferences>,
  "options" | "loadMore" | "hasMore" | "pending"
>;

export function findReference(options: readonly NamedReference[], id: string) {
  const exact = options.find((option) => option.id === id);
  if (exact) return exact;
  const aliases = options.filter((option) => option.aliases?.includes(id));
  return aliases.length === 1 ? aliases[0] : undefined;
}

/** The newest loaded revision of the same skill, when it is newer than the selected one. */
function newerSkillRevision(
  options: readonly NamedReference[],
  selected: NamedReference | undefined,
) {
  const { skillId, version = 0 } = selected ?? {};
  if (!skillId) return undefined;
  const [newest] = options
    .filter((option) => option.skillId === skillId && !option.unavailable)
    .sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
  return (newest?.version ?? 0) > version ? newest : undefined;
}

export function displayedReference(option: NamedReference | undefined, fallback: string) {
  return option ? option.label + (option.unavailable ? " · Unavailable" : "") : fallback;
}

export function ReferencePicker({
  catalog,
  kind,
  id,
  label,
  options,
  value,
  onChange,
  empty,
  unavailable,
  disabled,
  selectedAllowed = true,
}: {
  catalog?: ReferencePickerCatalog;
  kind?: ReferenceKind;
  id?: string;
  label: string;
  options: readonly NamedReference[];
  value: string;
  onChange: (value: string) => void;
  empty: string;
  unavailable: string;
  disabled?: boolean;
  selectedAllowed?: boolean;
}) {
  const [filter, setFilter] = useState("");
  const selected = findReference(options, value);
  const canLoadMore = kind && catalog?.hasMore(kind);
  const choices = options.filter(
    (option) =>
      !option.unavailable &&
      !option.labelOnly &&
      (option.id !== value || selectedAllowed) &&
      option.label.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
  );
  const selectedLabel = displayedReference(selected, unavailable);
  return (
    <div className="min-w-0 space-y-2">
      {options.length > 8 || canLoadMore || filter ? (
        <label className="block space-y-1">
          <span className="type-label text-muted">Filter {label.toLocaleLowerCase()}</span>
          <input
            className="ui-input"
            disabled={disabled}
            onChange={(event) => setFilter(event.target.value)}
            type="search"
            value={filter}
          />
        </label>
      ) : null}
      <SelectField
        id={id}
        label={label}
        disabled={disabled}
        emptyOption={{ label: empty, value: "" }}
        options={[
          ...(value && !choices.some(({ id }) => id === value)
            ? [
                {
                  value,
                  label: selectedAllowed ? selectedLabel : `${selectedLabel} · Not eligible`,
                  disabled: true,
                },
              ]
            : []),
          ...choices.map(({ id, label }) => ({ value: id, label })),
        ]}
        value={value}
        onValueChange={(id) => {
          onChange(id);
          setFilter("");
        }}
        wrap
      />
      {filter && !choices.length ? (
        <p className="type-annotation text-muted" role="status">
          No matches in loaded choices.
        </p>
      ) : null}
      {kind && catalog && canLoadMore ? (
        <Button
          className="ui-button"
          disabled={disabled || Boolean(catalog.pending)}
          onClick={() => catalog.loadMore(kind)}
          type="button"
        >
          {catalog.pending === kind ? "Loading choices…" : `Show more: ${label}`}
        </Button>
      ) : null}
    </div>
  );
}

export function ReferenceSelectionList({
  catalog,
  kind,
  options,
  values,
  onChange,
  label,
  addLabel,
  unavailable,
  empty,
  id,
  disabled,
  limit,
}: {
  catalog?: ReferencePickerCatalog;
  kind: ReferenceKind;
  options: readonly NamedReference[];
  values: readonly string[];
  onChange: (values: string[]) => void;
  label: string;
  addLabel: string;
  unavailable: string;
  empty: string;
  id?: string;
  disabled?: boolean;
  limit: number;
}) {
  return (
    <div className="min-w-0 space-y-2">
      {values.length ? (
        <ul aria-label={label} className="ui-sheet divide-y divide-border">
          {values.map((value, index) => {
            const selected = findReference(options, value);
            const name = displayedReference(selected, unavailable);
            const newer = newerSkillRevision(options, selected);
            return (
              <li
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                key={`${value}:${index}`}
              >
                <div className="min-w-0 text-sm [overflow-wrap:anywhere]">{name}</div>
                <div className="flex flex-wrap items-center gap-2">
                  {newer && !values.includes(newer.id) ? (
                    <Button
                      aria-label={`Use ${newer.label} instead of ${name}`}
                      className="ui-button"
                      disabled={disabled}
                      onClick={() =>
                        onChange(values.map((id, position) => (position === index ? newer.id : id)))
                      }
                      type="button"
                    >
                      Use revision {newer.version}
                    </Button>
                  ) : null}
                  <Button
                    aria-label={`Remove ${name}`}
                    className="ui-button"
                    disabled={disabled}
                    onClick={() => onChange(values.filter((_, position) => position !== index))}
                    type="button"
                  >
                    Remove
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="type-secondary text-muted">{empty}</p>
      )}
      <ReferencePicker
        catalog={catalog}
        kind={kind}
        id={id}
        label={addLabel}
        options={options.filter(({ id }) => !values.includes(id))}
        value=""
        onChange={(id) => {
          if (id) onChange([...values, id]);
        }}
        disabled={disabled || values.length >= limit}
        empty="Choose a revision"
        unavailable={unavailable}
      />
      {values.length >= limit ? (
        <p className="type-annotation text-muted">Up to {limit} revisions can be selected.</p>
      ) : null}
    </div>
  );
}

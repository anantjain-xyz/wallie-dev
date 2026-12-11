"use client";

import { useState } from "react";

import { FilterSelect } from "@/components/insights/filter-select";
import {
  failureRevisionPageSchema,
  type FailureRevisionOption,
  type FailureRevisionPage,
} from "@/lib/factory-failures/cohort-contracts";

/** Picking this option loads the next page of revisions into the list. */
export const OLDER_REVISIONS_VALUE = "__older__";

export function FailureRevisionPicker({
  endpoint,
  initialPage,
  onValueChange,
  selected,
  pinned,
}: {
  endpoint: string;
  initialPage: FailureRevisionPage;
  onValueChange: (value: string) => void;
  selected: string;
  pinned: FailureRevisionOption[];
}) {
  // Older pages are appended rather than swapped in, so the list only grows
  // and the selected revision never drops out of it.
  const [loaded, setLoaded] = useState<FailureRevisionOption[]>([]);
  const [next, setNext] = useState(initialPage.next);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const options = Array.from(
    new Map(
      [...pinned, ...initialPage.options, ...loaded].map((option) => [option.id, option]),
    ).values(),
  );

  async function loadOlder() {
    if (!next || pending) return;
    setPending(true);
    setFailed(false);
    try {
      const url = new URL(endpoint, window.location.origin);
      url.searchParams.set("before", next);
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const page = failureRevisionPageSchema.parse(await response.json());
      setLoaded((previous) => [...previous, ...page.options]);
      setNext(page.next);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <FilterSelect
        className="max-w-[22rem]"
        label="Factory revision"
        name="revision"
        onValueChange={(id) => {
          if (id === OLDER_REVISIONS_VALUE) void loadOlder();
          else onValueChange(id);
        }}
        options={[
          { label: "Any", value: "" },
          ...options.map(({ id, label, detail }) => {
            // The control already says "Factory revision".
            const name = label.replace(/^Factory revision · /, "");
            return { label: detail ? `${name} · ${detail}` : name, value: id };
          }),
          ...(next
            ? [
                {
                  disabled: pending,
                  label: pending ? "Loading older revisions…" : "Show older revisions",
                  value: OLDER_REVISIONS_VALUE,
                },
              ]
            : []),
        ]}
        value={selected}
      />
      <span className="sr-only" role="status">
        {pending ? "Loading older revisions…" : loaded.length ? "Older revisions added." : ""}
      </span>
      {failed ? (
        <span
          className="type-secondary col-span-full basis-full text-muted max-sm:w-0 max-sm:min-w-full"
          role="alert"
        >
          Couldn’t load older revisions. Open the list and try again.
        </span>
      ) : null}
    </>
  );
}

"use client";

import { useState, type ComponentProps } from "react";

import { CopyableValue } from "@/components/ui/copyable-value";
import { SelectField } from "@/components/ui/select";

export type GovernanceChoice = { id: string; label: string };

export function matchesGovernanceSearch(label: string, search: string) {
  return search
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((word) => label.toLowerCase().includes(word));
}

export function GovernanceSelect({
  choices,
  search,
  ...props
}: Omit<ComponentProps<typeof SelectField>, "options" | "label" | "defaultValue" | "value"> & {
  choices: GovernanceChoice[];
  label: string;
  search?: boolean;
  value: string;
}) {
  const [filter, setFilter] = useState("");
  const options = choices.filter(
    ({ id, label }) => id === props.value || matchesGovernanceSearch(label, filter),
  );
  return (
    <div className="min-w-0 space-y-2">
      {search && choices.length > 8 && (
        <label className="block space-y-1">
          <span className="type-secondary text-muted">
            Filter {props.label.toLowerCase()} options
          </span>
          <input
            className="ui-input"
            onChange={(event) => setFilter(event.currentTarget.value)}
            type="search"
            value={filter}
          />
        </label>
      )}
      <SelectField {...props} options={options.map(({ id, label }) => ({ label, value: id }))} />
      {filter.trim() && !choices.some(({ label }) => matchesGovernanceSearch(label, filter)) && (
        <p className="type-secondary text-muted" role="status">
          No matching options.
        </p>
      )}
    </div>
  );
}

export function CopyGovernanceId({ label, value }: { label: string; value: string }) {
  return <CopyableValue label={label} value={value} />;
}

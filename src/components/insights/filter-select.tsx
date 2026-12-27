"use client";

import { useId } from "react";

import { FilterSelectTrigger } from "@/components/ui/filter-controls";
import { Select, SelectContent, SelectItem, type SelectOption } from "@/components/ui/select";

/**
 * A dropdown for the filter row with its label inside the control:
 * "Compare  Previous 30 days". Same height as the other filter controls.
 */
export function FilterSelect({
  align = "start",
  className,
  disabled,
  label,
  name,
  onValueChange,
  options,
  value,
}: {
  align?: "end" | "start";
  className?: string;
  disabled?: boolean;
  /** Short field name shown muted before the value: "Compare", "Stage". */
  label: string;
  name?: string;
  onValueChange?: (value: string) => void;
  options: readonly SelectOption[];
  value: string;
}) {
  const labelId = useId();
  const valueId = useId();
  const selected = options.find((option) => option.value === value);

  return (
    <Select disabled={disabled} name={name} onValueChange={onValueChange} value={value}>
      <FilterSelectTrigger aria-labelledby={`${labelId} ${valueId}`} className={className}>
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-xs text-muted" id={labelId}>
            {label}
          </span>
          <span className="min-w-0 truncate" id={valueId}>
            {selected?.label ?? "Choose"}
          </span>
        </span>
      </FilterSelectTrigger>
      <SelectContent align={align}>
        {options.map((option) => (
          <SelectItem
            disabled={option.disabled}
            key={option.value || "__empty__"}
            value={option.value}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

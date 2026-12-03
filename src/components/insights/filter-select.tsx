"use client";

import { useEffect, useId, useState } from "react";

import { FilterSelectTrigger } from "@/components/ui/filter-controls";
import { Select, SelectContent, SelectItem, type SelectOption } from "@/components/ui/select";

/**
 * A dropdown for the filter row with its label inside the control:
 * "Compare  Previous 30 days". Same height as the other filter controls.
 * Controlled (`value` + `onValueChange`) from a client filter component, or
 * uncontrolled with `name` inside a form.
 */
export function FilterSelect({
  align = "start",
  className,
  defaultValue,
  disabled,
  label,
  name,
  onValueChange,
  options,
  value,
}: {
  align?: "end" | "start";
  className?: string;
  defaultValue?: string;
  disabled?: boolean;
  /** Short field name shown muted before the value: "Compare", "Stage". */
  label: string;
  name?: string;
  onValueChange?: (value: string) => void;
  options: readonly SelectOption[];
  value?: string;
}) {
  const labelId = useId();
  const valueId = useId();
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const [uncontrolled, setUncontrolled] = useState(defaultValue ?? "");
  const current = value ?? uncontrolled;

  // Select restores its own value when the owning form resets; follow it, or
  // the trigger would keep showing the old choice while the form submits the default.
  useEffect(() => {
    const form = trigger?.form;
    if (!form || value !== undefined) return;
    const onReset = () => setUncontrolled(defaultValue ?? "");
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, [defaultValue, trigger, value]);
  const selected = options.find((option) => option.value === current);

  return (
    <Select
      defaultValue={defaultValue}
      disabled={disabled}
      name={name}
      onValueChange={(next) => {
        if (value === undefined) setUncontrolled(next);
        onValueChange?.(next);
      }}
      value={value}
    >
      <FilterSelectTrigger
        aria-labelledby={`${labelId} ${valueId}`}
        className={className}
        ref={setTrigger}
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-xs text-muted" id={labelId}>
            {label}
          </span>
          <span className="min-w-0 truncate" id={valueId}>
            {selected?.label ?? "Choose"}
          </span>
        </span>
      </FilterSelectTrigger>
      <SelectContent
        align={align}
        container={trigger?.closest<HTMLElement>('[aria-modal="true"]') ?? undefined}
      >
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

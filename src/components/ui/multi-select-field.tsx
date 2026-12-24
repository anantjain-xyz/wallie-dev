"use client";

import { useEffect, useRef, useState } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { Button } from "@/components/ui/button";
import { GlassPane } from "@/components/ui/glass";
import { cn } from "@/lib/utils";

export type MultiSelectOption = {
  description?: string;
  label: string;
  value: string;
};

type MultiSelectFieldProps = {
  description: string;
  disabled?: boolean;
  emptyMessage: string;
  error?: string;
  id: string;
  label: string;
  onValuesChange: (values: string[]) => void;
  options: readonly MultiSelectOption[];
  summary: string;
  values: readonly string[];
};

/**
 * Below `sm` the options present as a bottom sheet (CSS only: `ui-multi-select-options` is
 * `position: fixed` there, even while collapsed), so focus moves into it and Escape, the backdrop,
 * or Done close it. Elsewhere, including inside a centred dialog, it stays the inline disclosure.
 */
function presentsAsSheet(options: HTMLElement | null) {
  return options ? getComputedStyle(options).position === "fixed" : false;
}

export function MultiSelectField({
  description,
  disabled = false,
  emptyMessage,
  error,
  id,
  label,
  onValuesChange,
  options,
  summary,
  values,
}: MultiSelectFieldProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isSheet, setIsSheet] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const labelId = `${id}-label`;
  const summaryId = `${id}-summary`;
  const descriptionId = `${id}-description`;
  const errorId = `${id}-error`;
  const optionsId = `${id}-options`;
  const describedBy = error ? `${descriptionId} ${errorId}` : descriptionId;
  const selectedCount = options.filter((option) => values.includes(option.value)).length;

  function toggleValue(value: string) {
    onValuesChange(
      values.includes(value) ? values.filter((item) => item !== value) : [...values, value],
    );
  }

  function collapse({ restoreFocus }: { restoreFocus: boolean }) {
    setIsExpanded(false);
    if (restoreFocus) triggerRef.current?.focus();
  }

  useEffect(() => {
    if (!isExpanded || !isSheet) return;
    optionsRef.current?.querySelector<HTMLElement>("input:not(:disabled)")?.focus();

    // Window capture runs before a surrounding dialog's document-level Escape handler.
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setIsExpanded(false);
      triggerRef.current?.focus();
    }

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isExpanded, isSheet]);

  return (
    <fieldset
      aria-describedby={describedBy}
      aria-invalid={error ? true : undefined}
      className="min-w-0 space-y-1.5"
      disabled={disabled}
    >
      <legend className="text-[13px] font-medium text-foreground" id={labelId}>
        {label}
      </legend>
      <button
        aria-controls={optionsId}
        aria-describedby={describedBy}
        aria-expanded={isExpanded}
        aria-labelledby={`${labelId} ${summaryId}`}
        className={cn("ui-select-trigger w-full", error && "border-danger")}
        id={id}
        onClick={() => {
          setIsSheet(presentsAsSheet(optionsRef.current));
          setIsExpanded((value) => !value);
        }}
        ref={triggerRef}
        type="button"
      >
        <span className="min-w-0 truncate" id={summaryId}>
          {summary}
        </span>
        <ChevronDownIcon
          className={cn("text-muted transition-transform duration-150", isExpanded && "rotate-180")}
        />
      </button>
      <div
        aria-hidden="true"
        className="ui-popup-sheet-backdrop ui-multi-select-backdrop"
        data-glass-skip={isSheet ? "" : undefined}
        hidden={!isExpanded}
        onClick={() => collapse({ restoreFocus: true })}
      />
      <div
        className="ui-multi-select-options"
        data-glass-skip={isSheet ? "" : undefined}
        hidden={!isExpanded}
        id={optionsId}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (isSheet && next instanceof Node && !event.currentTarget.contains(next)) {
            setIsExpanded(false);
          }
        }}
        ref={optionsRef}
      >
        {isSheet && isExpanded ? <GlassPane /> : null}
        <div aria-hidden="true" className="ui-popup-sheet-header">
          <span className="ui-popup-sheet-title">
            {label}
            <span className="ui-multi-select-sheet-count">
              {selectedCount} of {options.length} selected
            </span>
          </span>
        </div>
        <div className="ui-popup-list">
          {options.length === 0 ? (
            <p className="text-xs text-muted">{emptyMessage}</p>
          ) : (
            <ul className="space-y-1">
              {options.map((option, optionIndex) => {
                const optionId = `${id}-option-${optionIndex}`;
                return (
                  <li className="flex items-center gap-2 text-xs" key={option.value}>
                    <input
                      aria-label={`${option.label}${option.description ? ` (${option.description})` : ""}`}
                      checked={values.includes(option.value)}
                      id={optionId}
                      onChange={() => toggleValue(option.value)}
                      type="checkbox"
                    />
                    <label className="flex-1 cursor-pointer" htmlFor={optionId}>
                      <span className="font-medium text-foreground">{option.label}</span>
                      {option.description ? (
                        <span className="text-muted"> ({option.description})</span>
                      ) : null}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="ui-multi-select-sheet-footer" hidden={!isSheet}>
          <Button
            className="ui-button-primary w-full"
            onClick={() => collapse({ restoreFocus: true })}
            type="button"
          >
            Done
          </Button>
        </div>
      </div>
      <p className="type-annotation text-muted" id={descriptionId}>
        {description}
      </p>
      {error ? (
        <p className="text-xs font-medium text-danger" id={errorId}>
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

"use client";

import { useId, useState, type RefObject } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import type { SessionScopeFacets } from "@/features/sessions/list/data";
import { SESSION_LIST_SORT_OPTIONS } from "@/features/sessions/list/sessions-list-mutations";
import {
  SESSION_LIST_DEFAULT_FILTERS,
  SESSION_LIST_STATUS_OPTIONS,
} from "@/features/sessions/list/sessions-list-query-state";
import type { SessionListQueryState } from "@/features/sessions/types";

export type SessionsFilterDraft = Pick<
  SessionListQueryState,
  "scope" | "sort" | "stageSlug" | "status"
>;

export type SessionsFilterSheetProps = {
  aggregate: boolean;
  id?: string;
  initial: SessionsFilterDraft;
  onApply: (draft: SessionsFilterDraft) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  returnFocusRef: RefObject<HTMLElement | null>;
  scopeFacets: SessionScopeFacets;
  scopeOptions: readonly { key: SessionsFilterDraft["scope"]; label: string }[];
  stages: readonly { count: number; label: string; slug: string }[];
  statusLabels: Record<string, string>;
};

type Option = { count?: number; label: string; value: string };

const ALL = "__all__";

function ChoiceGroup({
  legend,
  name,
  onChange,
  options,
  value,
}: {
  legend: string;
  name: string;
  onChange: (value: string) => void;
  options: readonly Option[];
  value: string;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="type-label mb-1 text-muted">{legend}</legend>
      {options.map((option) => (
        <label
          className="flex min-h-11 cursor-pointer items-center gap-3 border-b border-border text-sm text-foreground last:border-b-0"
          key={option.value}
        >
          <input
            checked={value === option.value}
            className="h-4 w-4 shrink-0 accent-[var(--primary)]"
            name={name}
            onChange={() => onChange(option.value)}
            type="radio"
            value={option.value}
          />
          <span className="min-w-0 flex-1 break-words">{option.label}</span>{" "}
          {option.count !== undefined ? (
            <span className="type-annotation shrink-0 tabular-nums text-muted">{option.count}</span>
          ) : null}
        </label>
      ))}
    </fieldset>
  );
}

/**
 * Phone presentation of the Sessions filters: the same URL-driven scope, stage, status and sort
 * as the inline command bar, edited as a draft and applied in one navigation.
 */
export function SessionsFilterSheet({
  aggregate,
  id,
  initial,
  onApply,
  onOpenChange,
  open,
  returnFocusRef,
  scopeFacets,
  scopeOptions,
  stages,
  statusLabels,
}: SessionsFilterSheetProps) {
  const name = useId();
  const [draft, setDraft] = useState<SessionsFilterDraft>(initial);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        bodyClassName="space-y-5"
        closeLabel="Close filters"
        id={id}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocusRef.current?.focus();
        }}
        title="Filters and sort"
        variant="sheet"
      >
        <ChoiceGroup
          legend="Show"
          name={`${name}-scope`}
          onChange={(scope) => setDraft({ ...draft, scope: scope as SessionsFilterDraft["scope"] })}
          options={scopeOptions.map((option) => ({
            count: scopeFacets[option.key],
            label: option.label,
            value: option.key,
          }))}
          value={draft.scope}
        />
        <ChoiceGroup
          legend={aggregate ? "Stage key" : "Stage"}
          name={`${name}-stage`}
          onChange={(slug) => setDraft({ ...draft, stageSlug: slug === ALL ? null : slug })}
          options={[
            { label: aggregate ? "All stage keys" : "All stages", value: ALL },
            ...stages.map((stage) => ({
              count: stage.count,
              label: stage.label,
              value: stage.slug,
            })),
          ]}
          value={draft.stageSlug ?? ALL}
        />
        <ChoiceGroup
          legend="Status"
          name={`${name}-status`}
          onChange={(status) =>
            setDraft({
              ...draft,
              status: SESSION_LIST_STATUS_OPTIONS.find((option) => option === status),
            })
          }
          options={[
            { label: "All statuses", value: ALL },
            ...SESSION_LIST_STATUS_OPTIONS.map((status) => ({
              label: statusLabels[status] ?? status,
              value: status,
            })),
          ]}
          value={draft.status ?? ALL}
        />
        <ChoiceGroup
          legend="Sort by"
          name={`${name}-sort`}
          onChange={(sort) => setDraft({ ...draft, sort: sort as SessionsFilterDraft["sort"] })}
          options={SESSION_LIST_SORT_OPTIONS.map((option) => ({
            label: option.label,
            value: option.key,
          }))}
          value={draft.sort}
        />
        <DialogFooter>
          <Button
            className="ui-button"
            onClick={() => setDraft({ ...SESSION_LIST_DEFAULT_FILTERS, status: undefined })}
            type="button"
          >
            Clear all
          </Button>
          <Button
            className="ui-button-primary"
            onClick={() => {
              onApply(draft);
              onOpenChange(false);
            }}
            type="button"
          >
            Show results
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

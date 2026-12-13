import { useId } from "react";

import { Status } from "@/components/ui/status";
import {
  describeSetupCheckWaiting,
  type SetupCheckTableRow,
} from "@/features/onboarding/setup-check-rows";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";
import { cn } from "@/lib/utils";

/**
 * How the table runs a `run-verification` row action. Without `onClick` the button submits `form`,
 * the same submit the Verify step's main button uses; with it, the button runs `onClick` instead
 * (Refresh checks, while the shown results need refreshing). `label` replaces the row's label.
 */
export type SetupCheckRunVerification = {
  disabled: boolean;
  form: string;
  label?: string;
  onClick?: () => void;
};

// Below 34rem of container width each row stacks: the check and its status on one line, then the
// description, then the next step. The table keeps its semantics; only its display changes.
// Class names stay literal so Tailwind can find them.
const TABLE_CLASS =
  "w-full border-collapse text-[13px] leading-5 @max-[34rem]:block @max-[34rem]:[&_tbody]:block @max-[34rem]:[&_thead]:sr-only";
const ROW_CLASS =
  "border-b border-border align-top last:border-b-0 @max-[34rem]:grid @max-[34rem]:grid-cols-[minmax(0,1fr)_auto] @max-[34rem]:items-center @max-[34rem]:gap-x-3 @max-[34rem]:gap-y-1 @max-[34rem]:py-3";
const CELL_CLASS =
  "min-w-0 px-3 py-3 first:ps-0 last:pe-0 @max-[34rem]:p-0 [overflow-wrap:anywhere]";

export function SetupCheckTable({
  canManage,
  disabled = false,
  label = "Setup checks",
  onOpenStep,
  rows,
  runVerification,
}: {
  /** Row actions render only for workspace owners and admins. */
  canManage: boolean;
  /** Disables every row action, for example while a save is in flight. */
  disabled?: boolean;
  /** The table's accessible name. */
  label?: string;
  onOpenStep: (step: WorkspaceOnboardingStep) => void;
  rows: SetupCheckTableRow[];
  /** Omit to hide `run-verification` actions. */
  runVerification?: SetupCheckRunVerification;
}) {
  const idPrefix = useId();

  return (
    <div className="@container min-w-0">
      <table aria-label={label} className={TABLE_CLASS}>
        <thead>
          <tr className="type-annotation border-b border-border text-left font-semibold uppercase tracking-[0.06em] text-muted">
            <th className="w-[11rem] py-2 pe-3" scope="col">
              Check
            </th>
            <th className="px-3 py-2" scope="col">
              Description
            </th>
            <th className="px-3 py-2" scope="col">
              Status
            </th>
            <th className="py-2 ps-3" scope="col">
              Next step
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const labelId = `${idPrefix}-${row.id}`;
            return (
              <tr
                className={ROW_CLASS}
                data-setup-check={row.id}
                data-status={row.status}
                key={row.id}
              >
                <th
                  className={cn(
                    CELL_CLASS,
                    "text-left font-medium text-foreground",
                    "@max-[34rem]:col-start-1 @max-[34rem]:row-start-1",
                  )}
                  id={labelId}
                  scope="row"
                >
                  {row.label}
                </th>
                <td className={cn(CELL_CLASS, "text-muted", "@max-[34rem]:col-span-2")}>
                  {row.description}
                </td>
                <td
                  className={cn(
                    CELL_CLASS,
                    "whitespace-nowrap",
                    "@max-[34rem]:col-start-2 @max-[34rem]:row-start-1 @max-[34rem]:justify-self-end",
                  )}
                >
                  <Status compact label={row.statusLabel} value={row.statusValue} />
                </td>
                <td className={cn(CELL_CLASS, "@max-[34rem]:col-span-2 @max-[34rem]:empty:hidden")}>
                  <NextStep
                    canManage={canManage}
                    describedBy={labelId}
                    disabled={disabled}
                    onOpenStep={onOpenStep}
                    row={row}
                    runVerification={runVerification}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function NextStep({
  canManage,
  describedBy,
  disabled,
  onOpenStep,
  row,
  runVerification,
}: {
  canManage: boolean;
  describedBy: string;
  disabled: boolean;
  onOpenStep: (step: WorkspaceOnboardingStep) => void;
  row: SetupCheckTableRow;
  runVerification?: SetupCheckRunVerification;
}) {
  if (row.status === "waiting") {
    return <span className="text-muted">{describeSetupCheckWaiting(row.waitingOn)}</span>;
  }
  const { action } = row;
  if (!canManage || !action) return null;
  const className = "ui-button whitespace-nowrap";

  if (action.kind === "open-step") {
    return (
      <button
        aria-describedby={describedBy}
        className={className}
        disabled={disabled}
        onClick={() => onOpenStep(action.step)}
        type="button"
      >
        {action.label}
      </button>
    );
  }
  if (!runVerification) return null;
  const { onClick } = runVerification;
  return (
    <button
      aria-describedby={describedBy}
      className={className}
      disabled={disabled || runVerification.disabled}
      form={onClick ? undefined : runVerification.form}
      onClick={onClick}
      type={onClick ? "button" : "submit"}
    >
      {runVerification.label ?? action.label}
    </button>
  );
}

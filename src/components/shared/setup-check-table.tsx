import { useId, type ReactNode } from "react";

import { Status, type StatusValue } from "@/components/ui/status";
import { cn } from "@/lib/utils";

/**
 * The setup-check table that onboarding (Agent and Verify steps) and Workspace → Integrations →
 * Verify setup share. It only lays rows out; each caller decides what a row's next step is.
 */

export type SetupCheckStatus =
  | "checking"
  | "done"
  | "failed"
  | "needs-action"
  | "skipped"
  | "waiting";

export const SETUP_CHECK_STATUS_LABELS = {
  checking: "Checking",
  done: "Done",
  failed: "Failed",
  "needs-action": "Needs action",
  skipped: "Skipped",
  waiting: "Waiting",
} as const satisfies Record<SetupCheckStatus, string>;

/** The shared `<Status>` value for each row status; pass `statusLabel` as its label. */
export const SETUP_CHECK_STATUS_VALUES = {
  checking: "running",
  done: "complete",
  failed: "failed",
  "needs-action": "needs_attention",
  skipped: "skipped",
  waiting: "upcoming",
} as const satisfies Record<SetupCheckStatus, StatusValue>;

/** What the table reads from a row. */
export type SetupCheckTableBaseRow = {
  description: string;
  id: string;
  label: string;
  status: SetupCheckStatus;
  statusLabel: (typeof SETUP_CHECK_STATUS_LABELS)[SetupCheckStatus];
  statusValue: StatusValue;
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

export function SetupCheckTableBase<Row extends SetupCheckTableBaseRow>({
  label = "Setup checks",
  renderNextStep,
  rows,
}: {
  /** The table's accessible name. */
  label?: string;
  /**
   * The row's Next step cell. `describedBy` is the id of the row's check name, for an action's
   * `aria-describedby`.
   */
  renderNextStep: (row: Row, describedBy: string) => ReactNode;
  rows: Row[];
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
            <th className="whitespace-nowrap py-2 ps-3" scope="col">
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
                  {renderNextStep(row, labelId)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

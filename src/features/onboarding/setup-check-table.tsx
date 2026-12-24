import { SetupCheckTableBase } from "@/components/shared/setup-check-table";
import { Button } from "@/components/ui/button";
import type { SetupCheckTableRow } from "@/features/onboarding/setup-check-rows";
import { describeSetupCheckWaiting } from "@/features/onboarding/setup-check-status";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";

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

/** Onboarding's setup-check table: the shared table with onboarding step and verify actions. */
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
  return (
    <SetupCheckTableBase
      label={label}
      renderNextStep={(row, describedBy) => (
        <NextStep
          canManage={canManage}
          describedBy={describedBy}
          disabled={disabled}
          onOpenStep={onOpenStep}
          row={row}
          runVerification={runVerification}
        />
      )}
      rows={rows}
    />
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
      <Button
        aria-describedby={describedBy}
        className={className}
        disabled={disabled}
        onClick={() => onOpenStep(action.step)}
        type="button"
      >
        {action.label}
      </Button>
    );
  }
  if (!runVerification) return null;
  const { onClick } = runVerification;
  return (
    <Button
      aria-describedby={describedBy}
      className={className}
      disabled={disabled || runVerification.disabled}
      form={onClick ? undefined : runVerification.form}
      onClick={onClick}
      type={onClick ? "button" : "submit"}
    >
      {runVerification.label ?? action.label}
    </Button>
  );
}

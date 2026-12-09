import type { RefObject } from "react";

import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { canSkipOnboardingStep, type OnboardingStepRailItem } from "@/features/onboarding/flow";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";
import { cn } from "@/lib/utils";

const stepStateLabels = {
  available: "Not finished",
  blocked: "Blocked",
  completed: "Completed",
  "needs-review": "Needs verification",
  "not-recorded": "Not recorded",
  skipped: "Skipped",
} as const;

export function SetupStepMap({
  canSelect,
  disclosureRef,
  hasCompletedBefore,
  isCompleted,
  items,
  onSelect,
  verificationNeedsAttention,
}: {
  canSelect: boolean;
  disclosureRef: RefObject<HTMLDetailsElement | null>;
  hasCompletedBefore: boolean;
  isCompleted: boolean;
  items: readonly OnboardingStepRailItem[];
  onSelect: (step: WorkspaceOnboardingStep, returnFocus: HTMLElement) => void;
  verificationNeedsAttention: boolean;
}) {
  const steps = items.map((step) => {
    const state: keyof typeof stepStateLabels =
      step.displayState !== "completed"
        ? step.displayState
        : step.id === "verify" && verificationNeedsAttention
          ? "needs-review"
          : hasCompletedBefore && canSkipOnboardingStep(step.id)
            ? "not-recorded"
            : "completed";
    return { ...step, state };
  });
  const completed = steps.filter(({ state }) => state === "completed").length;
  const skipped = steps.filter(({ state }) => state === "skipped").length;

  return (
    <details className="group mb-4 border-y border-border" ref={disclosureRef}>
      <summary className="grid min-h-12 cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-content px-2 py-1.5 text-[13px] leading-5 hover:bg-control-hover sm:grid-cols-[auto_1fr_auto] sm:gap-x-4 [&::-webkit-details-marker]:hidden">
        <span className="font-semibold tabular-nums" id="onboarding-step-position">
          Step {steps.find(({ isActive }) => isActive)?.position} of {steps.length}
        </span>
        <span className="row-start-2 text-xs text-muted tabular-nums sm:row-auto sm:border-l sm:border-border-strong sm:pl-4 sm:text-[13px]">
          {isCompleted
            ? verificationNeedsAttention
              ? "Verification needs attention"
              : "Setup complete"
            : `${completed} completed${skipped ? `, ${skipped} skipped` : ""}`}
        </span>
        <span className="col-start-2 row-span-2 row-start-1 inline-flex items-center justify-end gap-1 font-medium sm:col-start-auto sm:row-auto">
          All setup steps
          <ChevronDownIcon className="shrink-0 group-open:rotate-180" />
        </span>
      </summary>
      <nav aria-label="Setup steps" className="pb-2">
        <ol className="grid gap-1 sm:grid-cols-2 sm:gap-x-4">
          {steps.map((step) => {
            const label = step.id === "linear" ? "Linear (optional)" : step.shortTitle;
            const stateLabel =
              step.isActive && step.state === "available" ? "" : stepStateLabels[step.state];
            return (
              <li key={step.id}>
                <button
                  aria-current={step.isActive ? "step" : undefined}
                  aria-label={stateLabel ? `${label} ${stateLabel}` : label}
                  className={cn(
                    "grid min-h-11 w-full grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-1 rounded-content px-2 py-1 text-left text-[13px] disabled:cursor-not-allowed disabled:opacity-60",
                    step.isActive ? "bg-accent-soft text-accent" : "hover:bg-control-hover",
                  )}
                  disabled={!canSelect || !step.isNavigable}
                  onClick={(event) => onSelect(step.id, event.currentTarget)}
                  type="button"
                >
                  <span aria-hidden="true" className="text-xs text-muted tabular-nums">
                    {step.position}
                  </span>
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                    {step.shortTitle}
                    {step.id === "linear" ? (
                      <span className="text-xs font-normal text-muted"> (optional)</span>
                    ) : null}
                  </span>
                  <span className="flex flex-wrap items-center justify-end gap-x-2 text-right text-xs text-muted">
                    {step.isActive ? (
                      <span aria-hidden="true" className="font-semibold text-accent">
                        Current step
                      </span>
                    ) : null}
                    {stateLabel}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>
    </details>
  );
}

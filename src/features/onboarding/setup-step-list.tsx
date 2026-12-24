"use client";

import { useState } from "react";

import { CheckIcon } from "@/components/shared/icons/check-icon";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { canSkipOnboardingStep, type OnboardingStepRailItem } from "@/features/onboarding/flow";
import type { WorkspaceOnboardingStep } from "@/lib/onboarding/contracts";
import { cn } from "@/lib/utils";

type StepStatus =
  | "available"
  | "blocked"
  | "completed"
  | "needs-check"
  | "not-recorded"
  | "skipped";

/**
 * One status signal per row: a glyph, plus this word for screen readers. Only
 * the statuses with `visible: true` also show the word, as a short annotation.
 */
const statusWords: Record<StepStatus, { visible: boolean; word: string }> = {
  available: { visible: false, word: "Not finished" },
  blocked: { visible: false, word: "Blocked" },
  completed: { visible: false, word: "Completed" },
  "needs-check": { visible: true, word: "Needs check" },
  "not-recorded": { visible: false, word: "Not recorded" },
  skipped: { visible: true, word: "Skipped" },
};

const segmentTones: Record<StepStatus, string> = {
  available: "bg-border-strong",
  blocked: "bg-border-strong",
  completed: "bg-success",
  "needs-check": "bg-warning",
  "not-recorded": "bg-border-strong",
  skipped: "bg-muted/50",
};

function stepStatus(
  step: OnboardingStepRailItem,
  hasCompletedBefore: boolean,
  verificationNeedsAttention: boolean,
): StepStatus {
  if (step.displayState !== "completed") return step.displayState;
  if (step.id === "verify" && verificationNeedsAttention) return "needs-check";
  // Finished setup marks every step completed, so an optional step's outcome is unknown.
  if (hasCompletedBefore && canSkipOnboardingStep(step.id)) return "not-recorded";
  return "completed";
}

function StepGlyph({
  isActive,
  position,
  status,
}: {
  isActive: boolean;
  position: number;
  status: StepStatus;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-[18px] shrink-0 place-items-center rounded-full text-xs font-semibold leading-none tabular-nums",
        status === "completed" && "bg-success-soft text-success",
        status === "needs-check" && "bg-warning-soft text-warning",
        status === "skipped" && "border border-dashed border-border-strong text-muted",
        (status === "available" || status === "blocked" || status === "not-recorded") &&
          (isActive
            ? "border border-current text-accent"
            : "border border-border-strong text-muted"),
      )}
      data-step-status={status}
    >
      {status === "completed" ? (
        <CheckIcon className="size-3" />
      ) : status === "needs-check" ? (
        "!"
      ) : (
        position
      )}
    </span>
  );
}

/**
 * The setup steps as one ordered list: an always-visible rail beside the step
 * on lg screens, and a one-line "Step 3 of 7 · Pipeline" toggle with a segment
 * bar above it on smaller screens.
 */
export function SetupStepList({
  canSelect,
  hasCompletedBefore,
  items,
  onSelect,
  verificationNeedsAttention,
}: {
  canSelect: boolean;
  hasCompletedBefore: boolean;
  items: readonly OnboardingStepRailItem[];
  onSelect: (step: WorkspaceOnboardingStep, returnFocus: HTMLElement) => void;
  verificationNeedsAttention: boolean;
}) {
  const steps = items.map((step) => ({
    ...step,
    status: stepStatus(step, hasCompletedBefore, verificationNeedsAttention),
  }));
  const active = steps.find(({ isActive }) => isActive) ?? steps[0]!;
  const [expanded, setExpanded] = useState(false);
  const [expandedFor, setExpandedFor] = useState(active.id);
  // Collapse the small-screen list whenever the step changes (adjusted while rendering).
  if (expandedFor !== active.id) {
    setExpandedFor(active.id);
    setExpanded(false);
  }

  return (
    <nav
      aria-label="Setup steps"
      className="min-w-0 max-lg:rounded-panel max-lg:border max-lg:p-1 max-lg:border-(--panel-edge) max-lg:bg-panel max-lg:shadow-(--shadow-panel) lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:self-start lg:overflow-y-auto"
    >
      <button
        aria-controls="onboarding-step-list"
        aria-expanded={expanded}
        className="flex min-h-11 w-full items-center gap-2 rounded-content px-2 pt-1.5 text-left text-[13px] leading-5 hover:bg-control-hover lg:hidden"
        onClick={() => setExpanded((open) => !open)}
        type="button"
      >
        <span className="shrink-0 font-semibold tabular-nums" id="onboarding-step-position">
          Step {active.position} of {steps.length}
        </span>
        <span aria-hidden="true" className="text-muted">
          ·
        </span>
        <span className="min-w-0 truncate">{active.shortTitle}</span>
        <ChevronDownIcon
          className={cn(
            "ml-auto shrink-0 text-muted transition-transform",
            expanded && "rotate-180",
          )}
        />
      </button>
      <div aria-hidden="true" className="flex gap-1 px-2 pb-2.5 pt-1 lg:hidden">
        {steps.map((step) => (
          <span
            className={cn(
              "h-1 min-w-0 flex-1 rounded-full",
              step.isActive ? "bg-accent" : segmentTones[step.status],
            )}
            data-segment-status={step.status}
            key={step.id}
          />
        ))}
      </div>
      <ol
        className={cn("space-y-0.5 pb-2 lg:pb-0", !expanded && "max-lg:hidden")}
        id="onboarding-step-list"
      >
        {steps.map((step) => {
          const { visible, word } = statusWords[step.status];
          // The current step needs no "Not finished": aria-current already says where you are.
          const spokenWord = step.isActive && step.status === "available" ? null : word;
          return (
            <li key={step.id}>
              <button
                aria-current={step.isActive ? "step" : undefined}
                className={cn(
                  "settings-anchor w-full justify-start text-left disabled:cursor-not-allowed disabled:opacity-60",
                  step.isActive && "settings-anchor-active",
                )}
                disabled={!canSelect || !step.isNavigable}
                // The list collapses once the step actually changes: a discard
                // prompt returns focus here, so it must stay visible until then.
                onClick={(event) => onSelect(step.id, event.currentTarget)}
                type="button"
              >
                <StepGlyph isActive={step.isActive} position={step.position} status={step.status} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  {step.shortTitle}
                  {step.id === "linear" ? (
                    <>
                      {" "}
                      <span className="sr-only">(optional)</span>
                    </>
                  ) : null}
                </span>
                {spokenWord ? (
                  <>
                    {" "}
                    <span
                      className={cn(
                        visible ? "type-annotation shrink-0 font-normal" : "sr-only",
                        step.status === "needs-check" ? "text-warning" : "text-muted",
                      )}
                    >
                      {spokenWord}
                    </span>
                  </>
                ) : null}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

"use client";

import type { ReactNode } from "react";

import { ArrowLeftIcon } from "@/components/shared/icons/arrow-left-icon";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { SAVE_CHANGES_LABEL, type StepFooterState } from "@/features/onboarding/footer-state";
import { cn } from "@/lib/utils";

import styles from "./onboarding-worksheet.module.css";

export const CONTINUE_REASON_ID = "onboarding-continue-reason";

const quietAction =
  "inline-flex min-h-11 items-center gap-1.5 rounded-content px-2 text-[13px] font-medium hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-60";

type StepFooterProps = {
  onBack: () => void;
  onContinue: () => void;
  onReviewVerification: () => void;
  /** Saves the step's edits without leaving it, once setup has finished. */
  onSave: () => void;
  onSkip: () => void;
  /** The "Back to sessions" link shown once setup has finished. */
  sessionsLink: ReactNode;
  state: StepFooterState;
};

/**
 * The setup flow's sticky action bar: Back on the left; on the right the reason Continue
 * can't be used yet, then Skip when the step allows it, then Continue. Continue stays
 * visible while it can't be used, with the reason linked to it.
 */
export function StepFooter({
  onBack,
  onContinue,
  onReviewVerification,
  onSave,
  onSkip,
  sessionsLink,
  state,
}: StepFooterProps) {
  if (state.kind === "hidden") return null;
  if (state.kind === "steps" && !state.back && !state.skip && !state.continue) return null;

  const footerClassName =
    "sticky bottom-0 z-10 -mx-4 -mb-4 mt-5 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-b-content border-t border-border bg-sheet px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:-mx-8 sm:-mb-6 sm:mt-6 sm:px-8";

  if (state.kind === "completed") {
    const { save } = state;
    const saveReason = save?.blockedReason ?? null;
    return (
      <footer className={footerClassName} data-onboarding-step-footer>
        <button
          className={quietAction}
          disabled={state.disabled}
          onClick={onReviewVerification}
          type="button"
        >
          Review verification
        </button>
        {sessionsLink}
        {save ? (
          <>
            {saveReason ? (
              <p
                className="type-secondary order-first w-full text-right text-muted [overflow-wrap:anywhere] sm:order-none sm:w-auto sm:min-w-0 sm:flex-1"
                id={CONTINUE_REASON_ID}
              >
                {saveReason}
              </p>
            ) : null}
            <button
              aria-describedby={saveReason ? CONTINUE_REASON_ID : undefined}
              className={cn("ui-button-primary ml-auto min-h-11", styles.continue)}
              disabled={save.disabled}
              onClick={onSave}
              type="button"
            >
              <ActionButtonLabel
                idle={SAVE_CHANGES_LABEL}
                pending={save.pending}
                pendingLabel="Saving…"
              />
            </button>
          </>
        ) : null}
      </footer>
    );
  }

  const { back, skip } = state;
  const next = state.continue;
  const reason = next?.blockedReason ?? null;

  return (
    <footer className={footerClassName} data-onboarding-step-footer>
      {back ? (
        <button
          className={cn(quietAction, "-ml-2")}
          disabled={back.disabled}
          onClick={onBack}
          type="button"
        >
          <ActionButtonLabel
            idle={
              <>
                <ArrowLeftIcon />
                Back
              </>
            }
            pending={back.pending}
            pendingLabel="Saving…"
          />
        </button>
      ) : null}
      {reason ? (
        <p
          className="type-secondary order-first w-full text-right text-muted [overflow-wrap:anywhere] sm:order-none sm:w-auto sm:min-w-0 sm:flex-1"
          id={CONTINUE_REASON_ID}
        >
          {reason}
        </p>
      ) : null}
      {skip || next ? (
        <div className="ml-auto flex items-center gap-2">
          {skip ? (
            <button
              className="ui-button min-h-11"
              disabled={skip.disabled}
              onClick={onSkip}
              type="button"
            >
              <ActionButtonLabel idle={skip.label} pending={skip.pending} pendingLabel="Saving…" />
            </button>
          ) : null}
          {next ? (
            <button
              aria-describedby={reason ? CONTINUE_REASON_ID : undefined}
              className={cn("ui-button-primary min-h-11", styles.continue)}
              disabled={next.disabled}
              onClick={onContinue}
              type="button"
            >
              <ActionButtonLabel idle={next.label} pending={next.pending} pendingLabel="Saving…" />
            </button>
          ) : null}
        </div>
      ) : null}
    </footer>
  );
}

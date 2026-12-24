"use client";

import type { ReactNode } from "react";

import { ArrowLeftIcon } from "@/components/shared/icons/arrow-left-icon";
import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { GlassFill } from "@/components/ui/glass";
import type { StepFooterContinue, StepFooterState } from "@/features/onboarding/footer-state";
import { cn } from "@/lib/utils";

import styles from "./onboarding-worksheet.module.css";

export const CONTINUE_REASON_ID = "onboarding-continue-reason";

const quietAction =
  "inline-flex min-h-11 items-center gap-1.5 rounded-content px-2 text-[13px] font-medium hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-60";

type StepFooterProps = {
  onBack: () => void;
  onContinue: () => void;
  onReviewVerification: () => void;
  onSkip: () => void;
  /** The "Back to sessions" link shown once setup has finished. */
  sessionsLink: ReactNode;
  state: StepFooterState;
};

function ContinueReason({ next }: { next: StepFooterContinue | null }) {
  if (!next?.blockedReason) return null;
  return (
    <p
      className="type-secondary order-first w-full text-right text-muted [overflow-wrap:anywhere] sm:order-none sm:w-auto sm:min-w-0 sm:flex-1"
      id={CONTINUE_REASON_ID}
    >
      {next.blockedReason}
    </p>
  );
}

/**
 * Continue, or the step's own primary action in its place. A step that names a form gets a
 * submit button for that form, so the form's submit handler runs rather than `onContinue`.
 */
function ContinueButton({
  next,
  onContinue,
}: {
  next: StepFooterContinue;
  onContinue: () => void;
}) {
  return (
    <button
      aria-describedby={next.blockedReason ? CONTINUE_REASON_ID : undefined}
      className={cn("ui-button-primary min-h-11", styles.continue)}
      disabled={next.disabled}
      {...(next.form
        ? { form: next.form, type: "submit" as const }
        : { onClick: onContinue, type: "button" as const })}
    >
      <GlassFill material="tinted" swell={false} />
      <ActionButtonLabel
        idle={next.label}
        pending={next.pending}
        pendingLabel={next.pendingLabel}
      />
    </button>
  );
}

/**
 * The setup flow's sticky action bar: Back on the left; on the right the reason Continue
 * can't be used yet, then Skip when the step allows it, then Continue. Continue stays
 * visible while it can't be used, with the reason linked to it. A step may put its own
 * primary action, such as Verify's "Verify setup", in Continue's place.
 *
 * The bar's glass holds still: glass that swells also melts into any button near it, and the
 * step's own buttons scroll right under this bar.
 */
export function StepFooter({
  onBack,
  onContinue,
  onReviewVerification,
  onSkip,
  sessionsLink,
  state,
}: StepFooterProps) {
  if (state.kind === "hidden") return null;
  if (state.kind === "steps" && !state.back && !state.skip && !state.continue) return null;

  const footerClassName =
    "sticky bottom-0 z-10 -mx-4 -mb-4 mt-5 flex flex-wrap items-center gap-2 border-t border-border bg-sheet px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:-mx-8 sm:-mb-6 sm:mt-6 sm:px-8";

  if (state.kind === "completed") {
    return (
      <footer className={footerClassName} data-onboarding-step-footer>
        {state.review ? (
          <button
            className={cn(quietAction, "-ml-2")}
            disabled={state.disabled}
            onClick={onReviewVerification}
            type="button"
          >
            Review verification
          </button>
        ) : null}
        <ContinueReason next={state.action} />
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {state.action ? <ContinueButton next={state.action} onContinue={onContinue} /> : null}
          {sessionsLink}
        </div>
      </footer>
    );
  }

  const { back, skip } = state;
  const next = state.continue;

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
      <ContinueReason next={next} />
      {skip || next ? (
        <div className="ml-auto flex items-center gap-2">
          {skip ? (
            <button
              className="ui-button min-h-11"
              disabled={skip.disabled}
              onClick={onSkip}
              type="button"
            >
              <GlassFill material="clear" surface="hybrid" swell={false} />
              <ActionButtonLabel idle={skip.label} pending={skip.pending} pendingLabel="Saving…" />
            </button>
          ) : null}
          {next ? <ContinueButton next={next} onContinue={onContinue} /> : null}
        </div>
      ) : null}
    </footer>
  );
}

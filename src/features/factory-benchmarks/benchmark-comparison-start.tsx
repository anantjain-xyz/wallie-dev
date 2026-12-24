"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { GlassFill } from "@/components/ui/glass";
import { InlineActionMessage } from "@/features/settings/settings-ui";
import type { FlashMessage } from "@/features/settings/settings-types";
import { useApiAction } from "@/features/settings/use-api-action";

type ScheduleCommand =
  | { action: "resume" }
  | {
      action: "configure";
      runnerRevision: string;
      inferenceConnectionRevision: string;
      maxAdmittedTrials: number;
      factoryConcurrencyLimit: number;
      budgetLimitUsd: number;
      executionReserveUsd: number;
      evaluationReserveUsd: number;
    };

/**
 * Posts one schedule command. The page is not refreshed on success: the
 * refreshed page no longer offers the control, which would take the success
 * message and focus with it. Each control refreshes once the member moves on.
 */
/**
 * The route answers with the schedule as it now stands. A repeated command can
 * acknowledge a schedule that is paused or canceled, so the message follows the
 * returned state rather than the command that was sent.
 */
function resultText(activeText: string) {
  return (payload: unknown) => {
    const state =
      payload && typeof payload === "object" && "state" in payload ? payload.state : undefined;
    if (state === "active") return activeText;
    if (state === "paused") return "The schedule is paused, so no trials were started.";
    if (state === "canceled") return "The schedule is canceled, so no trials will start.";
    return "The request was accepted.";
  };
}

function useSchedule(endpoint: string, activeText: string) {
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [done, setDone] = useState(false);
  const action = useApiAction<unknown, [ScheduleCommand]>({
    call: (command) =>
      fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      }),
    errorText: "Could not change the comparison’s schedule.",
    setFlashMessage: setMessage,
    successText: resultText(activeText),
    onSuccess: () => setDone(true),
  });
  return { action, done, message, setMessage };
}

/** Resumes a paused comparison. Shown only to factory managers who can edit it. */
export function BenchmarkComparisonResume({ endpoint }: { endpoint: string }) {
  const router = useRouter();
  const showProgress = useRef<HTMLButtonElement>(null);
  const { action, done, message, setMessage } = useSchedule(
    endpoint,
    "Schedule resumed. Waiting trials start as capacity and budget allow.",
  );
  useEffect(() => {
    if (done) showProgress.current?.focus();
  }, [done]);
  return (
    <div className="grid justify-items-start gap-2">
      {done ? (
        <Button
          className="ui-button"
          onClick={() => router.refresh()}
          ref={showProgress}
          type="button"
        >
          Show progress
        </Button>
      ) : (
        <Button
          className="ui-button ui-button-primary"
          disabled={action.isBusy}
          onClick={() => {
            setMessage(null);
            void action.run({ action: "resume" });
          }}
          type="button"
        >
          <ActionButtonLabel
            idle="Resume trials"
            pending={action.isBusy}
            pendingLabel="Resuming…"
          />
        </Button>
      )}
      <InlineActionMessage message={message} />
    </div>
  );
}

function readNumber(fields: FormData, name: string) {
  const value = fields.get(name);
  return typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
}

/**
 * Starts the trials of a frozen comparison that has never been scheduled,
 * with the qualified runner and the exact connection revision it was frozen
 * with. The limits are the admin's to set; nothing is prefilled except the
 * trial count the comparison plans.
 */
export function BenchmarkComparisonStart({
  connectionRevision,
  endpoint,
  eligibleTrials,
  runnerRevision,
}: {
  connectionRevision: string;
  endpoint: string;
  eligibleTrials: number;
  /** Passed from the server: the runner module pulls in Node-only code. */
  runnerRevision: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { action, done, message, setMessage } = useSchedule(
    endpoint,
    "Trials started. The worker admits them as capacity and budget allow.",
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const command = {
      action: "configure" as const,
      runnerRevision,
      inferenceConnectionRevision: connectionRevision,
      maxAdmittedTrials: readNumber(fields, "maxAdmittedTrials"),
      factoryConcurrencyLimit: readNumber(fields, "factoryConcurrencyLimit"),
      budgetLimitUsd: readNumber(fields, "budgetLimitUsd"),
      executionReserveUsd: readNumber(fields, "executionReserveUsd"),
      evaluationReserveUsd: readNumber(fields, "evaluationReserveUsd"),
    };
    if (
      [
        command.maxAdmittedTrials,
        command.factoryConcurrencyLimit,
        command.budgetLimitUsd,
        command.executionReserveUsd,
        command.evaluationReserveUsd,
      ].some((value) => !Number.isFinite(value))
    ) {
      setMessage({ kind: "error", text: "Fill in every limit." });
      return;
    }
    if (command.executionReserveUsd > command.budgetLimitUsd) {
      setMessage({ kind: "error", text: "The run reserve can’t be more than the budget." });
      return;
    }
    setMessage(null);
    void action.run(command);
  }

  return (
    <>
      <Button
        aria-haspopup="dialog"
        className="ui-button ui-button-primary"
        onClick={() => {
          setMessage(null);
          setOpen(true);
        }}
        ref={trigger}
        type="button"
      >
        Start trials
      </Button>
      <Dialog
        onOpenChange={(next) => {
          if (next || action.isBusy) return;
          setOpen(false);
          // Started: the refreshed page shows progress instead of this button.
          if (done) router.refresh();
        }}
        open={open}
      >
        <DialogContent
          description="Set the limits the worker admits trials within. Live routing doesn’t change."
          dismissible={!action.isBusy}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
          title="Start trials"
        >
          {done ? (
            <>
              <InlineActionMessage message={message} />
              <DialogFooter>
                <DialogClose className="ui-button">
                  <GlassFill />
                  Close
                </DialogClose>
              </DialogFooter>
            </>
          ) : (
            <form className="space-y-4" onChange={() => setMessage(null)} onSubmit={submit}>
              <InlineActionMessage message={message} />
              <fieldset
                aria-busy={action.isBusy}
                className="grid min-w-0 grid-cols-2 items-end gap-2.5 sm:gap-3"
                disabled={action.isBusy}
              >
                <legend className="sr-only">Schedule limits</legend>
                <label className="type-label grid gap-1.5">
                  Trial limit
                  <input
                    className="ui-input w-full min-w-0"
                    defaultValue={eligibleTrials}
                    max={Math.min(10_000, eligibleTrials)}
                    min={1}
                    name="maxAdmittedTrials"
                    required
                    step={1}
                    type="number"
                  />
                </label>
                <label className="type-label grid gap-1.5">
                  Trials at a time
                  <input
                    className="ui-input w-full min-w-0"
                    max={100}
                    min={1}
                    name="factoryConcurrencyLimit"
                    required
                    step={1}
                    type="number"
                  />
                </label>
                <label className="type-label col-span-2 grid gap-1.5">
                  Budget (USD)
                  <input
                    className="ui-input w-full min-w-0"
                    max={1_000_000}
                    min={0}
                    name="budgetLimitUsd"
                    required
                    step={0.000001}
                    type="number"
                  />
                </label>
                <label className="type-label grid gap-1.5">
                  Reserve per run (USD)
                  <input
                    className="ui-input w-full min-w-0"
                    max={1_000_000}
                    min={0.000001}
                    name="executionReserveUsd"
                    required
                    step={0.000001}
                    type="number"
                  />
                </label>
                <label className="type-label grid gap-1.5">
                  Reserve per scoring (USD)
                  <input
                    className="ui-input w-full min-w-0"
                    max={1_000_000}
                    min={0}
                    name="evaluationReserveUsd"
                    required
                    step={0.000001}
                    type="number"
                  />
                </label>
              </fieldset>
              <p className="type-secondary text-muted">
                The budget limits admission using reserves and known costs. It is not a hard cap on
                provider charges, so don’t start if you need a guaranteed spend ceiling.
              </p>
              <DialogFooter>
                <DialogClose className="ui-button" disabled={action.isBusy}>
                  <GlassFill />
                  Cancel
                </DialogClose>
                <Button
                  className="ui-button ui-button-primary"
                  disabled={action.isBusy}
                  type="submit"
                >
                  <ActionButtonLabel
                    idle="Start trials"
                    pending={action.isBusy}
                    pendingLabel="Starting…"
                  />
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

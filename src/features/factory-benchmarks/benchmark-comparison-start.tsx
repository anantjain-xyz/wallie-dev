"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@/components/ui/dialog";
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

function useSchedule(endpoint: string, successText: string) {
  const router = useRouter();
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
    successText,
    onSuccess: () => {
      setDone(true);
      router.refresh();
    },
  });
  return { action, done, message, setMessage };
}

/** Resumes a paused comparison. Shown only to factory managers who can edit it. */
export function BenchmarkComparisonResume({ endpoint }: { endpoint: string }) {
  const { action, done, message, setMessage } = useSchedule(
    endpoint,
    "Schedule resumed. Waiting trials start as capacity and budget allow.",
  );
  return (
    <div className="grid justify-items-start gap-2">
      {done ? null : (
        <button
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
        </button>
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
      <button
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
      </button>
      <Dialog
        onOpenChange={(next) => {
          if (!next && !action.isBusy) setOpen(false);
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
                <DialogClose className="ui-button">Close</DialogClose>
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
                  Cancel
                </DialogClose>
                <button
                  className="ui-button ui-button-primary"
                  disabled={action.isBusy}
                  type="submit"
                >
                  <ActionButtonLabel
                    idle="Start trials"
                    pending={action.isBusy}
                    pendingLabel="Starting…"
                  />
                </button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

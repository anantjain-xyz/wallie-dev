"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { SelectField, type SelectOption } from "@/components/ui/select";

import {
  ImprovementRequestStalled,
  postImprovementCommand,
  routeError,
} from "./improvement-request";

export type QualificationChoices = {
  /** The connection of each runtime qualification's model provider, by qualification ID. */
  inferenceConnectionRevisions: Readonly<Record<string, string>>;
  baseRevisionId: string;
  candidateRevisionId: string;
  suites: readonly (SelectOption & { purpose: string })[];
  policies: readonly SelectOption[];
  scorers: readonly SelectOption[];
  profiles: readonly SelectOption[];
  /** Runtime qualifications usable for both arms, per suite revision. */
  availability: Readonly<Record<string, readonly string[]>>;
  /** A targeted and held-out pair that shares at least one runtime, selected first. */
  initial: { targeted: string; holdout: string };
};

const percentToBps = (value: number) => Math.round(value * 100);
/** Basis points hold two decimal places of a percent; anything finer would be rounded away. */
const fitsBps = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const percentFields = [
  "minimumCoverage",
  "minimumPassRate",
  "maxPassRateDrop",
  "maxCostIncrease",
  "maxLatencyIncrease",
];

/**
 * Builds the validation command from the form. Percentages are entered as
 * percent and sent as basis points; money is USD. Returns an error sentence
 * when a value is out of range, so nothing is sent.
 */
export function qualificationCommand(
  choices: QualificationChoices,
  fields: Record<string, string>,
  requestId: string,
) {
  const number = (name: string) => Number(fields[name]);
  const { targetedSuite, holdoutSuite, policy, scorer, profile } = fields;
  if (!targetedSuite || !holdoutSuite || !policy || !scorer || !profile) {
    return { error: "Choose both suites, the replay policy, the scorer and the runtime." };
  }
  if (targetedSuite === holdoutSuite) {
    return { error: "Choose different targeted and held-out suites." };
  }
  const inferenceConnectionRevision = choices.inferenceConnectionRevisions[profile];
  if (!inferenceConnectionRevision) {
    return { error: "Choose a runtime whose provider has a benchmark inference connection." };
  }
  const numbers = [
    "repetitions",
    "seed",
    "timeoutSeconds",
    "maxAdmittedTrials",
    "concurrency",
    "targetedBudget",
    "holdoutBudget",
    "evaluationBudget",
    "executionReserve",
    "evaluationReserve",
    "minimumTasks",
    "minimumCoverage",
    "minimumPassRate",
    "maxPassRateDrop",
    "maxCostIncrease",
    "maxLatencyIncrease",
  ];
  if (numbers.some((name) => fields[name] === "" || !Number.isFinite(number(name)))) {
    return { error: "Fill in every limit and threshold." };
  }
  if (percentFields.some((name) => !fitsBps(number(name)))) {
    return { error: "Enter percentages and points with at most two decimal places." };
  }
  if (
    number("executionReserve") > Math.min(number("targetedBudget"), number("holdoutBudget")) ||
    number("evaluationReserve") > number("evaluationBudget")
  ) {
    return { error: "Each suite and evaluation budget must cover one trial’s reserve." };
  }
  return {
    command: {
      requestId,
      targetedSuiteRevisionId: targetedSuite,
      holdoutSuiteRevisionId: holdoutSuite,
      policyRevisionId: policy,
      scorerRevisionId: scorer,
      candidates: [choices.baseRevisionId, choices.candidateRevisionId].map(
        (definitionRevisionId) => ({
          definitionRevisionId,
          qualificationId: profile,
          workerRuntime: "workerd",
        }),
      ),
      execution: {
        repetitions: number("repetitions"),
        seed: number("seed"),
        timeoutMs: number("timeoutSeconds") * 1_000,
        inferenceConnectionRevision,
        executionReserveUsd: number("executionReserve"),
        evaluationReserveUsd: number("evaluationReserve"),
        evaluationBudgetLimitUsd: number("evaluationBudget"),
        targetedBudgetLimitUsd: number("targetedBudget"),
        holdoutBudgetLimitUsd: number("holdoutBudget"),
        factoryConcurrencyLimit: number("concurrency"),
        maxAdmittedTrials: number("maxAdmittedTrials"),
      },
      thresholds: {
        minimumIndependentTasks: number("minimumTasks"),
        minimumCoverageBps: percentToBps(number("minimumCoverage")),
        minimumCandidatePassRateBps: percentToBps(number("minimumPassRate")),
        maxPassRateDropBps: percentToBps(number("maxPassRateDrop")),
        maxMeanCostIncreaseBps: percentToBps(number("maxCostIncrease")),
        maxP95LatencyIncreaseBps: percentToBps(number("maxLatencyIncrease")),
      },
    },
  };
}

function NumberField({
  defaultValue,
  hint,
  label,
  max,
  min,
  name,
  step = 1,
}: {
  defaultValue?: number;
  hint?: ReactNode;
  label: string;
  max?: number;
  min: number;
  name: string;
  step?: number | "any";
}) {
  return (
    <label className="block min-w-0 space-y-1">
      <span className="type-label">{label}</span>
      <input
        className="ui-input"
        defaultValue={defaultValue}
        inputMode="decimal"
        max={max}
        min={min}
        name={name}
        required
        step={step}
        type="number"
      />
      {hint ? <span className="type-annotation block text-muted">{hint}</span> : null}
    </label>
  );
}

export function ImprovementRunQualification({
  choices,
  endpoint,
}: {
  choices: QualificationChoices;
  endpoint: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One request ID per dialog session, so a retry after a lost response replays.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [targeted, setTargeted] = useState(choices.initial.targeted);
  const [holdout, setHoldout] = useState(choices.initial.holdout);
  // The validation RPC requires a regression suite as targeted and a holdout suite as held-out.
  const targetedSuites = choices.suites.filter(({ purpose }) => purpose === "regression");
  const holdoutSuites = choices.suites.filter(({ purpose }) => purpose === "holdout");
  const [profile, setProfile] = useState("");
  const usable = new Set(
    (choices.availability[targeted] ?? []).filter((id) =>
      (choices.availability[holdout] ?? []).includes(id),
    ),
  );
  const profiles = choices.profiles.filter(({ value }) => usable.has(value));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(
      [...new FormData(event.currentTarget)].map(([key, value]) => [key, String(value)]),
    );
    const built = qualificationCommand(choices, fields, requestId);
    if ("error" in built) {
      setError(built.error ?? null);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const response = await postImprovementCommand(endpoint, {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(built.command),
      });
      if (!response.ok) {
        throw new Error(routeError(response.body) ?? "Could not start qualification. Try again.");
      }
      setStarted(true);
      setOpen(false);
      router.refresh();
    } catch (failure) {
      // The form keeps its values and request ID, so a retry replays the same command.
      setError(
        failure instanceof ImprovementRequestStalled
          ? "No response yet. Qualification may already have started. Start again to resend the same request, or reload to check."
          : failure instanceof Error
            ? failure.message
            : "Could not start qualification. Try again.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (pending) return;
        setError(null);
        if (value) setRequestId(crypto.randomUUID());
        setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button className="ui-button ui-button-primary" disabled={started} type="button">
          {started ? "Qualification started" : "Run qualification"}
        </Button>
      </DialogTrigger>
      <DialogContent
        bodyClassName="max-h-[70vh] overflow-y-auto pr-1"
        className="sm:max-w-2xl"
        description="Runs this candidate and the active release side by side on a targeted and a held-out benchmark suite. Trials spend real inference and sandbox budget within the limits you set."
        dismissible={!pending}
        title="Run qualification"
      >
        <form className="space-y-5" onSubmit={(event) => void submit(event)}>
          <fieldset className="grid gap-3 sm:grid-cols-2" disabled={pending}>
            <legend className="type-label mb-2">What to compare on</legend>
            <SelectField
              label="Targeted suite"
              name="targetedSuite"
              onValueChange={setTargeted}
              options={targetedSuites}
              required
              value={targeted}
              wrap
            />
            <SelectField
              label="Held-out suite"
              name="holdoutSuite"
              onValueChange={setHoldout}
              options={holdoutSuites}
              required
              value={holdout}
              wrap
            />
            <SelectField
              defaultValue={choices.policies[0]?.value}
              label="Replay policy"
              name="policy"
              options={choices.policies}
              required
              wrap
            />
            <SelectField
              defaultValue={choices.scorers[0]?.value}
              label="Scorer"
              name="scorer"
              options={choices.scorers}
              required
              wrap
            />
            <div className="sm:col-span-2">
              <SelectField
                fallbackLabel={
                  profiles.length ? "Choose a runtime" : "No runtime covers both suites"
                }
                label="Workerd runtime"
                name="profile"
                onValueChange={setProfile}
                options={profiles}
                required
                value={usable.has(profile) ? profile : ""}
                wrap
              />
            </div>
          </fieldset>
          <fieldset className="grid gap-3 sm:grid-cols-3" disabled={pending}>
            <legend className="type-label mb-2">Execution and budget</legend>
            <NumberField
              defaultValue={3}
              label="Repetitions"
              max={100}
              min={1}
              name="repetitions"
            />
            <NumberField defaultValue={0} label="Seed" max={2147483647} min={0} name="seed" />
            <NumberField
              defaultValue={120}
              label="Timeout (seconds)"
              max={1800}
              min={1}
              name="timeoutSeconds"
            />
            <NumberField label="Trial limit" max={10000} min={1} name="maxAdmittedTrials" />
            <NumberField
              defaultValue={1}
              label="Concurrent trials"
              max={100}
              min={1}
              name="concurrency"
            />
            <span aria-hidden="true" className="hidden sm:block" />
            <NumberField label="Targeted budget (USD)" min={0} name="targetedBudget" step="any" />
            <NumberField label="Held-out budget (USD)" min={0} name="holdoutBudget" step="any" />
            <NumberField label="Scoring budget (USD)" min={0} name="evaluationBudget" step="any" />
            <NumberField
              hint="Reserved per trial before it runs"
              label="Trial reserve (USD)"
              min={0}
              name="executionReserve"
              step="any"
            />
            <NumberField
              hint="Reserved per scored trial"
              label="Scoring reserve (USD)"
              min={0}
              name="evaluationReserve"
              step="any"
            />
          </fieldset>
          <fieldset className="grid gap-3 sm:grid-cols-3" disabled={pending}>
            <legend className="type-label mb-2">What counts as qualified</legend>
            <NumberField
              label="Independent tasks, at least"
              max={500}
              min={2}
              name="minimumTasks"
            />
            <NumberField
              label="Coverage, at least (%)"
              max={100}
              min={0.01}
              name="minimumCoverage"
              step="any"
            />
            <NumberField
              label="Candidate pass rate, at least (%)"
              max={100}
              min={0}
              name="minimumPassRate"
              step="any"
            />
            <NumberField
              label="Pass rate drop, at most (pts)"
              max={100}
              min={0}
              name="maxPassRateDrop"
              step="any"
            />
            <NumberField
              label="Mean cost increase, at most (%)"
              max={1000}
              min={0}
              name="maxCostIncrease"
              step="any"
            />
            <NumberField
              label="p95 latency increase, at most (%)"
              max={1000}
              min={0}
              name="maxLatencyIncrease"
              step="any"
            />
          </fieldset>
          <p className="type-secondary text-muted">
            The budget limits admission using reserves and known costs; it is not a hard cap on
            provider charges.
          </p>
          {error ? (
            <p
              className="rounded-content border border-danger/20 bg-danger-soft px-3 py-2 text-[13px] text-danger"
              role="alert"
            >
              {error}
            </p>
          ) : null}
          <DialogFooter className="mt-0">
            <Button
              className="ui-button ui-button-primary"
              disabled={pending || !profiles.length}
              type="submit"
            >
              <ActionButtonLabel
                idle="Start qualification"
                pending={pending}
                pendingLabel="Starting qualification…"
              />
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

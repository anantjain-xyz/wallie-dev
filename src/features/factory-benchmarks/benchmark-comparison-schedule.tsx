import type { BenchmarkComparison } from "@/lib/factory-benchmarks/comparison-contracts";
import { benchmarkInferenceRunnerForModelKey } from "@/lib/factory-benchmarks/inference-providers";

export type BenchmarkScheduleHandoff =
  | { kind: "resume" | "fixture"; endpoint: string }
  | { kind: "live"; endpoint: string; connectionRevision: string; runnerRevision: string }
  | { kind: "blocked"; reason: string };

export function comparisonScheduleHandoff({
  canConfigure,
  comparison,
  endpoint,
  policyProfile,
  pins,
}: {
  canConfigure: boolean;
  comparison: Pick<BenchmarkComparison, "scheduleState" | "candidateCount"> & {
    counts: Pick<BenchmarkComparison["counts"], "eligible">;
  };
  endpoint: string;
  policyProfile?: string;
  pins?: readonly {
    qualification_id: string | null;
    canonical_model_key: string | null;
    live_inference_connection_revision: string | null;
    sandbox_connection_revision: string | null;
    worker_runtime: string;
  }[];
}): BenchmarkScheduleHandoff | undefined {
  if (comparison.scheduleState !== "unconfigured" && comparison.scheduleState !== "paused") return;
  if (!canConfigure) return { kind: "blocked", reason: "This comparison is read-only." };
  if (comparison.scheduleState === "paused") return { kind: "resume", endpoint };
  if (!comparison.counts.eligible) {
    return {
      kind: "blocked",
      reason:
        "No trials in this revision are eligible to schedule. Review the excluded trials and prepare a new suite revision.",
    };
  }
  if (!pins?.length || pins.length !== comparison.candidateCount || !policyProfile) {
    return {
      kind: "blocked",
      reason:
        "The frozen scheduling inputs are unavailable. Ask a factory manager to verify the historical pins.",
    };
  }
  if (
    (policyProfile === "recorded_fixtures" || policyProfile === "isolated_test") &&
    pins.every((pin) => !pin.qualification_id)
  )
    return { kind: "fixture", endpoint };
  const connectionRevision = pins[0].live_inference_connection_revision;
  const sandboxRevision = pins[0].sandbox_connection_revision;
  // Each candidate runs on the runner of its own model's provider. One
  // schedule pins one connection, so its candidates must share a provider.
  const runnerRevision = benchmarkInferenceRunnerForModelKey(pins[0].canonical_model_key ?? "");
  if (
    policyProfile === "blocked" &&
    connectionRevision &&
    sandboxRevision &&
    runnerRevision &&
    pins.every(
      (pin) =>
        pin.qualification_id &&
        pin.worker_runtime === "workerd" &&
        pin.live_inference_connection_revision === connectionRevision &&
        pin.sandbox_connection_revision === sandboxRevision &&
        benchmarkInferenceRunnerForModelKey(pin.canonical_model_key ?? "") === runnerRevision,
    )
  ) {
    return { kind: "live", endpoint, connectionRevision, runnerRevision };
  }
  return {
    kind: "blocked",
    reason:
      "No existing runner can use this combination of frozen qualifications, runtime, connection and replay policy. To run trials, prepare a new comparison with supported exact pins.",
  };
}

const scheduleDocs =
  "https://github.com/anantjain-xyz/wallie-dev/blob/main/docs/architecture/benchmark-suites.md#schedule-a-frozen-experiment";

type ScheduleCounts = Pick<BenchmarkComparison["counts"], "eligible" | "pending" | "running">;

/** One line for the run details: "Active · 20 trials to run". */
export function scheduleSummary(
  state: BenchmarkComparison["scheduleState"],
  counts: ScheduleCounts,
  awaitingScores = false,
) {
  const left = counts.pending + counts.running;
  const trials = `${left} ${left === 1 ? "trial" : "trials"}`;
  switch (state) {
    case "unconfigured":
      return "Not started";
    case "paused":
      if (awaitingScores && !left) return "Paused · waiting for scores";
      return `Paused · ${trials} left`;
    case "canceled":
      return left ? `Canceled · ${trials} not run` : "Canceled";
    default:
      if (left) return `Active · ${trials} to run`;
      return awaitingScores ? "Active · waiting for scores" : "Active · nothing left to run";
  }
}

/** What the schedule means for the trials still to run, as one sentence. */
export function scheduleSentence(state: BenchmarkComparison["scheduleState"]) {
  return {
    unconfigured: "Not started. Planned trials don’t start on their own.",
    paused: "Schedule paused. No new trials start while paused; trials already claimed can finish.",
    active:
      "Schedule active. The worker starts waiting trials as capacity and budget allow; this page does not refresh on its own.",
    canceled: "Schedule canceled. Trials that did not run won’t start, and it can’t be resumed.",
  }[state];
}

/**
 * Why there is no start button, for the handoffs the page can't act on: a
 * read-only member, a comparison no runner can execute, or one that replays
 * recorded fixtures (which needs a fixture key per task, set through the API).
 */
export function BenchmarkScheduleHandoffNote({ handoff }: { handoff?: BenchmarkScheduleHandoff }) {
  if (handoff?.kind === "blocked") return <>{handoff.reason}</>;
  if (handoff?.kind !== "fixture") return null;
  return (
    <>
      This comparison replays recorded fixtures. Starting it needs one approved fixture key per
      task, which a factory manager sets through the{" "}
      <a className="underline underline-offset-4 hover:text-accent" href={scheduleDocs}>
        Scheduling instructions (API)
      </a>
      . The budget limits admission based on reserves and known costs; it is not a hard cap on
      provider charges.
    </>
  );
}

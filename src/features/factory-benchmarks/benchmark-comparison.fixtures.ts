import {
  benchmarkComparisonSchema,
  type BenchmarkComparison,
} from "@/lib/factory-benchmarks/comparison-contracts";
import {
  benchmarkFrontierSchema,
  type BenchmarkFrontier,
} from "@/lib/factory-benchmarks/frontier-contracts";

/*
 * Small, schema-checked comparison and frontier payloads for view tests. The
 * numbers are arbitrary; they only need to satisfy the contracts' invariants.
 */

export const fixtureId = (n: number) => `7c000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const fixtureKey = (n: number) => String(n).repeat(64).slice(0, 64);

type Spec = {
  position: number;
  model: string;
  harness?: string;
  pass: number;
  resolved?: number;
  terminal?: number;
  cost: string | null;
  range: [number, number] | null;
  costRange?: [string, string] | null;
  status: "excluded" | "dominated" | "frontier";
  recommended?: boolean;
  exclusions?: BenchmarkFrontier["items"][number]["exclusions"];
  /** Only for a provider-unpinned model. */
  modelIdentity?: BenchmarkFrontier["items"][number]["modelIdentity"];
  dominatedBy?: number;
  medianMs?: number | null;
  p95Ms?: number | null;
  running?: number;
  pending?: number;
  unavailableCost?: number;
  /** Trials whose execution dollars are priced from a pinned workspace price. */
  pricedTrials?: number;
  pricedUsd?: string;
  canonicalModelKey?: string | null;
  priceRevision?: BenchmarkFrontier["items"][number]["priceRevision"];
};

const slots = 12;

function identity(spec: Pick<Spec, "position" | "model" | "harness">) {
  return {
    candidateKey: fixtureKey(spec.position),
    position: spec.position,
    plannedHarness: spec.harness ?? "codex",
    plannedModel: spec.model,
  };
}

export const finishedSpecs: Spec[] = [
  {
    position: 1,
    model: "model-large",
    pass: 11,
    cost: "0.9",
    range: [8_333, 10_000],
    costRange: ["0.85", "0.95"],
    status: "frontier",
    medianMs: 280_000,
    p95Ms: 550_000,
  },
  {
    position: 2,
    model: "model-small",
    pass: 10,
    cost: "0.3",
    range: [7_500, 9_167],
    costRange: ["0.28", "0.32"],
    status: "frontier",
    recommended: true,
    medianMs: 190_000,
    p95Ms: 400_000,
  },
  {
    position: 3,
    model: "model-mid",
    pass: 9,
    cost: "0.5",
    range: [7_500, 7_500],
    status: "dominated",
    dominatedBy: 2,
    medianMs: 350_000,
    p95Ms: 680_000,
  },
  {
    position: 4,
    model: "model-tiny",
    pass: 6,
    cost: "0.1",
    range: [4_167, 5_833],
    status: "excluded",
    exclusions: ["below_quality_floor"],
    medianMs: 110_000,
    p95Ms: 245_000,
  },
];

export function buildFrontier(
  specs: Spec[] = finishedSpecs,
  recommendation?: Partial<BenchmarkFrontier["recommendation"]>,
): BenchmarkFrontier {
  const recommended = specs.filter((spec) => spec.recommended);
  const byPosition = new Map(specs.map((spec) => [spec.position, spec]));
  return benchmarkFrontierSchema.parse({
    experimentId: fixtureId(1),
    snapshotAt: "2026-11-30T10:00:00Z",
    suite: { id: fixtureId(2), revisionId: fixtureId(3), revisionNumber: 3, name: "Holdout suite" },
    policy: {
      revision: "measured-or-priced-usd-v2",
      qualityFloorBps: 8_000,
      minimumResolved: 2,
      costBasis: "execution_plus_selected_judge",
    },
    scorer: { id: fixtureId(4), scorerId: fixtureId(5), name: "Acceptance", revisionNumber: 2 },
    scorers: [{ id: fixtureId(4), scorerId: fixtureId(5), name: "Acceptance", revisionNumber: 2 }],
    cohort: {
      plannedTrialCount: specs.length * slots + 4,
      eligibleTrialCount: specs.length * slots,
      excludedTrialCount: 4,
      eligibleSlotCount: slots,
      taskRevisionCount: 4,
      repetitions: 3,
    },
    candidateCount: specs.length,
    frontierCount: specs.filter(({ status }) => status === "frontier").length,
    recommendation: recommended.length
      ? {
          status: recommended.length > 1 ? "tied" : "recommended",
          reason: recommended.length > 1 ? "equal_measured_cost_quality" : "lowest_measured_cost",
          candidates: recommended.map(identity),
          candidateCount: recommended.length,
          meanCostUsd: recommended[0].cost,
          passRateBps: Math.floor((recommended[0].pass / slots) * 10_000),
          costProvenance: recommended.some(({ pricedTrials }) => pricedTrials)
            ? "priced"
            : "measured",
          ...recommendation,
        }
      : {
          status: "unavailable",
          reason: "comparison_in_progress",
          candidates: [],
          candidateCount: 0,
          meanCostUsd: null,
          passRateBps: null,
          costProvenance: null,
          ...recommendation,
        },
    items: specs.map((spec) => {
      const resolved = spec.resolved ?? slots;
      const terminal = spec.terminal ?? resolved;
      const scored = Math.max(spec.pass, resolved - 1);
      return {
        ...identity(spec),
        plannedRuntime: "workerd",
        canonicalModelKey:
          spec.canonicalModelKey === undefined ? `openai/${spec.model}` : spec.canonicalModelKey,
        priceRevision: spec.priceRevision ?? null,
        counts: {
          planned: slots,
          eligible: slots,
          excluded: 0,
          started: terminal + (spec.running ?? 0),
          terminal,
          comparable: resolved,
          resolved,
          scored,
          pass: spec.pass,
          fail: scored - spec.pass,
          nonPassFailure: resolved - scored,
          unresolved: slots - resolved,
        },
        quality: {
          passRateBps: resolved ? Math.floor((spec.pass / slots) * 10_000) : null,
          scoredPassRateBps: scored ? Math.floor((spec.pass / scored) * 10_000) : null,
        },
        cost: {
          measuredUsd: spec.cost,
          estimatedUsd: null,
          pricedUsd: spec.pricedTrials ? (spec.pricedUsd ?? "0") : null,
          meanCostUsd: spec.cost,
          measuredTrials:
            spec.cost === null ? 0 : slots - (spec.unavailableCost ?? 0) - (spec.pricedTrials ?? 0),
          estimatedTrials: 0,
          pricedTrials: spec.pricedTrials ?? 0,
          unavailableTrials: spec.unavailableCost ?? 0,
          pendingTrials: 0,
          neverStartedTrials: 0,
          provenance: spec.cost === null ? null : spec.pricedTrials ? "priced" : "measured",
        },
        spread: {
          qualityRepetitions: spec.range ? 3 : 0,
          costRepetitions: spec.costRange ? 3 : 0,
          minPassRateBps: spec.range?.[0] ?? null,
          maxPassRateBps: spec.range?.[1] ?? null,
          minMeanCostUsd: spec.costRange?.[0] ?? null,
          maxMeanCostUsd: spec.costRange?.[1] ?? null,
        },
        status: spec.status,
        isRecommended: spec.recommended ?? false,
        exclusions: spec.exclusions ?? [],
        dominatedBy: spec.dominatedBy ? identity(byPosition.get(spec.dominatedBy)!) : null,
        ...(spec.modelIdentity ? { modelIdentity: spec.modelIdentity } : {}),
      };
    }),
    nextCursor: null,
  });
}

const zeroAxis = {
  measuredUsd: "0",
  estimatedUsd: "0",
  knownUsd: "0",
  reservedUsd: "0",
  unavailableHoldUsd: "0",
  measuredAttemptCount: 0,
  estimatedAttemptCount: 0,
  unavailableAttemptCount: 0,
  pendingAttemptCount: 0,
  neverStartedAttemptCount: 0,
};

function spend(run: string, scoring: string, attempts: number, unavailable = 0) {
  const axis = (usd: string) => ({
    ...zeroAxis,
    measuredUsd: usd,
    knownUsd: usd,
    measuredAttemptCount: attempts,
  });
  const total = (Number(run) + Number(scoring)).toFixed(2);
  return {
    execution: axis(run),
    evaluation: axis(scoring),
    combined: {
      ...zeroAxis,
      measuredUsd: total,
      knownUsd: total,
      measuredAttemptCount: attempts * 2,
    },
    costUnavailableTrialCount: unavailable,
  };
}

export function buildComparison(
  specs: Spec[] = finishedSpecs,
  scheduleState: BenchmarkComparison["scheduleState"] = "active",
): BenchmarkComparison {
  const candidateCounts = specs.map((spec) => {
    const running = spec.running ?? 0;
    const pending = spec.pending ?? 0;
    const terminal = slots - running - pending;
    return {
      planned: slots,
      eligible: slots,
      excluded: 0,
      admitted: slots - (scheduleState === "unconfigured" ? slots : pending),
      started: terminal + running,
      pending,
      running,
      succeeded: terminal,
      failed: 0,
      timedOut: 0,
      canceled: 0,
      unavailable: 0,
      terminal,
    };
  });
  const sum = (key: keyof (typeof candidateCounts)[number]) =>
    candidateCounts.reduce((total, counts) => total + counts[key], 0);
  const counts = {
    planned: sum("planned") + 4,
    eligible: sum("eligible"),
    excluded: 4,
    admitted: sum("admitted"),
    started: sum("started"),
    pending: sum("pending"),
    running: sum("running"),
    succeeded: sum("succeeded"),
    failed: 0,
    timedOut: 0,
    canceled: 0,
    unavailable: 0,
    terminal: sum("terminal"),
  };
  return benchmarkComparisonSchema.parse({
    experimentId: fixtureId(1),
    createdAt: "2026-11-28T09:12:00Z",
    suite: { id: fixtureId(2), revisionId: fixtureId(3), revisionNumber: 3, name: "Holdout suite" },
    repetitions: 3,
    counts,
    scheduleState,
    policyRevisionId: fixtureId(6),
    policyDigest: "d".repeat(64),
    seed: 20_261_128,
    timeoutMs: 900_000,
    spend: spend("40.5", "6.25", 40),
    scorers: [
      {
        id: fixtureId(4),
        scorerId: fixtureId(5),
        revisionNumber: 2,
        name: "Acceptance",
        definitionDigest: "e".repeat(64),
      },
    ],
    candidateCount: specs.length,
    candidates: specs.map((spec, index) => ({
      ...identity(spec),
      definitionRevisionId: fixtureId(20 + spec.position),
      definitionDigest: "f".repeat(64),
      qualificationId: null,
      plannedRuntime: "workerd",
      sandboxProvider: "cloudflare",
      sandboxConnectionRevision: null,
      canonicalModelKey: null,
      toolchain: null,
      toolchainDigest: null,
      counts: candidateCounts[index],
      spend: spend("8", "1.5", 10, spec.unavailableCost ?? 0),
      latency: {
        sampleCount: spec.medianMs ? 10 : 0,
        medianMs: spec.medianMs ?? null,
        p95Ms: spec.p95Ms ?? null,
      },
      quality: [],
    })),
    nextCandidateCursor: null,
    trialRows: specs.slice(0, 2).flatMap((spec, index) => [
      {
        trialId: fixtureId(100 + index * 2),
        task: {
          id: fixtureId(40),
          revisionId: fixtureId(41),
          revisionNumber: 2,
          name: "Retry a timed-out sandbox",
        },
        candidateKey: fixtureKey(spec.position),
        candidatePosition: spec.position,
        plannedHarness: "codex",
        plannedModel: spec.model,
        repetition: 1,
        seed: 1,
        timeoutMs: 900_000,
        eligibility: "eligible",
        eligibilityReason: null,
        status: "succeeded",
        reason: null,
        admitted: true,
        started: true,
        runId: fixtureId(200 + index),
        startedAt: "2026-11-28T10:00:00Z",
        finishedAt: "2026-11-28T10:03:02Z",
        deadlineAt: null,
        wallRuntimeMs: 182_000,
        deadlineElapsed: false,
        resultDigest: "a".repeat(64),
        actualRunner: null,
        spend: spend("0.25", "0.05", 1),
        scores: [
          {
            scorerRevisionId: fixtureId(4),
            status: index ? "pass" : "fail",
            reason: null,
            attemptId: null,
            score: null,
          },
        ],
      },
      {
        trialId: fixtureId(101 + index * 2),
        task: {
          id: fixtureId(40),
          revisionId: fixtureId(41),
          revisionNumber: 2,
          name: "Retry a timed-out sandbox",
        },
        candidateKey: fixtureKey(spec.position),
        candidatePosition: spec.position,
        plannedHarness: "codex",
        plannedModel: spec.model,
        repetition: 2,
        seed: 2,
        timeoutMs: 900_000,
        eligibility: "eligible",
        eligibilityReason: null,
        status: "timed_out",
        reason: "deadline_elapsed",
        admitted: true,
        started: true,
        runId: fixtureId(210 + index),
        startedAt: "2026-11-28T10:00:00Z",
        finishedAt: "2026-11-28T10:15:00Z",
        deadlineAt: null,
        wallRuntimeMs: 900_000,
        deadlineElapsed: true,
        resultDigest: null,
        actualRunner: null,
        spend: spend("0.14", "0", 1),
        scores: [],
      },
    ]),
    nextCursor: null,
  });
}

export const runningSpecs: Spec[] = [
  { ...finishedSpecs[0], recommended: false },
  {
    ...finishedSpecs[1],
    recommended: false,
    pass: 8,
    resolved: 9,
    terminal: 9,
    range: null,
    costRange: null,
    cost: null,
    status: "excluded",
    exclusions: ["incomplete_execution"],
    running: 1,
    pending: 2,
  },
  {
    ...finishedSpecs[2],
    pass: 5,
    resolved: 6,
    terminal: 6,
    range: null,
    costRange: null,
    cost: null,
    status: "excluded",
    exclusions: ["incomplete_execution"],
    dominatedBy: undefined,
    running: 2,
    pending: 4,
  },
  {
    ...finishedSpecs[3],
    unavailableCost: 2,
    exclusions: ["below_quality_floor", "unavailable_cost"],
  },
];

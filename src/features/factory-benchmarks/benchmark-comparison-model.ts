import { formatPercent, formatUsd, toMeasure } from "@/components/insights/format";
import type { BenchmarkComparison } from "@/lib/factory-benchmarks/comparison-contracts";
import type {
  BenchmarkFrontier,
  BenchmarkFrontierCandidate,
} from "@/lib/factory-benchmarks/frontier-contracts";

import { benchmarkCandidateRole, benchmarkHarnessNames } from "./benchmark-trial-labels";

/*
 * Pure view logic for the comparison page. Everything here is derived from the
 * frontier and comparison reads the page already loads; nothing estimates a
 * statistic those reads do not carry.
 */

type Identity = {
  candidateKey: string;
  position: number | null;
  plannedHarness: string;
  plannedModel: string;
};

export type ConfigurationName = {
  /** What differs between configurations: usually the model. */
  name: string;
  /** Role and harness: "Baseline · Codex", "Candidate 1 · Codex". */
  detail: string;
};

export function harnessName(harness: string) {
  return benchmarkHarnessNames[harness] ?? harness;
}

function roleAndHarness({ position, plannedHarness }: Identity) {
  return [benchmarkCandidateRole(position), harnessName(plannedHarness)]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Names every configuration by what an admin chooses between. Two
 * configurations can share a model and differ by harness or definition
 * revision, so the harness, then the role, is added only when the shorter
 * name would be ambiguous.
 */
export function configurationNames(identities: readonly Identity[]) {
  const byKey = new Map<string, Identity>();
  for (const identity of identities) byKey.set(identity.candidateKey, identity);
  const unique = [...byKey.values()];
  const count = (key: (identity: Identity) => string) => {
    const counts = new Map<string, number>();
    for (const identity of unique) counts.set(key(identity), (counts.get(key(identity)) ?? 0) + 1);
    return counts;
  };
  const models = count((identity) => identity.plannedModel);
  const modelHarness = count(
    (identity) => `${identity.plannedModel} · ${harnessName(identity.plannedHarness)}`,
  );
  const names = new Map<string, ConfigurationName>();
  for (const identity of unique) {
    const withHarness = `${identity.plannedModel} · ${harnessName(identity.plannedHarness)}`;
    const role = benchmarkCandidateRole(identity.position);
    const name =
      (models.get(identity.plannedModel) ?? 0) < 2
        ? identity.plannedModel
        : (modelHarness.get(withHarness) ?? 0) < 2 || !role
          ? withHarness
          : `${withHarness} · ${role}`;
    names.set(identity.candidateKey, { name, detail: roleAndHarness(identity) });
  }
  return {
    get(identity: Identity): ConfigurationName {
      return (
        names.get(identity.candidateKey) ?? {
          name: identity.plannedModel,
          detail: roleAndHarness(identity),
        }
      );
    },
  };
}

export type ConfigurationNamer = ReturnType<typeof configurationNames>;

export function comparisonIdentities(
  frontier: BenchmarkFrontier,
  comparison: Pick<BenchmarkComparison, "candidates" | "trialRows">,
): Identity[] {
  return [
    ...frontier.items,
    ...frontier.recommendation.candidates,
    ...frontier.items.flatMap(({ dominatedBy }) => (dominatedBy ? [dominatedBy] : [])),
    ...comparison.candidates,
    ...comparison.trialRows.map((trial) => ({
      candidateKey: trial.candidateKey,
      position: trial.candidatePosition,
      plannedHarness: trial.plannedHarness,
      plannedModel: trial.plannedModel,
    })),
  ];
}

/** A pass rate in basis points as a percentage: 8611 → "86.1%" (digits 1). */
export function passRate(bps: number | null, digits = 1) {
  return formatPercent(bps === null ? null : bps / 10_000, { digits });
}

export function usd(value: string | null) {
  return formatUsd(value);
}

export function qualityRange(candidate: BenchmarkFrontierCandidate) {
  const { minPassRateBps, maxPassRateBps, qualityRepetitions } = candidate.spread;
  if (minPassRateBps === null || maxPassRateBps === null || qualityRepetitions < 2) return null;
  return { low: minPassRateBps, high: maxPassRateBps, repeats: qualityRepetitions };
}

/** "83%–92% across 3 repeats", "83% in all 3 repeats", or why there is no range. */
export function qualityRangeText(candidate: BenchmarkFrontierCandidate) {
  const range = qualityRange(candidate);
  if (!range) {
    return candidate.spread.qualityRepetitions === 1
      ? "One complete repeat, no range"
      : "No complete repeat yet";
  }
  return range.low === range.high
    ? `${passRate(range.low, 0)} in all ${range.repeats} repeats`
    : `${passRate(range.low, 0)}–${passRate(range.high, 0)} across ${range.repeats} repeats`;
}

export function costRangeText({ spread }: BenchmarkFrontierCandidate) {
  if (
    spread.minMeanCostUsd === null ||
    spread.maxMeanCostUsd === null ||
    spread.costRepetitions < 2
  )
    return null;
  return `${usd(spread.minMeanCostUsd)}–${usd(spread.maxMeanCostUsd)} across ${spread.costRepetitions} repeats`;
}

export function exclusionLabel(
  reason: BenchmarkFrontierCandidate["exclusions"][number],
  qualityFloorBps: number,
) {
  return {
    no_scorer: "No scorer selected",
    no_eligible_trials: "No trials shared by every configuration",
    incomplete_execution: "Some trials have not finished",
    incomplete_quality: "Some trials are not scored yet",
    unverified_judge_profile: "Judge profile could not be verified",
    mixed_judge_profile: "Judge profiles differ across scored trials",
    insufficient_samples: "Fewer resolved trials than required",
    unavailable_cost: "No measured or priced cost for one or more trials",
    estimated_cost: "One or more trials have estimated cost",
    below_quality_floor: `Below the ${passRate(qualityFloorBps, 2)} floor`,
    model_identity_changed: "The provider reported a different model across trials",
  }[reason];
}

/**
 * A plain note for a model whose provider does not pin what a name serves, or
 * null for a pinned model. Results hold only while the reported model stays
 * the same.
 */
export function modelIdentityNote({ modelIdentity }: BenchmarkFrontierCandidate) {
  if (!modelIdentity) return null;
  if (modelIdentity.constant === true)
    return "Provider-unpinned model. Every finished trial reported the same model.";
  if (modelIdentity.constant === false)
    return "Provider-unpinned model. The reported model changed, so these trials can’t be compared.";
  return "Provider-unpinned model. The provider can change what this name runs.";
}

/** Reasons that clear once the remaining trials finish and are scored. */
const transientExclusions = new Set<BenchmarkFrontierCandidate["exclusions"][number]>([
  "incomplete_execution",
  "incomplete_quality",
]);

export function lastingExclusions(candidate: BenchmarkFrontierCandidate) {
  return candidate.exclusions.filter((reason) => !transientExclusions.has(reason));
}

export type Standing = {
  kind: "alternative" | "not-ranked" | "outperformed" | "recommended";
  label: string;
  detail: string;
};

export function standing(
  candidate: BenchmarkFrontierCandidate,
  frontier: BenchmarkFrontier,
  names: ConfigurationNamer,
): Standing {
  if (candidate.status === "excluded") {
    return {
      kind: "not-ranked",
      label: "Not ranked",
      detail:
        candidate.exclusions
          .map((reason) => exclusionLabel(reason, frontier.policy.qualityFloorBps))
          .join(". ") || "Not comparable on this basis",
    };
  }
  if (candidate.isRecommended) {
    return {
      kind: "recommended",
      label: "Recommended",
      detail:
        frontier.recommendation.status === "tied"
          ? "Tied for cheapest above the floor"
          : "Cheapest above the floor",
    };
  }
  if (candidate.status === "dominated") {
    return {
      kind: "outperformed",
      label: "Outperformed",
      detail: candidate.dominatedBy
        ? `Beaten by ${names.get(candidate.dominatedBy).name}`
        : "Another configuration passes as often for less",
    };
  }
  const recommended = frontier.items.find(({ isRecommended }) => isRecommended);
  const cost = toMeasure(candidate.cost.meanCostUsd);
  const recommendedCost = toMeasure(recommended?.cost.meanCostUsd);
  const passes =
    recommended &&
    candidate.quality.passRateBps !== null &&
    recommended.quality.passRateBps !== null
      ? candidate.quality.passRateBps - recommended.quality.passRateBps
      : null;
  const ratio =
    cost !== null && recommendedCost !== null && recommendedCost > 0
      ? cost / recommendedCost
      : null;
  return {
    kind: "alternative",
    label: "Alternative",
    detail:
      passes !== null && passes > 0 && ratio !== null && ratio > 1
        ? `Passes more, costs ${ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10}×`
        : "Nothing beats it on both",
  };
}

export function baselineOf(frontier: BenchmarkFrontier) {
  return frontier.items.find(({ position }) => position === 1) ?? null;
}

export function recommendedOf(frontier: BenchmarkFrontier) {
  return frontier.items.find(({ isRecommended }) => isRecommended) ?? null;
}

/**
 * The rule-based answer to "is the quality gap real?". There is no confidence
 * statistic in the data, so this compares the lowest and highest repeat of two
 * configurations and says only what that supports.
 */
export function qualityDifference(
  recommended: BenchmarkFrontierCandidate,
  baseline: BenchmarkFrontierCandidate,
  names: ConfigurationNamer,
): { established: boolean; text: string } {
  const a = qualityRange(recommended);
  const b = qualityRange(baseline);
  const aName = names.get(recommended).name;
  const bName = names.get(baseline).name;
  if (!a || !b) {
    return {
      established: false,
      text: "At least one of them has fewer than two complete repeats, so there is no spread to judge the difference by.",
    };
  }
  const text = (range: { low: number; high: number }) =>
    range.low === range.high
      ? passRate(range.low, 0)
      : `${passRate(range.low, 0)}–${passRate(range.high, 0)}`;
  if (a.low <= b.high && b.low <= a.high) {
    return {
      established: false,
      text: `${aName} ranged ${text(a)} and ${bName} ranged ${text(b)} across repeats. The ranges overlap, so this run does not show a quality difference either way.`,
    };
  }
  const [ahead, behind, aheadRange, behindRange] =
    a.low > b.high ? [aName, bName, a, b] : [bName, aName, b, a];
  return {
    established: true,
    text: `Every repeat of ${ahead} (${text(aheadRange)}) passed more than every repeat of ${behind} (${text(behindRange)}).`,
  };
}

/** "costs 67% less" / "costs 12% more" / null when either cost is unknown. */
export function relativeCost(current: string | null, reference: string | null) {
  const a = toMeasure(current);
  const b = toMeasure(reference);
  if (a === null || b === null || b === 0) return null;
  const change = (a - b) / b;
  if (Math.round(Math.abs(change) * 100) === 0) return "costs about the same";
  return `costs ${formatPercent(Math.abs(change))} ${change < 0 ? "less" : "more"}`;
}

export function trialsToRun(counts: BenchmarkComparison["counts"]) {
  return counts.pending + counts.running;
}

/** Whether every configuration of the comparison is on this page of frontier items. */
export function frontierIsComplete(frontier: BenchmarkFrontier) {
  return frontier.items.length === frontier.candidateCount;
}

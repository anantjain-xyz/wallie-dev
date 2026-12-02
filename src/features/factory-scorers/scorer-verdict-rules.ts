import type {
  FactoryScorerDefinition,
  FactoryScorerEvidenceKind,
} from "@/lib/factory-scorers/contracts";

import { scorerEvidenceLabels } from "./scorer-evidence-labels";

/**
 * What a scorer's fields resolve to, in words. Works on a saved definition and
 * on a draft whose numbers may still be missing.
 */
export type VerdictRuleInput = {
  requiredEvidence: readonly FactoryScorerEvidenceKind[];
  scoring:
    | { kind: "boolean"; passValue: boolean }
    | {
        kind: "numeric";
        direction: "higher_is_better" | "lower_is_better";
        /** The score range; when given, thresholds are checked against it as the save does. */
        min?: number | null;
        max?: number | null;
        passThreshold: number | null;
        failThreshold: number | null;
      };
};

export type VerdictRule = { term: "Pass" | "Fail" | "Inconclusive" | "Skipped"; value: string };

/** `Validation report, code diff` → `validation report, code diff`, as a run of words. */
export function evidencePhrase(
  evidence: readonly FactoryScorerEvidenceKind[],
  conjunction: "and" | "or" | "," = ",",
) {
  const words = evidence.map((kind) => scorerEvidenceLabels[kind].toLowerCase());
  if (conjunction === "," || words.length < 2) return words.join(", ");
  return `${words.slice(0, -1).join(", ")} ${conjunction} ${words.at(-1)}`;
}

function sentence(text: string) {
  return text ? `${text[0]?.toUpperCase()}${text.slice(1)}` : text;
}

function score(value: number | null) {
  return value === null || !Number.isFinite(value) ? null : String(value);
}

/** Every number of a numeric scale is within ± this, as `factoryScorerNumericValueSchema` requires. */
const NUMERIC_LIMIT = 1_000_000_000;
const [lowest, highest] = [-NUMERIC_LIMIT, NUMERIC_LIMIT].map((limit) =>
  limit.toLocaleString("en-US"),
);

export function scorerVerdictRules({ requiredEvidence, scoring }: VerdictRuleInput): VerdictRule[] {
  const skipped = requiredEvidence.length
    ? `${sentence(evidencePhrase(requiredEvidence, "or"))} missing or withheld`
    : "Choose the evidence the judge reads";
  if (scoring.kind === "boolean") {
    return [
      { term: "Pass", value: `The judge returns ${scoring.passValue}` },
      { term: "Fail", value: `The judge returns ${!scoring.passValue}` },
      { term: "Inconclusive", value: "The judge cannot decide" },
      { term: "Skipped", value: skipped },
    ];
  }
  const pass = score(scoring.passThreshold);
  const fail = score(scoring.failThreshold);
  const min = score(scoring.min ?? null);
  const max = score(scoring.max ?? null);
  const higher = scoring.direction === "higher_is_better";
  const [passSide, failSide] = higher ? ["above", "below"] : ["below", "above"];
  const numericRules = (passRule: string, failRule: string, between: string): VerdictRule[] => [
    { term: "Pass", value: passRule },
    { term: "Fail", value: failRule },
    { term: "Inconclusive", value: between },
    { term: "Skipped", value: skipped },
  ];
  // The same checks as the save, in its order, so the preview never states rules it would reject.
  const allowed = (value: string | null) =>
    value === null || Math.abs(Number(value)) <= NUMERIC_LIMIT;
  if (!allowed(min) || !allowed(max)) {
    const fix = `Set a minimum and maximum from ${lowest} to ${highest}`;
    return numericRules(fix, fix, fix);
  }
  const ranged = min !== null && max !== null;
  if (ranged && Number(min) >= Number(max)) {
    const fix = "Set a maximum above the minimum";
    return numericRules(fix, fix, fix);
  }
  // A threshold that is still empty is asked for, whatever else needs fixing.
  const passRule = pass !== null ? `Score of ${pass} or ${passSide}` : "Set the pass threshold";
  const failRule = fail !== null ? `Score of ${fail} or ${failSide}` : "Set the fail threshold";
  const outside = (value: string | null) =>
    !allowed(value) ||
    (ranged && value !== null && (Number(value) < Number(min) || Number(value) > Number(max)));
  const passOutside = outside(pass);
  const failOutside = outside(fail);
  if (passOutside || failOutside) {
    // Without a range yet, a threshold can only be beyond what any range may hold.
    const [from, to] = ranged ? [min, max] : [lowest, highest];
    const inRange = (label: string) => `Set a ${label} threshold from ${from} to ${to}`;
    return numericRules(
      passOutside ? inRange("pass") : passRule,
      failOutside ? inRange("fail") : failRule,
      ranged
        ? "Set both thresholds within the score range"
        : `Set both thresholds from ${from} to ${to}`,
    );
  }
  if (
    pass !== null &&
    fail !== null &&
    (higher ? Number(fail) >= Number(pass) : Number(fail) <= Number(pass))
  ) {
    const fix = `Set a fail threshold ${failSide} ${pass}`;
    return numericRules(passRule, fix, fix);
  }
  const [low, high] = higher ? [fail, pass] : [pass, fail];
  return numericRules(
    passRule,
    failRule,
    low !== null && high !== null ? `Score between ${low} and ${high}` : "Set both thresholds",
  );
}

export function verdictRuleInput(definition: FactoryScorerDefinition): VerdictRuleInput {
  return { requiredEvidence: definition.requiredEvidence, scoring: definition.scoring };
}

/**
 * What a revision measures, in two sentences:
 * `Passes at 80 or above, fails at 60 or below. Reads validation report, code diff.`
 */
export function scorerMeasureSentences(definition: FactoryScorerDefinition) {
  const { scoring } = definition;
  const verdict =
    scoring.kind === "boolean"
      ? `Passes when the judge returns ${scoring.passValue}`
      : scoring.direction === "higher_is_better"
        ? `Passes at ${scoring.passThreshold} or above, fails at ${scoring.failThreshold} or below`
        : `Passes at ${scoring.passThreshold} or below, fails at ${scoring.failThreshold} or above`;
  return `${verdict}. Reads ${evidencePhrase(definition.requiredEvidence)}.`;
}

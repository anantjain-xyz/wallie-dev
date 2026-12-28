import type { AnalyticsQuery } from "./analytics-query";
import type { ScorerTrendQuery } from "@/lib/factory-evaluations/score-trend-query";

type Fields = Record<string, string | undefined>;

export function analyticsCoreFields(factoryId: string, query: AnalyticsQuery): Fields {
  return {
    factory: factoryId,
    from: query.from.slice(0, 10),
    to: query.to.slice(0, 10),
    // The requested mode, not the computed window: an omitted comparison stays
    // off, and an explicit choice survives links.
    compare: query.compare,
    dimension: query.dimension,
    environment: query.environment ?? undefined,
    routingCanary: query.routingCanaryId,
    routingAlert: query.routingAlertId,
  };
}

export function analyticsEvidenceFields(evidence: AnalyticsQuery["evidence"]): Fields {
  return evidence ? { ...evidence } : {};
}

export function analyticsScorerFields(query: ScorerTrendQuery | null): Fields {
  if (!query) return {};
  return Object.fromEntries(
    Object.entries(query).filter(([key]) => key !== "from" && key !== "to"),
  );
}

export function applyAnalyticsFields(
  changes: Partial<
    Record<"from" | "to" | "compare" | "dimension" | "environment", string | undefined>
  >,
  core: Fields,
  scorer: Fields,
) {
  const next = { ...core, ...changes };
  const dateChanged = next.from !== core.from || next.to !== core.to;
  const nextScorer = { ...scorer };
  if (dateChanged) {
    delete nextScorer.scoreSnapshot;
    delete nextScorer.beforeRunFinishedAt;
    delete nextScorer.beforeScoreRun;
    delete nextScorer.evaluationDay;
  }
  return { ...next, ...nextScorer };
}

export function analyticsFieldsHref(path: string, fields: Fields) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    if (value || (value === "" && (key === "from" || key === "to"))) search.set(key, value);
  }
  return search.size ? path + "?" + search.toString() : path;
}

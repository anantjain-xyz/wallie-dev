import type {
  AnalyticsEvidenceSelection,
  AnalyticsQuery,
} from "@/features/factory-analytics/analytics-query";
import { workspaceAnalyticsPath } from "@/lib/routes";
import { analyticsCoreFields } from "./analytics-navigation";

/**
 * The breakdown attributes in menu order, for client components that can't
 * load the analytics model. Kept equal to `dimensionOptions` by a test.
 */
export const dimensionLabels = {
  model: "Model",
  harness: "Harness",
  agent: "Agent",
  person: "Person",
  definition: "Release",
  source: "Source",
} satisfies Record<AnalyticsQuery["dimension"], string>;

export const metricPanelIds = {
  flow: "work-flow",
  merge: "time-to-delivery",
  deployment: "time-to-delivery",
  "delivery-cost": "cost-per-merge",
  "operating-cost": "cost-per-merge",
  "cost-merges": "cost-per-merge",
  throughput: "throughput",
  revert: "revert-rate",
} satisfies Record<AnalyticsEvidenceSelection["metric"], string>;

type WithoutPage<Selection extends AnalyticsEvidenceSelection> =
  Selection extends AnalyticsEvidenceSelection ? Omit<Selection, "cursor" | "period"> : never;
export type EvidenceLink = WithoutPage<AnalyticsEvidenceSelection>;
export type AnalyticsHref = (
  evidence?: EvidenceLink & {
    period: AnalyticsEvidenceSelection["period"];
    cursor?: string;
  },
) => string;

export function analyticsCohortHref(
  workspaceSlug: string,
  factoryId: string,
  query: AnalyticsQuery,
  evidence?: Parameters<AnalyticsHref>[0],
  scorerFields?: Record<string, string | undefined>,
) {
  const url = workspaceAnalyticsPath(workspaceSlug, {
    ...analyticsCoreFields(factoryId, query),
    ...scorerFields,
    ...evidence,
  });
  return evidence ? `${url}#analytics-evidence` : url;
}

const timestamp = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "UTC",
});
export const numberFormat = new Intl.NumberFormat("en-US");
export const moneyFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});
const durationPart = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function timeLabel(value: string | null | undefined) {
  return value ? `${timestamp.format(new Date(value))} UTC` : "Unknown";
}

export function durationLabel(seconds: number) {
  if (seconds < 60) return `${durationPart.format(seconds)} s`;
  if (seconds < 3_600) return `${durationPart.format(seconds / 60)} min`;
  if (seconds < 86_400) return `${durationPart.format(seconds / 3_600)} h`;
  return `${durationPart.format(seconds / 86_400)} d`;
}

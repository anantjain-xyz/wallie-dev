import type { AnalyticsPeriodData } from "./analytics-data";
import type { AnalyticsWindow } from "./analytics-query";

/*
 * Period summaries for tests. Every number is arbitrary; adjust with the
 * overrides rather than relying on a particular default.
 */

type Period = AnalyticsPeriodData;
type Ready<K extends keyof Omit<Period, "window">> = Extract<
  Period[K],
  { status: "ready" }
>["data"];

export const unavailable = { status: "unavailable" } as const;

export function blankPeriod(window: AnalyticsWindow): Period {
  return {
    window,
    flow: unavailable,
    cost: unavailable,
    throughput: unavailable,
    revert: unavailable,
  };
}

const HOUR = 3_600;

export function flowSummary(
  window: AnalyticsWindow,
  overrides: Partial<Ready<"flow">> = {},
): Ready<"flow"> {
  const cell = (hours: number, segments: number, sessions = segments) => ({
    seconds: hours * HOUR,
    segments,
    sessions,
  });
  return {
    window: { ...window, deploymentEnvironment: null },
    metricRevisions: { workflow_flow: 2, request_to_merge: 1, request_to_deployment: 1 },
    coverage: {
      lifecycleFrom: "2026-01-05T08:00:00Z",
      pullRequestsFrom: "2026-01-05T08:00:00Z",
      deploymentsFrom: "2026-01-05T08:00:00Z",
      lifecycleWindowCovered: true,
      deploymentProviderCompleteness: "complete",
      openRequests: {
        queued: 2,
        active: 1,
        failed: 0,
        blocked: 3,
        review: 4,
        delivery: 1,
        unknown: 0,
      },
      unplacedSessions: 0,
    },
    freshness: {
      status: "ready",
      lastSuccessAt: "2026-12-03T10:00:00Z",
      sourceSnapshotAt: "2026-12-03T10:00:00Z",
      evaluatedAt: "2026-12-03T10:05:00Z",
    },
    flow: {
      queued: cell(11, 21),
      active: cell(61, 33),
      failed: cell(0, 0),
      blocked: cell(17, 6),
      review: cell(97, 29),
      delivery: cell(38, 19),
      unknown: cell(3, 4),
    },
    merge: {
      total: 37,
      measured: 29,
      censored: 7,
      unknown: 1,
      distribution: {
        minSeconds: 3 * HOUR,
        p50Seconds: 21 * HOUR,
        p95Seconds: 70 * HOUR,
        maxSeconds: 101 * HOUR,
      },
    },
    deployment: {
      total: 37,
      measured: 23,
      censored: 14,
      unknown: 0,
      distribution: {
        minSeconds: 5 * HOUR,
        p50Seconds: 27 * HOUR,
        p95Seconds: 83 * HOUR,
        maxSeconds: 120 * HOUR,
      },
    },
    ...overrides,
  };
}

export function throughputSummary(
  window: AnalyticsWindow,
  overrides: Partial<Ready<"throughput">> = {},
): Ready<"throughput"> {
  return {
    window,
    dimension: "model",
    observedMergeCount: 29,
    mixedMergeCount: 2,
    partialMergeCount: 0,
    bucketMembershipCount: 29,
    bucketCount: 4,
    bucketsTruncated: false,
    omittedBucketMembershipCount: 0,
    buckets: [
      { key: "model-b", label: "model-b", mergeCount: 9, runCount: 22 },
      { key: "model-a", label: "model-a", mergeCount: 16, runCount: 35 },
      { key: "mixed", label: "Mixed", mergeCount: 2, runCount: 7 },
      { key: "unknown", label: "Unknown", mergeCount: 2, runCount: 0 },
    ],
    coverage: { captureStartedAt: "2026-01-05T08:00:00Z", unresolvedMergeCount: 0, partial: false },
    evaluatedAt: "2026-12-03T10:05:00Z",
    metricKey: "canonical_merge_throughput",
    metricRevision: 1,
    ...overrides,
  };
}

function costMeasure(
  overrides: Partial<Ready<"cost">["costs"]["delivery"]> = {},
): Ready<"cost">["costs"]["delivery"] {
  return {
    metricKey: "delivery_cost",
    metricRevision: 1,
    category: "product_attempt",
    costState: "partial",
    knownCostUsd: 241.7,
    measuredAttempts: 88,
    estimatedAttempts: 6,
    unavailableAttempts: 1,
    pendingAttempts: 2,
    unresolvedAttributionAttempts: 0,
    unlinkedAttempts: 0,
    knownCostPerObservedMergeUsd: 8.33,
    ratioState: "partial",
    ...overrides,
  };
}

export function costSummary(
  window: AnalyticsWindow,
  overrides: {
    delivery?: Partial<Ready<"cost">["costs"]["delivery"]>;
    operating?: Partial<Ready<"cost">["costs"]["delivery"]>;
    summary?: Partial<Ready<"cost">>;
  } = {},
): Ready<"cost"> {
  return {
    ...window,
    workspaceId: "00000000-0000-4000-8000-000000000001",
    factoryId: "00000000-0000-4000-8000-000000000002",
    observedAt: "2026-12-03T10:05:00Z",
    mergeCohort: {
      observedMergeCount: 29,
      unresolvedMergeCount: 0,
      captureStartedAt: "2026-01-05T08:00:00Z",
      partialCoverage: false,
    },
    costs: {
      delivery: costMeasure(overrides.delivery),
      operating: costMeasure({
        metricKey: "operating_cost",
        knownCostUsd: 318.2,
        measuredAttempts: 120,
        estimatedAttempts: 9,
        unavailableAttempts: 2,
        pendingAttempts: 3,
        unlinkedAttempts: 11,
        knownCostPerObservedMergeUsd: 10.97,
        ...overrides.operating,
      }),
    },
    unavailableCostCategories: [
      { category: "evaluation", state: "unavailable", reason: "not recorded" },
    ],
    ...overrides.summary,
  };
}

export function revertSummary(
  window: AnalyticsWindow,
  overrides: Partial<Ready<"revert">> = {},
): Ready<"revert"> {
  return {
    window: { ...window, asOf: "2026-12-03T10:05:00Z", observationWindowSeconds: 30 * 86_400 },
    observedMergeCount: 29,
    coveredMatureCount: 3,
    revertedCoveredCount: 0,
    verifiedRevertedCount: 2,
    immatureCount: 24,
    partialCount: 0,
    ambiguousCount: 0,
    revertRate: null,
    coverage: {
      captureStartedAt: "2026-01-05T08:00:00Z",
      revertEvidenceStartedAt: "2026-01-05T08:00:00Z",
      unresolvedOriginalCount: 0,
      partial: false,
    },
    metricKey: "revert_rate",
    metricRevision: 1,
    ...overrides,
  };
}

/** A period where every read succeeded. */
export function readyPeriod(window: AnalyticsWindow): Period {
  return {
    window,
    flow: { status: "ready", data: flowSummary(window) },
    cost: { status: "ready", data: costSummary(window) },
    throughput: { status: "ready", data: throughputSummary(window) },
    revert: { status: "ready", data: revertSummary(window) },
  };
}

export function deploymentTracking(
  overrides: Partial<Ready<"deploymentTracking">> = {},
): Ready<"deploymentTracking"> {
  return {
    connected: true,
    coverageFrom: "2026-01-05T08:00:00Z",
    sources: [
      {
        kind: "github",
        provider: "github",
        environment: "production",
        approvedAt: "2026-01-05T08:00:00Z",
      },
    ],
    lastReceivedAt: "2026-12-03T09:00:00Z",
    deploymentsInWindow: 12,
    linkedDeploymentsInWindow: 9,
    trackedMergesInWindow: 29,
    ...overrides,
  };
}

import type { WorkspaceRunCatalogItem } from "./run-catalog";

export const NOW = "2026-11-14T21:00:00.000Z";
export const WORKSPACE_ID = "a0000000-0000-4000-8000-000000000001";

export const uuid = (prefix: string, index: number) =>
  `${prefix}0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

/** Run `index` as the workspace run catalog returns it: queued, with nothing measured yet. */
export function catalogRun(
  index: number,
  overrides: Partial<WorkspaceRunCatalogItem> = {},
): WorkspaceRunCatalogItem {
  return {
    attemptCount: 1,
    createdAt: NOW,
    factoryId: uuid("f", 1),
    failure: null,
    finishedAt: null,
    id: uuid("d", index),
    interrupted: false,
    lastActivityAt: null,
    modelName: "gpt-5.6",
    modelProvider: "codex",
    newerRunId: null,
    recovery: null,
    sessionId: uuid("b", 1),
    sessionNumber: 42,
    sessionRunHref: "/w/acme/sessions/42",
    sessionTitle: "Session",
    stageId: null,
    stageName: "Build",
    stageOrdinal: 1,
    startedAt: null,
    status: "queued",
    transcript: { captureEnded: true, captureInterrupted: false, expiredAt: null, hasEvents: true },
    usage: {
      costProvenance: "unavailable",
      finalized: false,
      inputTokens: null,
      outputTokens: null,
      tokenProvenance: "unavailable",
      totalCostUsd: null,
    },
    ...overrides,
  };
}

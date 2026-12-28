import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { listBenchmarkComparisons, listBenchmarkComparisonsAwaitingScores } = vi.hoisted(() => ({
  listBenchmarkComparisons: vi.fn(),
  listBenchmarkComparisonsAwaitingScores: vi.fn(),
}));

vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: async () => ({ user: { id: "user-1" } }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({}) }));
vi.mock("@/lib/factory-benchmarks/comparison", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/factory-benchmarks/comparison")>()),
  listBenchmarkComparisons,
  listBenchmarkComparisonsAwaitingScores,
}));

import { comparisonState } from "./benchmark-insights";
import { hasBenchmarkTasks, loadBenchmarkComparisonHistory } from "./suites-data";

const scope = {
  factory: { id: "factory-1", canManage: true },
  workspaceId: "workspace-1",
} as Parameters<typeof loadBenchmarkComparisonHistory>[0];
const item = { experimentId: "experiment-1" };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  listBenchmarkComparisons.mockReset();
  listBenchmarkComparisonsAwaitingScores.mockReset();
  vi.restoreAllMocks();
});

it("reports task presence as unknown when the task read fails", async () => {
  const result = { data: null, error: { message: "timeout" } };
  const query = {
    select: () => query,
    eq: () => query,
    limit: async () => result,
  };
  const taskScope = {
    ...scope,
    supabase: { from: () => query },
  } as unknown as Parameters<typeof hasBenchmarkTasks>[0];
  await expect(hasBenchmarkTasks(taskScope)).resolves.toBeNull();
});

it("follows the cursor and combines pages", async () => {
  const cursor = { createdAt: "2026-10-01T00:00:00Z", experimentId: "experiment-1" };
  const second = { experimentId: "experiment-2" };
  listBenchmarkComparisons
    .mockResolvedValueOnce({ items: [item], nextCursor: cursor })
    .mockResolvedValueOnce({ items: [second], nextCursor: null });
  await expect(loadBenchmarkComparisonHistory(scope, { workspaceSlug: "acme" })).resolves.toEqual({
    items: [item, second],
    complete: true,
  });
  expect(listBenchmarkComparisons).toHaveBeenCalledTimes(2);
  expect(listBenchmarkComparisons.mock.calls[1]?.[1]).toMatchObject({
    limit: 50,
    beforeCreatedAt: cursor.createdAt,
    beforeExperimentId: cursor.experimentId,
  });
});

it("stops after ten pages and marks the history incomplete", async () => {
  listBenchmarkComparisons.mockResolvedValue({
    items: [item],
    nextCursor: { createdAt: "2026-10-01T00:00:00Z", experimentId: "experiment-1" },
  });
  const history = await loadBenchmarkComparisonHistory(scope, { workspaceSlug: "acme" });
  expect(history).toMatchObject({ complete: false });
  expect(history?.items).toHaveLength(10);
  expect(listBenchmarkComparisons).toHaveBeenCalledTimes(10);
});

it("does not call a comparison finished while it waits for scores", async () => {
  const row = (experimentId: string, scheduleState: string, terminal: number) => ({
    experimentId,
    scheduleState,
    counts: { eligible: 25, terminal },
  });
  listBenchmarkComparisons.mockResolvedValue({
    items: [
      row("waiting", "active", 25),
      row("scored", "active", 25),
      row("paused", "paused", 25),
      row("running", "active", 24),
      row("canceled", "canceled", 25),
      row("planned", "unconfigured", 0),
    ],
    nextCursor: null,
  });
  listBenchmarkComparisonsAwaitingScores.mockResolvedValue(new Set(["waiting", "paused"]));
  const history = await loadBenchmarkComparisonHistory(scope, { workspaceSlug: "acme" });
  expect(history?.items.map(comparisonState)).toEqual([
    "scoring",
    "complete",
    "paused",
    "running",
    "canceled",
    "not_started",
  ]);
  // Only comparisons whose trials have all ended can be waiting for scores alone.
  expect(listBenchmarkComparisonsAwaitingScores).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ actorUserId: "user-1", factoryId: "factory-1" }),
    ["waiting", "scored", "paused"],
  );
});

it("marks the history failed when it cannot tell whether scores are in", async () => {
  listBenchmarkComparisons.mockResolvedValue({
    items: [{ ...item, scheduleState: "active", counts: { eligible: 1, terminal: 1 } }],
    nextCursor: null,
  });
  listBenchmarkComparisonsAwaitingScores.mockRejectedValue(new Error("timeout"));
  await expect(loadBenchmarkComparisonHistory(scope, { workspaceSlug: "acme" })).resolves.toEqual({
    items: [],
    complete: false,
    failed: true,
  });
});

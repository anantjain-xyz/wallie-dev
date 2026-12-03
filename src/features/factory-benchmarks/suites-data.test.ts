import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { listBenchmarkComparisons } = vi.hoisted(() => ({ listBenchmarkComparisons: vi.fn() }));

vi.mock("@/features/workspaces/authenticated-context", () => ({
  loadAuthenticatedWorkspaceContext: async () => ({ user: { id: "user-1" } }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({}) }));
vi.mock("@/lib/factory-benchmarks/comparison", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/factory-benchmarks/comparison")>()),
  listBenchmarkComparisons,
}));

import { BenchmarkComparisonError } from "@/lib/factory-benchmarks/comparison";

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
  vi.restoreAllMocks();
});

it("reports a failed later page as a failed history, not a partial or empty one", async () => {
  listBenchmarkComparisons
    .mockResolvedValueOnce({
      items: [item],
      nextCursor: { createdAt: "2026-10-01T00:00:00Z", experimentId: "experiment-1" },
    })
    .mockRejectedValueOnce(new Error("connection reset"));
  await expect(loadBenchmarkComparisonHistory(scope, { workspaceSlug: "acme" })).resolves.toEqual({
    items: [],
    complete: false,
    failed: true,
  });
});

it("keeps access denial separate from a failed read", async () => {
  listBenchmarkComparisons.mockRejectedValueOnce(new BenchmarkComparisonError(403, "Forbidden"));
  await expect(
    loadBenchmarkComparisonHistory(scope, { workspaceSlug: "acme" }),
  ).resolves.toBeNull();
});

it("returns the whole history when every page loads", async () => {
  listBenchmarkComparisons.mockResolvedValueOnce({ items: [item], nextCursor: null });
  await expect(loadBenchmarkComparisonHistory(scope, { workspaceSlug: "acme" })).resolves.toEqual({
    items: [item],
    complete: true,
  });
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

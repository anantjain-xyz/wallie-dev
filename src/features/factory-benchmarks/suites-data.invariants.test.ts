import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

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

import { loadBenchmarkComparisonHistory } from "./suites-data";

const scope = {
  factory: { id: "factory-1", canManage: true },
  workspaceId: "workspace-1",
} as Parameters<typeof loadBenchmarkComparisonHistory>[0];

const refusal = fc
  .constantFrom(400, 403, 404, 409, 410, 429)
  .map((status) => new BenchmarkComparisonError(status, "Refused."));
const failure = fc.oneof(
  { weight: 2, arbitrary: refusal },
  fc.string().map((message) => new Error(message)),
  fc.record({ code: fc.constantFrom("57014", "PGRST301"), message: fc.string() }),
  // Something else that says 403 is not the comparison reader refusing access.
  fc.constantFrom(new DOMException("Timed out", "TimeoutError"), { status: 403 }, undefined),
);

afterEach(() => vi.restoreAllMocks());

describe("benchmark comparison history", () => {
  // Fix: 4a043fd6 (#995)
  it("never rejects when a page of it cannot be read: no access is null, and any other failure is marked failed and holds no comparison", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 12 }),
        fc.nat({ max: 11 }),
        failure,
        async (pages, failing, error) => {
          let page = 0;
          let failed = false;
          listBenchmarkComparisons.mockImplementation(async () => {
            if (page === failing) {
              failed = true;
              throw error;
            }
            page += 1;
            return {
              items: [{ experimentId: `experiment-${page}` }],
              nextCursor:
                page < pages
                  ? { createdAt: `2026-10-${page}`, experimentId: `experiment-${page}` }
                  : null,
            };
          });
          const history = await loadBenchmarkComparisonHistory(scope, { workspaceSlug: "acme" });
          if (!failed) {
            expect(history).toMatchObject({ complete: page === pages });
            expect(history?.failed).toBeFalsy();
            expect(history?.items).toHaveLength(page);
          } else if (error instanceof BenchmarkComparisonError && error.status === 403) {
            expect(history).toBeNull();
          } else {
            expect(history).toEqual({ items: [], complete: false, failed: true });
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

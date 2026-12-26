import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { loadWorkspaceFactoryOptions } from "./factory-options-data";

/** PostgREST returns at most this many rows for one request (`max_rows`). */
const ROW_LIMIT = 1000;
const mocks = vi.hoisted(() => ({ rows: vi.fn() }));

/** The workspace's embedded factories, honouring `range` and the row limit. */
function factoriesQuery(rows: readonly unknown[]) {
  const answer = (from = 0, to = Infinity) =>
    Promise.resolve({
      data: [{ factories: rows.slice(from, Math.min(to + 1, from + ROW_LIMIT)) }],
      error: null,
    });
  const query = {
    eq: () => query,
    is: () => query,
    order: () => query,
    range: answer,
    select: () => query,
    then: (...handlers: Parameters<ReturnType<typeof answer>["then"]>) =>
      answer().then(...handlers),
  };
  return query;
}

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ from: () => factoriesQuery(mocks.rows()) }),
}));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => false,
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: { id: "member", is_active: true, kind: "human" },
  }),
}));

describe("workspace factory options invariants", () => {
  // Fix: eca37af3 (#922)
  it("lists every active or archived factory exactly once, however many there are, and no factory in another status", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constantFrom(249, 250, 251, 500, 999, 1000, 1001, 1250),
          fc.integer({ min: 1001, max: 1300 }),
          fc.nat(30),
        ),
        fc.array(
          fc.oneof(
            { weight: 3, arbitrary: fc.constantFrom("active", "archived") },
            { weight: 1, arbitrary: fc.constantFrom("deleting", "ACTIVE", "", "suspended") },
          ),
          { minLength: 1, maxLength: 12 },
        ),
        async (count, statuses) => {
          const rows = Array.from({ length: count }, (_, index) => ({
            factory_members: index % 2 ? [{ member_id: "member" }] : [],
            id: `factory-${index}`,
            is_default: index === 0,
            name: `Factory ${index}`,
            slug: `factory-${index}`,
            status: statuses[index % statuses.length]!,
          }));
          mocks.rows.mockReturnValue(rows);

          const listed = await loadWorkspaceFactoryOptions("paper");

          expect(listed.map(({ id, status }) => `${id} ${status}`)).toEqual(
            rows
              .filter(({ status }) => ["active", "archived"].includes(status))
              .map(({ id, status }) => `${id} ${status}`),
          );
        },
      ),
      { numRuns: 60 },
    );
  });
});

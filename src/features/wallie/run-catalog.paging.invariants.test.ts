import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { loadWorkspaceRunCatalogPage, type CatalogRow } from "@/features/wallie/run-catalog";
import type { createSupabaseServerClient } from "@/lib/supabase/server";

vi.mock("@/features/wallie/run-catalog-recovery", () => ({
  loadRunCatalogRecovery: async () => new Map(),
}));

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Run = Pick<CatalogRow, "created_at" | "factory_id" | "model_provider" | "run_id" | "status">;

const uuid = (kind: number, slot: number) =>
  `b1b2c3d4-000${kind}-4000-8000-${String(slot).padStart(12, "0")}`;
const workspaceId = uuid(1, 0);
const factories = [uuid(2, 1), uuid(2, 2), uuid(2, 3)];
const statuses = ["success", "error"] as const;
const providers = ["codex", "claude-code"] as const;

/** Runs that often share a timestamp or differ only below a millisecond. */
const history = fc
  .uniqueArray(fc.integer({ min: 1, max: 999 }), { minLength: 1, maxLength: 30, size: "max" })
  .chain((slots) =>
    fc.tuple(
      ...slots.map((slot) =>
        fc.record<Run>({
          created_at: fc
            .constantFrom("10.123455", "10.123456", "10.124000", "11.000000")
            .map((seconds) => `2026-11-14T19:01:${seconds}+00:00`),
          factory_id: fc.constantFrom(...factories),
          model_provider: fc.constantFrom(...providers),
          run_id: fc.constant(uuid(3, slot)),
          status: fc.constantFrom(...statuses),
        }),
      ),
    ),
  );

const newestFirst = (left: Run, right: Run) =>
  left.created_at === right.created_at
    ? right.run_id.localeCompare(left.run_id)
    : right.created_at.localeCompare(left.created_at);

/** The database function: one filtered page, newest first, strictly older than the given run. */
function database(runs: readonly Run[]): Client {
  const rpc = async (_name: string, args: Record<string, string | number | undefined>) => ({
    data: runs
      .filter(
        (run) =>
          (!args.p_factory_id || run.factory_id === args.p_factory_id) &&
          (!args.p_status || run.status === args.p_status) &&
          (!args.p_provider || run.model_provider === args.p_provider) &&
          (!args.p_before_id ||
            run.created_at < String(args.p_before_created_at) ||
            (run.created_at === args.p_before_created_at && run.run_id < String(args.p_before_id))),
      )
      .sort(newestFirst)
      .slice(0, Number(args.p_limit)),
    error: null,
  });
  return { rpc } as unknown as Client;
}

describe("the Runs list", () => {
  // Fix: 95264ff1 (#839)
  it("reaches every matching run exactly once, newest first, by following Older from any filter, factory scope and page size", async () => {
    await fc.assert(
      fc.asyncProperty(
        history,
        fc.record({
          browseFactoryIds: fc.option(fc.subarray(factories, { minLength: 1 }), { nil: undefined }),
          limit: fc.integer({ min: 1, max: 6 }),
          provider: fc.option(fc.constantFrom(...providers), { nil: undefined, freq: 3 }),
          status: fc.option(fc.constantFrom(...statuses), { nil: undefined, freq: 3 }),
        }),
        async (runs, { browseFactoryIds, ...filters }) => {
          const wanted = runs
            .filter(
              (run) =>
                (!browseFactoryIds || browseFactoryIds.includes(run.factory_id)) &&
                (!filters.status || run.status === filters.status) &&
                (!filters.provider || run.model_provider === filters.provider),
            )
            .sort(newestFirst)
            .map((run) => run.run_id);
          const reached: string[] = [];
          let cursor: string | undefined;
          for (let page = 0; page === 0 || (cursor && page <= runs.length); page += 1) {
            const { nextCursor, runs: shown } = await loadWorkspaceRunCatalogPage({
              browseFactoryIds,
              query: { ...filters, cursor },
              supabase: database(runs),
              workspaceId,
              workspaceSlug: "acme",
            });
            reached.push(...shown.map((run) => run.id));
            cursor = nextCursor ?? undefined;
          }
          expect(reached).toEqual(wanted);
        },
      ),
      { numRuns: 200 },
    );
  });
});

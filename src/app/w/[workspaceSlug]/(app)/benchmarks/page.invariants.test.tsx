import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { Database } from "@/lib/supabase/database.types";

import BenchmarksPage from "./page";

const mocks = vi.hoisted(() => ({ supabase: vi.fn() }));
const [workspaceId, factoryId] = [1, 2].map((n) => `d74670cb-0000-4000-8000-00000000000${n}`);
const factory = {
  id: factoryId,
  name: "Paper",
  isDefault: true,
  status: "active" as const,
  canManage: false,
};

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => ({}),
}));
vi.mock("@/features/factories/browse-scope-revalidation", () => ({
  BrowseScopeRevalidation: () => null,
}));
vi.mock("@/features/factories/factory-options-data", () => ({
  loadActiveWorkspaceFactoryOptions: async () => [factory],
  loadWorkspaceFactoryOptions: async () => [factory],
}));
vi.mock("@/features/factories/factory-selector", () => ({ FactorySelector: () => null }));
vi.mock("@/features/workspaces/authenticated-context", () => ({
  isWorkspaceOperator: () => false,
  loadAuthenticatedWorkspaceContext: async () => ({
    currentMember: {},
    supabase: mocks.supabase(),
    user: { id: "viewer" },
    workspace: { id: workspaceId, slug: "paper" },
  }),
}));

/** Suites listed by id after a cursor, which Postgres rejects unless it is a UUID. */
function database(suites: string[]) {
  return createClient<Database>("https://suites.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input, init) => {
        const name = new URL(String(input)).pathname.replace("/rest/v1/", "");
        if (name === "factory_benchmark_tasks") return Response.json([]);
        if (name !== "rpc/list_factory_benchmark_suites") throw new Error(`Unexpected ${name}`);
        const { p_after: after = "" } = JSON.parse(String(init?.body)) as { p_after?: string };
        if (after && !z.string().uuid().safeParse(after).success)
          return Response.json({ code: "22P02", message: "invalid uuid" }, { status: 400 });
        return Response.json(
          suites
            .filter((id) => id > after.toLowerCase())
            .map((id) => ({
              suite_id: id,
              id,
              name: `Suite ${id}`,
              purpose: "regression",
              revision_number: 1,
              created_at: "2026-11-24T08:00:00Z",
              task_count: 1,
            })),
        );
      },
    },
  });
}

const visit = fc.uniqueArray(fc.uuid(), { maxLength: 4 }).chain((ids) =>
  fc.record({
    suites: fc.constant([...ids].sort()),
    after: fc.oneof(
      fc.constant(undefined),
      ids.length ? fc.constantFrom(...ids) : fc.uuid(),
      fc.uuid(),
      fc.uuid().map((id) => id.slice(0, -1)),
      fc.string(),
      fc.array(fc.uuid(), { minLength: 2, maxLength: 2 }),
    ),
  }),
);

describe("Benchmarks page", () => {
  // Fix: d74670cb (#825)
  it("never answers 404 to a page cursor: it lists the suites after it, or says what is wrong and links to the first page", async () => {
    await fc.assert(
      fc.asyncProperty(visit, async ({ suites, after }) => {
        mocks.supabase.mockReturnValue(database(suites));
        const page = await BenchmarksPage({
          params: Promise.resolve({ workspaceSlug: "paper" }),
          searchParams: Promise.resolve({ factory: factoryId, after }),
        });
        const errors: unknown[] = [];
        const stream = await renderToReadableStream(page, {
          onError: (error) => void errors.push(error),
        });
        const html = await new Response(stream).text();
        expect(errors).toEqual([]);

        const valid = after === undefined || z.string().uuid().safeParse(after).success;
        const listed = valid ? suites.filter((id) => id > String(after ?? "").toLowerCase()) : [];
        for (const id of suites) expect(html.includes(`Suite ${id}`)).toBe(listed.includes(id));
        expect(html.includes("This page link is invalid")).toBe(!valid);
        if (!valid || (after && suites.length > 0)) {
          expect(html).toMatch(
            new RegExp(`<a[^>]*href="/w/paper/benchmarks\\?factory=${factoryId}"[^>]*>First page<`),
          );
        }
      }),
      { endOnFailure: true, numRuns: 80 },
    );
  });
});

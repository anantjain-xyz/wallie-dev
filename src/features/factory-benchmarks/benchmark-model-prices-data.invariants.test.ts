import { createClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BenchmarkModelPriceRow } from "@/lib/benchmark-model-prices/contracts";
import type { Database } from "@/lib/supabase/database.types";

import { fixtureId } from "./benchmark-comparison.fixtures";
import { loadBenchmarkModelPrices } from "./benchmark-model-prices-data";

const [currentId, pinnedId] = [fixtureId(10), fixtureId(11)];
const row = (id: string): BenchmarkModelPriceRow => ({
  id,
  model_key: "openai/model-small",
  revision: 1,
  input_usd_per_million: "2.5",
  cached_input_usd_per_million: null,
  output_usd_per_million: "10",
  source_note: "Provider price list",
  created_by: fixtureId(2),
  created_at: "2026-12-01T09:00:00Z",
});
const reads = ["current prices", "current revisions", "pinned revisions"] as const;
type Read = (typeof reads)[number];

/** Answers the three reads, failing the given ones. */
function database(failing: ReadonlyMap<Read, (read: Read) => Response>, asked: Set<Read>) {
  return createClient<Database>("https://prices.invalid", "fixture-key", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (input) => {
        const url = new URL(String(input));
        const read: Read = url.pathname.endsWith("/benchmark_model_prices")
          ? "current prices"
          : url.searchParams.get("id")?.includes(currentId)
            ? "current revisions"
            : "pinned revisions";
        asked.add(read);
        const fail = failing.get(read);
        if (fail) return fail(read);
        if (read === "current prices") return Response.json([{ current_revision_id: currentId }]);
        return Response.json([row(read === "current revisions" ? currentId : pinnedId)]);
      },
    },
  });
}

const failure = fc.oneof(
  // Statuses that postgrest-js retries with a delay are left out.
  fc.tuple(fc.constantFrom(400, 401, 403, 404, 500, 502, 504), fc.string()).map(
    ([status, message]) =>
      () =>
        Response.json({ code: "57014", message }, { status }),
  ),
  fc.constant((): Response => {
    throw new DOMException("Aborted", "AbortError");
  }),
  // A stored price that breaks the contract.
  fc.constant((read: Read) =>
    read === "current prices"
      ? Response.json({ message: "Down." }, { status: 500 })
      : Response.json([{ ...row(currentId), revision: 0 }]),
  ),
);

afterEach(() => vi.restoreAllMocks());

describe("benchmark model price loader", () => {
  // Fix: 759302ea (#1012)
  it("returns null instead of rejecting whichever of its reads fail, and both price maps when none does", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await fc.assert(
      fc.asyncProperty(fc.subarray([...reads]), failure, async (failed, fail) => {
        const asked = new Set<Read>();
        const prices = await loadBenchmarkModelPrices(
          database(new Map(failed.map((read) => [read, fail])), asked),
          fixtureId(1),
          [{ canonicalModelKey: "openai/model-small", priceRevision: { id: pinnedId } }],
        );
        if (failed.length) expect(prices).toBeNull();
        else {
          expect([...asked].sort()).toEqual([...reads].sort());
          expect(prices?.current.get("openai/model-small")?.id).toBe(currentId);
          expect(prices?.pinned.get(pinnedId)?.id).toBe(pinnedId);
        }
      }),
      { numRuns: 60 },
    );
  });
});

import { afterEach, expect, it, vi } from "vitest";

import type { BenchmarkModelPriceRow } from "@/lib/benchmark-model-prices/contracts";

import { fixtureId } from "./benchmark-comparison.fixtures";
import { loadBenchmarkModelPrices } from "./benchmark-model-prices-data";

type Client = Parameters<typeof loadBenchmarkModelPrices>[0];
type Result = { data: unknown; error: unknown };

const workspaceId = fixtureId(1);
const currentId = fixtureId(10);
const pinnedId = fixtureId(11);

function revision(id: string, revisionNumber: number, input: string): BenchmarkModelPriceRow {
  return {
    id,
    model_key: "openai/model-small",
    revision: revisionNumber,
    input_usd_per_million: input,
    cached_input_usd_per_million: null,
    output_usd_per_million: "10",
    source_note: "Provider price list",
    created_by: fixtureId(2),
    created_at: "2026-12-01T09:00:00Z",
  };
}

/** A query builder that records filters and answers per table and id list. */
function fakeClient(answer: (table: string, ids: readonly string[]) => Result) {
  const calls: { table: string; filters: [string, string, unknown][] }[] = [];
  const client = {
    from(table: string) {
      const call = { table, filters: [] as [string, string, unknown][] };
      calls.push(call);
      const ids = () =>
        (call.filters.find(([op, column]) => op === "in" && column === "id")?.[2] ??
          []) as string[];
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => (call.filters.push(["eq", column, value]), query),
        in: (column: string, value: unknown) => (call.filters.push(["in", column, value]), query),
        returns: () => query,
        then: (resolve: (value: Result) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve(answer(table, ids())).then(resolve, reject),
      };
      return query;
    },
  };
  return { calls, client: client as unknown as Client };
}

const items = [
  { canonicalModelKey: "openai/model-small", priceRevision: { id: pinnedId } },
  { canonicalModelKey: "openai/model-small", priceRevision: { id: pinnedId } },
  { canonicalModelKey: null, priceRevision: null },
];

afterEach(() => vi.restoreAllMocks());

it("reads current prices and only the revisions pinned on the page", async () => {
  const { calls, client } = fakeClient((table, ids) =>
    table === "benchmark_model_prices"
      ? { data: [{ current_revision_id: currentId }], error: null }
      : {
          data: ids.map((id) =>
            id === currentId ? revision(currentId, 2, "2.5") : revision(pinnedId, 1, "3.75"),
          ),
          error: null,
        },
  );
  const prices = await loadBenchmarkModelPrices(client, workspaceId, items);
  expect(prices?.current.get("openai/model-small")).toMatchObject({ id: currentId, revision: 2 });
  expect(prices?.pinned.get(pinnedId)).toMatchObject({
    id: pinnedId,
    revision: 1,
    inputUsdPerMillion: "3.75",
  });
  const pinnedRead = calls.find(({ table, filters }) =>
    filters.some(
      ([op, column, value]) =>
        table === "benchmark_model_price_revisions" &&
        op === "in" &&
        column === "id" &&
        (value as string[]).includes(pinnedId),
    ),
  );
  expect(pinnedRead?.filters).toEqual([
    ["eq", "workspace_id", workspaceId],
    ["in", "id", [pinnedId]],
  ]);
});

it("logs a failed read and returns null instead of throwing", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const failure = { message: "timeout" };
  const { client } = fakeClient((table) =>
    table === "benchmark_model_prices"
      ? { data: [{ current_revision_id: currentId }], error: null }
      : { data: null, error: failure },
  );
  await expect(loadBenchmarkModelPrices(client, workspaceId, items)).resolves.toBeNull();
  expect(error).toHaveBeenCalledWith("[benchmarks] could not load model prices", failure);
});

it("reads nothing when no configuration has a model or a pinned price", async () => {
  const { calls, client } = fakeClient(() => ({ data: [], error: null }));
  await expect(loadBenchmarkModelPrices(client, workspaceId, [items[2]])).resolves.toEqual({
    current: new Map(),
    pinned: new Map(),
  });
  expect(calls).toEqual([]);
});

import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ admin: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: io.admin }));

import { Constants } from "@/lib/supabase/database.types";

import { runCursorSchema } from "./run-pagination";
import { loadWallieRunPage } from "./server";

type Row = { created_at: string; id: string } & Record<string, unknown>;
type Client = Parameters<typeof loadWallieRunPage>[0]["supabase"];

/** `column.op.value` or `and(...)`, as PostgREST reads the conditions of an `or` filter. */
function condition(text: string): (row: Row) => boolean {
  const group = text.match(/^and\((.*)\)$/);
  if (group) {
    const parts = group[1]!.split(",").map(condition);
    return (row) => parts.every((part) => part(row));
  }
  const [, column, operator, value] = text.match(/^(\w+)\.(lt|eq)\.(.+)$/)!;
  return (row) =>
    operator === "lt" ? String(row[column!]) < value! : String(row[column!]) === value;
}

/** A session's `agent_runs`. Rows that tie on every requested order keep their stored order. */
function database(stored: readonly Row[], rowsRead: number[] = []) {
  const from = (table: string) => {
    const orders: { ascending: boolean; column: string }[] = [];
    let filter: (row: Row) => boolean = () => true;
    let first = 0;
    let count = Number.POSITIVE_INFINITY;
    const query = {
      eq: () => query,
      in: () => query,
      limit: (value: number) => ((count = value), query),
      or: (text: string) => {
        const parts = text.split(/,(?![^(]*\))/).map(condition);
        filter = (row) => parts.some((part) => part(row));
        return query;
      },
      order: (column: string, { ascending = true } = {}) => (
        orders.push({ ascending, column }),
        query
      ),
      range: (from: number, to: number) => ((first = from), (count = to - from + 1), query),
      select: () => query,
      then: (resolve: (value: unknown) => unknown) => {
        const rows = (table === "agent_runs" ? stored : [])
          .filter(filter)
          .sort((a, b) => {
            for (const { ascending, column } of orders) {
              const [left, right] = [String(a[column]), String(b[column])];
              if (left !== right) return left < right === ascending ? -1 : 1;
            }
            return 0;
          })
          .slice(first, first + count);
        rowsRead.push(rows.length);
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      },
    };
    return query;
  };
  return { from } as unknown as Client;
}

// Few distinct instants, so many runs share one; they differ below the millisecond too.
const instants = [
  "2026-07-18T12:00:00.000001+00:00",
  "2026-07-18T12:00:00.000002+00:00",
  "2026-07-18T12:00:00.5+00:00",
  "2026-07-19T00:00:00+00:00",
];
const run = fc.record({
  created_at: fc.constantFrom(...instants),
  id: fc.uuid({ version: 4 }),
  stage_id: fc.constantFrom(null, "plan", "build"),
  status: fc.constantFrom(...Constants.public.Enums.agent_run_status),
});
const history = fc.uniqueArray(run, {
  maxLength: 90,
  minLength: 0,
  selector: ({ id }) => id,
  size: "max",
});

describe("loadWallieRunPage", () => {
  // Fix: df2bc30a (#272)
  it("pages through any run history once, newest first, loading the details of at most 21 runs for a page of 20", async () => {
    await fc.assert(
      fc.asyncProperty(history, async (runs) => {
        const rows = runs.map((row) => ({
          ...row,
          run_type: "code",
          total_cost_usd: null,
          updated_at: row.created_at,
          usage_finalized_at: null,
        }));
        io.admin.mockReturnValue(database(rows));
        const seen: string[] = [];
        const rowsRead: number[] = [];
        let cursor: Awaited<ReturnType<typeof loadWallieRunPage>>["nextCursor"] = null;
        do {
          const page = await loadWallieRunPage({
            cursor,
            memberIndex: new Map(),
            sessionId: "session",
            supabase: database(rows, rowsRead),
          });
          expect(page.runs.length).toBeLessThanOrEqual(20);
          seen.push(...page.runs.map(({ id }) => id));
          cursor = page.nextCursor && runCursorSchema.parse(page.nextCursor);
        } while (cursor && seen.length <= rows.length);

        const newestFirst = [...rows].sort((a, b) =>
          `${b.created_at} ${b.id}` < `${a.created_at} ${a.id}` ? -1 : 1,
        );
        expect(seen).toEqual(newestFirst.map(({ id }) => id));
        expect(Math.max(...rowsRead)).toBeLessThanOrEqual(21);
      }),
      { numRuns: 40 },
    );
  });
});

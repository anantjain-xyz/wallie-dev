import { createClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";

export type PostgrestRow = Record<string, unknown>;

/** `max_rows` in supabase/config.toml: no response holds more rows, and none says it was cut. */
const MAX_ROWS = 1000;
/** The gateway in front of PostgREST answers 414 to a longer request line. */
const MAX_URL_LENGTH = 8_000;

function matches(row: PostgrestRow, column: string, filter: string): boolean {
  const separator = filter.indexOf(".");
  const [operator, operand] = [filter.slice(0, separator), filter.slice(separator + 1)];
  const value = row[column];
  switch (operator) {
    case "eq":
      return String(value) === operand;
    case "gt":
      return String(value) > operand;
    case "in":
      return operand
        .slice(1, -1)
        .split(",")
        .map((item) => item.replace(/^"|"$/g, ""))
        .includes(String(value));
    case "is":
      return String(value ?? null) === operand;
    case "not":
      return !matches(row, column, operand);
    default:
      throw new Error(`Unsupported filter ${column}=${filter}`);
  }
}

function compare(left: unknown, right: unknown): number {
  if (typeof left === "number" && typeof right === "number") return left - right;
  const [a, b] = [String(left), String(right)];
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The real supabase-js client over in-memory tables, with the two limits a
 * mocked query builder hides: the row cap and the URL length. Filters on
 * joined tables are ignored; everything else unsupported throws.
 */
export function postgrestClient(
  tables: Record<string, PostgrestRow[]>,
  rpc: (name: string, args: PostgrestRow) => unknown = (name) => {
    throw new Error(`Unexpected RPC ${name}`);
  },
) {
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (request.url.length > MAX_URL_LENGTH) {
      return Response.json({ message: "Request-URI Too Large" }, { status: 414 });
    }
    const url = new URL(request.url);
    const path = url.pathname.replace("/rest/v1/", "");
    if (path.startsWith("rpc/")) {
      return Response.json(rpc(path.slice(4), (await request.json()) as PostgrestRow));
    }

    const table = (tables[path] ??= []);
    const conditions = [...url.searchParams].filter(
      ([name]) =>
        !["select", "order", "limit", "offset", "columns", "on_conflict"].includes(name) &&
        !name.includes("."),
    );
    const selected = table.filter((row) =>
      conditions.every(([column, filter]) => matches(row, column, filter)),
    );

    if (request.method === "DELETE") {
      tables[path] = table.filter((row) => !selected.includes(row));
      return new Response(null, { status: 204 });
    }
    if (request.method === "POST") {
      const keys = url.searchParams.get("on_conflict")?.split(",") ?? [];
      const body = (await request.json()) as PostgrestRow | PostgrestRow[];
      for (const row of [body].flat()) {
        const existing =
          keys.length > 0 && table.find((other) => keys.every((key) => other[key] === row[key]));
        if (existing) Object.assign(existing, row);
        else table.push({ id: crypto.randomUUID(), ...row });
      }
      return new Response(null, { status: 201 });
    }
    if (request.method !== "GET") throw new Error(`Unsupported method ${request.method}`);

    const order = (url.searchParams.get("order") ?? "").split(",").filter(Boolean);
    const sorted = [...selected].sort((left, right) => {
      for (const [column, direction] of order.map((term) => term.split("."))) {
        const result = compare(left[column!], right[column!]);
        if (result !== 0) return direction === "desc" ? -result : result;
      }
      return 0;
    });
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Math.min(MAX_ROWS, Number(url.searchParams.get("limit") ?? MAX_ROWS));
    const rows = sorted.slice(offset, offset + limit);
    if (request.headers.get("accept")?.includes("vnd.pgrst.object")) {
      return rows.length === 1
        ? Response.json(rows[0])
        : Response.json({ code: "PGRST116", message: "Not a single row" }, { status: 406 });
    }
    return Response.json(rows);
  };
  return createClient<Database>("http://postgrest.test", "key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch },
  });
}

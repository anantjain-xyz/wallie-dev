import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  admin: { from: vi.fn() },
  member: { from: vi.fn() },
  user: { id: "" },
  wakeWorker: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => mocked.admin }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => mocked.user }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => mocked.member,
}));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: mocked.wakeWorker }));

import { DELETE, POST } from "./route";

const uuid = (kind: number, index: number) =>
  `${kind}0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const USERS = [uuid(1, 0), uuid(1, 1)];
const WORKSPACES = [uuid(2, 0), uuid(2, 1)];
const GENERATIONS = [uuid(3, 0), uuid(3, 1)];
const OPEN_STATUSES = ["starting", "processing", "prompted"];
const DB_ERROR = { message: "the database refused" };

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;
type Failure = { operation: string; table: string } | null;

/** Applies the route's own filters to in-memory rows; one operation may fail. */
function fakeClient(tables: Tables, failure: Failure = null) {
  return (table: string) => {
    const filters: ((row: Row) => boolean)[] = [];
    let operation = "select";
    let values: Row = {};
    const run = () => {
      if (failure?.table === table && failure.operation === operation) {
        return { data: null, error: DB_ERROR };
      }
      const rows = (tables[table] ??= []);
      if (operation === "insert") {
        const row = { expires_at: "2026-12-25T00:00:00Z", status: "starting", ...values };
        rows.push(row);
        return { data: [row], error: null };
      }
      const matched = rows.filter((row) => filters.every((filter) => filter(row)));
      if (operation === "update") for (const row of matched) Object.assign(row, values);
      if (operation === "delete") tables[table] = rows.filter((row) => !matched.includes(row));
      return { data: matched, error: null };
    };
    const one = async () => {
      const { data, error } = run();
      return { data: data?.[0] ?? null, error };
    };
    const query = {
      delete: () => ((operation = "delete"), query),
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), query),
      in: (column: string, allowed: unknown[]) => (
        filters.push((row) => allowed.includes(row[column])),
        query
      ),
      insert: (row: Row) => ((operation = "insert"), (values = { id: uuid(9, 0), ...row }), query),
      maybeSingle: one,
      select: () => query,
      single: one,
      then: (resolve: (result: ReturnType<typeof run>) => unknown) =>
        Promise.resolve().then(run).then(resolve),
      update: (row: Row) => ((operation = "update"), (values = row), query),
    };
    return query;
  };
}

const flowsArbitrary = fc
  .array(
    fc.record({
      status: fc.constantFrom(...OPEN_STATUSES, "completed", "failed", "canceled"),
      user_id: fc.constantFrom(...USERS),
    }),
    { maxLength: 6, minLength: 1 },
  )
  .map((flows) => flows.map((flow, index) => ({ ...flow, id: uuid(4, index) })));

const membershipsArbitrary = fc.array(
  fc.record({
    id: fc.uuid(),
    is_active: fc.boolean(),
    user_id: fc.constantFrom(...USERS),
    workspace_id: fc.constantFrom(...WORKSPACES),
  }),
  { maxLength: 6 },
);

function openFlows(tables: Tables, userId: string) {
  return tables.cursor_auth_flows.filter(
    (flow) => flow.user_id === userId && OPEN_STATUSES.includes(String(flow.status)),
  );
}

function connect(workspaceId?: string) {
  return POST(
    new Request("http://localhost/api/cursor/connection", {
      body: JSON.stringify({ workspaceId }),
      method: "POST",
    }),
  );
}

describe("/api/cursor/connection", () => {
  // Fix: 5cb4f7de (#927)
  it("removing the saved credential changes no sign-in flow", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...USERS),
        flowsArbitrary,
        fc.option(fc.constantFrom(...GENERATIONS)),
        fc.option(
          fc.oneof(
            fc.constantFrom(...GENERATIONS).map((id) => `"${id}"`),
            fc.string(),
          ),
        ),
        async (userId, flows, saved, ifMatch) => {
          mocked.user = { id: userId };
          const tables: Tables = {
            cursor_auth_flows: flows.map((flow) => ({ ...flow })),
            user_cursor_credentials: saved
              ? [{ credential_generation: saved, user_id: userId }]
              : [],
          };
          mocked.admin.from.mockImplementation(fakeClient(tables));
          const headers = new Headers();
          if (ifMatch !== null) headers.set("if-match", encodeURI(ifMatch).replaceAll("%22", '"'));

          const response = await DELETE(
            new Request("http://localhost/api/cursor/connection", { headers, method: "DELETE" }),
          );

          expect(tables.cursor_auth_flows).toEqual(flows);
          const removed = saved !== null && ifMatch === `"${saved}"`;
          expect(response.status === 204).toBe(removed);
          expect(tables.user_cursor_credentials).toHaveLength(saved && !removed ? 1 : 0);
        },
      ),
    );
  });

  // Fix: 323899aa (#1148)
  it("starts a new flow only after canceling the user's earlier ones succeeded", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...USERS),
        flowsArbitrary,
        fc.boolean(),
        async (userId, flows, cancelFails) => {
          mocked.user = { id: userId };
          mocked.wakeWorker.mockClear();
          const tables: Tables = { cursor_auth_flows: flows.map((flow) => ({ ...flow })) };
          mocked.admin.from.mockImplementation(
            fakeClient(
              tables,
              cancelFails ? { operation: "update", table: "cursor_auth_flows" } : null,
            ),
          );

          const response = await connect();

          expect(response.status).toBe(cancelFails ? 500 : 202);
          expect(mocked.wakeWorker).toHaveBeenCalledTimes(cancelFails ? 0 : 1);
          if (cancelFails) {
            expect(tables.cursor_auth_flows).toEqual(flows);
          } else {
            expect(openFlows(tables, userId)).toHaveLength(1);
          }
        },
      ),
    );
  });

  // Fix: 323899aa (#1148)
  it("answers 404 for a workspace only when the membership lookup succeeds and finds no active membership", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...USERS),
        fc.constantFrom(...WORKSPACES),
        membershipsArbitrary,
        fc.boolean(),
        async (userId, workspaceId, members, lookupFails) => {
          mocked.user = { id: userId };
          const tables: Tables = { cursor_auth_flows: [], workspace_members: members };
          mocked.member.from.mockImplementation(
            fakeClient(
              tables,
              lookupFails ? { operation: "select", table: "workspace_members" } : null,
            ),
          );
          mocked.admin.from.mockImplementation(fakeClient(tables));

          const response = await connect(workspaceId);

          const isMember = members.some(
            (member) =>
              member.is_active && member.user_id === userId && member.workspace_id === workspaceId,
          );
          expect(response.status).toBe(lookupFails ? 500 : isMember ? 202 : 404);
          expect(tables.cursor_auth_flows).toHaveLength(!lookupFails && isMember ? 1 : 0);
        },
      ),
    );
  });
});

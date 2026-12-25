import fc from "fast-check";
import { expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ createSupabaseAdminClient: vi.fn() }));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/features/github/config", () => ({ resolveGitHubAppConfig: () => ({}) }));
vi.mock("@octokit/app", () => ({
  App: class {
    octokit = {
      request: async (_route: string, input: { installation_id: number }) => ({
        data: {
          account: { login: `account-${input.installation_id}` },
          app_id: 1,
          html_url: `https://github.com/settings/installations/${input.installation_id}`,
          id: input.installation_id,
          permissions: {},
          suspended_at: null,
          target_type: "Organization",
        },
      }),
    };
  },
}));

import {
  disconnectGitHubInstallationForWorkspace,
  upsertGitHubInstallationForWorkspace,
} from "./service";

type Row = Record<string, unknown>;
type Result = { data: Row[] | Row | null; error: { code: string; message: string } | null };

type Query = PromiseLike<Result> & {
  eq(column: string, value: unknown): Query;
  or(expression: string): Query;
  select(): Query;
  single(): Promise<Result>;
};

/** An in-memory github_installations table: any filter, any write, one row per workspace. */
function installationTable() {
  let rows: Row[] = [];
  const conflict = (row: Row) =>
    rows.some((other) => other.id !== row.id && other.workspace_id === row.workspace_id);
  const duplicate: Result = { data: null, error: { code: "23505", message: "duplicate key" } };

  function query(run: (matches: (row: Row) => boolean) => Result): Query {
    const filters: ((row: Row) => boolean)[] = [];
    const execute = async () => run((row) => filters.every((filter) => filter(row)));
    const builder: Query = {
      eq(column: string, value: unknown) {
        filters.push((row) => row[column] === value);
        return builder;
      },
      or(expression: string) {
        const terms = expression.split(",").map((term) => term.split(".eq."));
        filters.push((row) => terms.some(([column, value]) => String(row[column!]) === value));
        return builder;
      },
      select: () => builder,
      async single() {
        const { data, error } = await execute();
        if (error) return { data: null, error };
        return Array.isArray(data) && data.length === 1
          ? { data: data[0]!, error: null }
          : { data: null, error: { code: "PGRST116", message: "expected one row" } };
      },
      then: (resolve, reject) => execute().then(resolve, reject),
    };
    return builder;
  }

  const table = {
    delete: () =>
      query((matches) => {
        const removed = rows.filter(matches);
        rows = rows.filter((row) => !matches(row));
        return { data: removed, error: null };
      }),
    insert: (row: Row) =>
      query(() => {
        if (conflict(row)) return duplicate;
        rows.push({ ...row });
        return { data: [{ ...row }], error: null };
      }),
    select: () =>
      query((matches) => ({ data: rows.filter(matches).map((row) => ({ ...row })), error: null })),
    update: (patch: Row) =>
      query((matches) => {
        const updated = rows.filter(matches).map((row) => ({ ...row, ...patch }));
        if (updated.some(conflict)) return duplicate;
        rows = rows.map((row) => updated.find(({ id }) => id === row.id) ?? row);
        return { data: updated, error: null };
      }),
  };
  return {
    admin: { from: () => table },
    links: () =>
      new Map(rows.map((row) => [row.id, `${row.workspace_id} -> ${row.installation_id}`])),
    workspaceOf: (id: unknown) => rows.find((row) => row.id === id)?.workspace_id,
  };
}

const workspace = fc.constantFrom("workspace-a", "workspace-b", "workspace-c");
const connect = fc.record({
  kind: fc.constant("connect" as const),
  workspaceId: workspace,
  installationId: fc.integer({ min: 1, max: 3 }),
});
const disconnect = fc.record({ kind: fc.constant("disconnect" as const), workspaceId: workspace });
// Connections in one step run at the same time.
const step = fc.oneof(
  { arbitrary: fc.array(connect, { minLength: 1, maxLength: 3 }), weight: 4 },
  { arbitrary: disconnect.map((action) => [action]), weight: 1 },
);

// Fix: 004940de (#467)
it("connecting a GitHub installation never moves, retargets or removes an existing connection", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 2, maxLength: 8 }), async (steps) => {
      const table = installationTable();
      mocked.createSupabaseAdminClient.mockReturnValue(table.admin);
      for (const actions of steps) {
        const expected = table.links();
        for (const action of actions) {
          if (action.kind !== "disconnect") continue;
          for (const id of expected.keys()) {
            if (table.workspaceOf(id) === action.workspaceId) expected.delete(id);
          }
        }
        await Promise.allSettled(
          actions.map((action) =>
            action.kind === "connect"
              ? upsertGitHubInstallationForWorkspace(action, {})
              : disconnectGitHubInstallationForWorkspace(action.workspaceId, {}),
          ),
        );
        const after = table.links();
        for (const [id, link] of expected) expect(after.get(id), `was ${link}`).toBe(link);
        for (const action of actions) {
          const linked = [...after.values()].some((link) =>
            link.startsWith(`${action.workspaceId} -> `),
          );
          expect(linked, `${action.workspaceId} is linked`).toBe(action.kind === "connect");
        }
      }
    }),
    { numRuns: 300 },
  );
});

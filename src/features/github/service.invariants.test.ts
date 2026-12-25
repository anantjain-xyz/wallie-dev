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
      request: async (_route: string, { installation_id }: { installation_id: number }) => ({
        data: {
          account: { login: "acme" },
          app_id: 1,
          html_url: "https://github.com/settings/installations/1",
          id: installation_id,
          permissions: {},
          suspended_at: null,
          target_type: "Organization",
        },
      }),
    };
  },
}));

import { upsertGitHubInstallationForWorkspace } from "./service";

type Row = Record<string, unknown>;

/** github_installations with its one remaining key, one row per workspace. */
function installationTable() {
  const rows: Row[] = [];
  const single = (row: Row | undefined) => ({
    select: () => ({ single: async () => ({ data: row ?? null, error: null }) }),
  });
  const table = {
    select: () => ({
      eq: async (column: string, value: unknown) => ({
        data: rows.filter((row) => row[column] === value),
        error: null,
      }),
      or: async (expression: string) => {
        const terms = expression.split(",").map((term) => term.split(".eq."));
        return {
          data: rows.filter((row) =>
            terms.some(([column, value]) => String(row[column!]) === value),
          ),
          error: null,
        };
      },
    }),
    insert: (row: Row) => {
      expect(rows.some(({ workspace_id }) => workspace_id === row.workspace_id)).toBe(false);
      rows.push(row);
      return single(row);
    },
    update: (patch: Row) => {
      let matches = rows;
      const query = {
        eq(column: string, value: unknown) {
          matches = matches.filter((row) => row[column] === value);
          return query;
        },
        select: () => {
          matches.forEach((row) => Object.assign(row, patch));
          return single(matches[0]).select();
        },
      };
      return query;
    },
  };
  return { rows, admin: { from: () => table } };
}

// Fix: 9e9171b6 (#1253)
it("connects a workspace unless that workspace itself holds a different installation, whatever other workspaces hold", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          installationId: fc.integer({ min: 1, max: 3 }),
          workspaceId: fc.constantFrom("workspace-a", "workspace-b", "workspace-c", "workspace-d"),
        }),
        { minLength: 1, maxLength: 12 },
      ),
      async (connections) => {
        const { admin, rows } = installationTable();
        mocked.createSupabaseAdminClient.mockReturnValue(admin);
        const held = new Map<string, number>();
        for (const connection of connections) {
          const { installationId, workspaceId } = connection;
          const outcome = await upsertGitHubInstallationForWorkspace(connection, {}).then(
            () => "connected",
            (error: { reason?: string }) => error.reason ?? String(error),
          );
          const current = held.get(workspaceId) ?? installationId;
          expect(outcome).toBe(
            current === installationId ? "connected" : "workspace_has_other_installation",
          );
          held.set(workspaceId, current);
          expect(new Map(rows.map((row) => [row.workspace_id, row.installation_id]))).toEqual(held);
        }
      },
    ),
    { numRuns: 200 },
  );
});

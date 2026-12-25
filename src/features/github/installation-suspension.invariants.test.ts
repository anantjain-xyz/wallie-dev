import fc from "fast-check";
import { expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ admin: vi.fn(), request: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocked.admin }));
vi.mock("./config", () => ({ resolveGitHubAppConfig: () => ({}) }));
vi.mock("@octokit/app", () => ({
  App: class {
    octokit = { request: mocked.request };
  },
}));

import { upsertGitHubInstallationForWorkspace } from "./service";

const workspaceId = "10000000-0000-4000-8000-000000000001";
type Row = Record<string, unknown>;

/** One workspace's github_installations row, or none. */
function installationTable(initial: Row | null) {
  const store = { row: initial };
  const single = async () => ({ data: store.row, error: null });
  const written = { eq: () => written, select: () => ({ single }) };
  const write = (values: Row) => {
    store.row = { ...store.row, ...values };
    return written;
  };
  return {
    client: {
      from: () => ({
        select: () => ({
          eq: async () => ({ data: store.row ? [store.row] : [], error: null }),
        }),
        insert: write,
        update: write,
      }),
    },
    store,
  };
}

const suspendedAt = fc.oneof(
  fc.constantFrom(null, undefined),
  fc
    .date({ min: new Date("2015-01-01"), max: new Date("2030-01-01"), noInvalidDate: true })
    .map((date) => date.toISOString()),
);

// Fix: 004940de (#467)
it("stores suspended exactly when GitHub reports a suspension time, on connect and on reconnect", async () => {
  await fc.assert(
    fc.asyncProperty(
      suspendedAt,
      fc.option(fc.boolean(), { nil: null }),
      fc.integer({ min: 1 }),
      fc.constantFrom("Organization", "User"),
      async (suspended_at, storedSuspended, installationId, targetType) => {
        const table = installationTable(
          storedSuspended === null
            ? null
            : { id: "row", installation_id: installationId, suspended: storedSuspended },
        );
        mocked.admin.mockReturnValue(table.client);
        mocked.request.mockResolvedValue({
          data: {
            account: { login: "acme" },
            app_id: 1,
            html_url: "https://github.com/settings/installations/1",
            id: installationId,
            permissions: {},
            suspended_at,
            target_type: targetType,
          },
        });

        const summary = await upsertGitHubInstallationForWorkspace(
          { installationId, workspaceId },
          {},
        );

        const isSuspended = typeof suspended_at === "string";
        expect(table.store.row).toMatchObject({ suspended: isSuspended });
        expect(summary.suspended).toBe(isSuspended);
      },
    ),
  );
});

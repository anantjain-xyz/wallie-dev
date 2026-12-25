import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  syncGitHubRepositoriesForWorkspace: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/features/github/service", () => ({
  syncGitHubRepositoriesForWorkspace: mocked.syncGitHubRepositoriesForWorkspace,
}));

import {
  handleGitHubInstallationRepositoriesEvent,
  handleGitHubPullRequestEvent,
} from "./webhooks";

type Row = Record<string, unknown>;

const installationId = 900;
const repositoryId = 555;

/** In-memory tables that answer like PostgREST, including PGRST116 for several rows. */
function database(tables: Record<string, Row[]>, rpc: (name: string, args: Row) => unknown) {
  return {
    rpc: async (name: string, args: Row) => rpc(name, args),
    from(table: string) {
      let rows = tables[table]!;
      const query = {
        select: () => query,
        eq(column: string, value: unknown) {
          rows = rows.filter((row) => row[column] === value);
          return query;
        },
        order: async (column: string) => ({
          data: rows.toSorted((a, b) => String(a[column]).localeCompare(String(b[column]))),
          error: null,
        }),
        maybeSingle: async () =>
          rows.length > 1
            ? { data: null, error: { code: "PGRST116", message: "multiple rows returned" } }
            : { data: rows[0] ?? null, error: null },
      };
      return query;
    },
  };
}

// Each workspace links the event's installation or another one, may lack the repository, and may fail.
const workspaces = fc
  .array(
    fc.record({
      shared: fc.oneof(
        { arbitrary: fc.constant(true), weight: 4 },
        { arbitrary: fc.constant(false), weight: 1 },
      ),
      hasRepository: fc.oneof(
        { arbitrary: fc.constant(true), weight: 4 },
        { arbitrary: fc.constant(false), weight: 1 },
      ),
      fails: fc.boolean(),
    }),
    { maxLength: 6 },
  )
  .map((entries) => entries.map((entry, index) => ({ ...entry, id: `workspace-${index}` })));

function installationRows(entries: { id: string; shared: boolean }[]) {
  return entries.map(({ id, shared }) => ({
    id: `link-${id}`,
    installation_id: shared ? installationId : 901,
    workspace_id: id,
  }));
}

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

// Fix: 9e9171b6 (#1253)
it("syncs repositories once for every workspace linked to the installation, and fails only if one of them failed", async () => {
  await fc.assert(
    fc.asyncProperty(workspaces, async (entries) => {
      const synced: string[] = [];
      mocked.createSupabaseAdminClient.mockReturnValue(
        database({ github_installations: installationRows(entries) }, () => undefined),
      );
      mocked.syncGitHubRepositoriesForWorkspace.mockImplementation(
        async (link: { installationId: number; workspaceId: string }) => {
          synced.push(`${link.workspaceId} ${link.installationId}`);
          if (entries.find(({ id }) => id === link.workspaceId)!.fails) throw new Error("sync");
        },
      );

      const outcome = await handleGitHubInstallationRepositoriesEvent(
        { action: "added", installation: { id: installationId } },
        {},
      ).then(
        () => "accepted",
        () => "failed",
      );

      const linked = entries.filter(({ shared }) => shared);
      expect(synced.toSorted()).toEqual(linked.map(({ id }) => `${id} ${installationId}`));
      expect(outcome).toBe(linked.some(({ fails }) => fails) ? "failed" : "accepted");
    }),
    { numRuns: 200 },
  );
});

// Fix: 9e9171b6 (#1253)
it("applies a pull request event once to every linked workspace that has the repository, and fails only if one of them failed", async () => {
  await fc.assert(
    fc.asyncProperty(
      workspaces,
      fc.constantFrom("opened", "synchronize", "closed", "reopened"),
      async (entries, action) => {
        const applied: string[] = [];
        mocked.createSupabaseAdminClient.mockReturnValue(
          database(
            {
              github_installations: installationRows(entries),
              github_repositories: entries.flatMap(({ id, hasRepository }) =>
                hasRepository
                  ? [
                      {
                        id: `repository-${id}`,
                        full_name: "acme/app",
                        github_installation_id: `link-${id}`,
                        repo_id: repositoryId,
                      },
                    ]
                  : [],
              ),
            },
            (name, args) => {
              if (name !== "apply_github_pull_request_event") return { data: null, error: null };
              const workspace = String(args.target_workspace_id);
              applied.push(`${workspace} ${String(args.target_repository_id)}`);
              return entries.find(({ id }) => id === workspace)!.fails
                ? { data: null, error: new Error("apply") }
                : { data: true, error: null };
            },
          ),
        );

        const outcome = await handleGitHubPullRequestEvent(
          {
            action,
            installation: { id: installationId },
            repository: { id: repositoryId },
            pull_request: {
              draft: false,
              head: { ref: "wallie/build-1", repo: { id: repositoryId } },
              html_url: "https://github.com/acme/app/pull/42",
              merged: false,
              number: 42,
              state: action === "closed" ? "closed" : "open",
              updated_at: "2026-12-13T00:00:00Z",
            },
          },
          {},
        ).then(
          () => "accepted",
          () => "failed",
        );

        const reached = entries.filter(({ shared, hasRepository }) => shared && hasRepository);
        expect(applied.toSorted()).toEqual(reached.map(({ id }) => `${id} repository-${id}`));
        expect(outcome).toBe(reached.some(({ fails }) => fails) ? "failed" : "accepted");
      },
    ),
    { numRuns: 200 },
  );
});

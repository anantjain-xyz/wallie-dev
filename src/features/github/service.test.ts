import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Database, Tables } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  request: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/features/github/config", () => ({
  resolveGitHubAppConfig: () => ({}),
}));
vi.mock("@octokit/app", () => ({
  App: class {
    octokit = { request: mocked.request };
    async getInstallationOctokit() {
      return this.octokit;
    }
  },
}));

import {
  disconnectGitHubInstallationForWorkspace,
  syncGitHubRepositoriesForWorkspace,
  upsertGitHubInstallationForWorkspace,
} from "./service";

const workspaceA = "10000000-0000-4000-8000-000000000001";
const workspaceB = "10000000-0000-4000-8000-000000000002";

function installationRow(
  workspaceId = workspaceA,
  installationId = 42,
): Tables<"github_installations"> {
  return {
    app_id: 123,
    created_at: "2026-09-08T00:00:00Z",
    id: `20000000-0000-4000-8000-${String(installationId).padStart(12, "0")}`,
    installation_id: installationId,
    installation_url: "https://github.com/settings/installations/42",
    permissions: { contents: "write" },
    suspended: false,
    target_name: "original-name",
    target_type: "Organization",
    updated_at: "2026-09-08T00:00:00Z",
    workspace_id: workspaceId,
  };
}

function createAdmin(initialRows: Tables<"github_installations">[] = []) {
  const rows = initialRows.map((row) => ({ ...row }));
  const deleted = vi.fn();
  const updates: Array<{
    filters: Record<string, unknown>;
    patch: Record<string, unknown>;
  }> = [];
  const inserts: Record<string, unknown>[] = [];

  const admin = {
    from(table: string) {
      expect(table).toBe("github_installations");
      return {
        delete: deleted,
        select() {
          return {
            async eq(column: string, value: unknown) {
              // A workspace's own row is all a link needs to read.
              expect(column).toBe("workspace_id");
              return {
                data: rows.filter((row) => row.workspace_id === value).map((row) => ({ ...row })),
                error: null,
              };
            },
          };
        },
        insert(record: Tables<"github_installations">) {
          inserts.push(record);
          return {
            select() {
              return {
                async single() {
                  // Only github_installations_workspace_id_unique remains.
                  if (rows.some((row) => row.workspace_id === record.workspace_id)) {
                    return { data: null, error: { code: "23505", message: "Duplicate claim" } };
                  }
                  const row = { ...installationRow(), ...record };
                  rows.push(row);
                  return { data: row, error: null };
                },
              };
            },
          };
        },
        update(patch: Partial<Tables<"github_installations">>) {
          const filters: Record<string, unknown> = {};
          updates.push({ filters, patch });
          const chain = {
            eq(column: string, value: unknown) {
              filters[column] = value;
              return chain;
            },
            select() {
              return {
                async single() {
                  const row = rows.find((candidate) =>
                    Object.entries(filters).every(
                      ([column, value]) =>
                        candidate[column as keyof Tables<"github_installations">] === value,
                    ),
                  );
                  if (!row) {
                    return { data: null, error: { code: "PGRST116", message: "Missing row" } };
                  }
                  Object.assign(row, patch);
                  return { data: row, error: null };
                },
              };
            },
          };
          return chain;
        },
      };
    },
  };
  mocked.createSupabaseAdminClient.mockReturnValue(admin);
  return { deleted, inserts, rows, updates };
}

describe("GitHub installation ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.request.mockImplementation(async (_route, input: { installation_id: number }) => ({
      data: {
        account: { login: "updated-name" },
        app_id: 123,
        html_url: `https://github.com/settings/installations/${input.installation_id}`,
        id: input.installation_id,
        permissions: { contents: "write", pull_requests: "write" },
        suspended_at: null,
        target_type: "Organization",
      },
    }));
  });

  it("claims a previously unconnected installation", async () => {
    const db = createAdmin();

    const result = await upsertGitHubInstallationForWorkspace(
      { installationId: 42, workspaceId: workspaceA },
      {},
    );

    expect(result).toMatchObject({ installationId: 42, targetName: "updated-name" });
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({ workspace_id: workspaceA, installation_id: 42 });
    expect(db.deleted).not.toHaveBeenCalled();
  });

  it("refreshes metadata only for the same workspace and installation", async () => {
    const original = installationRow();
    const db = createAdmin([original]);

    await upsertGitHubInstallationForWorkspace({ installationId: 42, workspaceId: workspaceA }, {});

    expect(db.rows[0]).toMatchObject({ ...original, target_name: "updated-name" });
    expect(db.updates[0]!.filters).toEqual({
      id: original.id,
      installation_id: 42,
      workspace_id: workspaceA,
    });
    expect(db.updates[0]!.patch).not.toHaveProperty("workspace_id");
    expect(db.updates[0]!.patch).not.toHaveProperty("installation_id");
    expect(db.inserts).toHaveLength(0);
    expect(db.deleted).not.toHaveBeenCalled();
  });

  it("retains a suspended installation's status when refreshing metadata", async () => {
    const db = createAdmin([installationRow()]);
    mocked.request.mockResolvedValueOnce({
      data: {
        account: { login: "updated-name" },
        app_id: 123,
        html_url: "https://github.com/settings/installations/42",
        id: 42,
        permissions: {},
        suspended_at: "2026-09-08T00:00:00Z",
        target_type: "Organization",
      },
    });

    await upsertGitHubInstallationForWorkspace({ installationId: 42, workspaceId: workspaceA }, {});

    expect(db.rows[0]!.suspended).toBe(true);
  });

  it("links an installation another workspace already uses without touching that workspace", async () => {
    const otherWorkspace = installationRow(workspaceB, 42);
    const db = createAdmin([otherWorkspace]);

    const result = await upsertGitHubInstallationForWorkspace(
      { installationId: 42, workspaceId: workspaceA },
      {},
    );

    expect(result).toMatchObject({ installationId: 42, targetName: "updated-name" });
    expect(db.rows).toHaveLength(2);
    expect(db.rows[0]).toEqual(otherWorkspace);
    expect(db.rows[1]).toMatchObject({ workspace_id: workspaceA, installation_id: 42 });
    expect(db.rows[1]!.id).not.toBe(otherWorkspace.id);
    expect(db.updates).toHaveLength(0);
    expect(db.deleted).not.toHaveBeenCalled();
  });

  it("still refuses a second installation in a workspace that shares another one", async () => {
    const original = [installationRow(workspaceB, 42), installationRow(workspaceA, 99)];
    const db = createAdmin(original);

    await expect(
      upsertGitHubInstallationForWorkspace({ installationId: 42, workspaceId: workspaceA }, {}),
    ).rejects.toMatchObject({ reason: "workspace_has_other_installation" });

    expect(db.rows).toEqual(original);
    expect(db.inserts).toHaveLength(0);
    expect(db.updates).toHaveLength(0);
    expect(mocked.request).not.toHaveBeenCalled();
  });

  it("requires explicit disconnection before replacing a workspace installation", async () => {
    const original = installationRow(workspaceA, 99);
    const db = createAdmin([original]);

    await expect(
      upsertGitHubInstallationForWorkspace({ installationId: 42, workspaceId: workspaceA }, {}),
    ).rejects.toThrow("Disconnect this workspace from its current GitHub installation");
    await expect(
      upsertGitHubInstallationForWorkspace({ installationId: 42, workspaceId: workspaceA }, {}),
    ).rejects.toMatchObject({ reason: "workspace_has_other_installation" });

    expect(db.rows).toEqual([original]);
    expect(db.deleted).not.toHaveBeenCalled();
    expect(db.updates).toHaveLength(0);
    expect(db.inserts).toHaveLength(0);
  });

  it("lets two workspaces link the same installation concurrently", async () => {
    const db = createAdmin();

    const results = await Promise.all(
      [workspaceA, workspaceB].map((workspaceId) =>
        upsertGitHubInstallationForWorkspace({ installationId: 42, workspaceId }, {}),
      ),
    );

    expect(results.map((result) => result.installationId)).toEqual([42, 42]);
    expect(db.rows.map((row) => row.workspace_id)).toEqual([workspaceA, workspaceB]);
    expect(db.deleted).not.toHaveBeenCalled();
    expect(db.updates).toHaveLength(0);
  });

  it("refreshes safely when concurrent initial claims have identical ownership", async () => {
    const db = createAdmin();

    const results = await Promise.all([
      upsertGitHubInstallationForWorkspace({ installationId: 42, workspaceId: workspaceA }, {}),
      upsertGitHubInstallationForWorkspace({ installationId: 42, workspaceId: workspaceA }, {}),
    ]);

    expect(results[0]!.id).toBe(results[1]!.id);
    expect(db.rows).toHaveLength(1);
    expect(db.updates).toHaveLength(1);
    expect(db.deleted).not.toHaveBeenCalled();
  });

  it("lets a workspace claim only one installation even when the requests race", async () => {
    const db = createAdmin();

    const results = await Promise.allSettled(
      [42, 99].map((installationId) =>
        upsertGitHubInstallationForWorkspace({ installationId, workspaceId: workspaceA }, {}),
      ),
    );

    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]!.installation_id).toBe(42);
    expect(db.deleted).not.toHaveBeenCalled();
    expect(db.updates).toHaveLength(0);
  });
});

describe("GitHub repository sync", () => {
  const installation = installationRow();
  const retained = {
    id: "30000000-0000-4000-8000-000000000001",
    factory_id: "40000000-0000-4000-8000-000000000001",
    repo_id: 1,
    full_name: "fixture/old-name",
  };
  const removed = { ...retained, id: "30000000-0000-4000-8000-000000000002", repo_id: 2 };

  function mockRepositorySync(upsertError: string) {
    const requests: Array<{ url: URL; method: string; body: unknown }> = [];
    let reads = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname.endsWith("/github_installations")) return Response.json(installation);
      expect(url.pathname).toBe("/rest/v1/github_repositories");
      const { method } = request;
      const body: unknown = request.body ? await request.json() : undefined;
      requests.push({ url, method, body });
      switch (method) {
        case "GET":
          return Response.json(
            reads++ === 0 ? [retained, removed] : [{ ...retained, full_name: "fixture/renamed" }],
          );
        case "POST":
          return Response.json({ code: upsertError }, { status: 400 });
        case "PATCH":
        case "DELETE":
          return new Response(null, { status: 204 });
        default:
          throw new Error(`Unexpected ${method} request`);
      }
    };
    mocked.createSupabaseAdminClient.mockReturnValue(
      createClient<Database>("http://localhost:54321", "fixture-key", {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch },
      }),
    );
    mocked.request.mockResolvedValue({
      data: {
        repositories: [
          { id: 1, name: "renamed", full_name: "fixture/renamed" },
          { id: 3, name: "new", full_name: "fixture/new" },
        ].map((repo) => ({
          ...repo,
          html_url: `https://github.com/${repo.full_name}`,
          private: true,
          archived: false,
        })),
      },
    });
    return requests;
  }

  it("refreshes retained repos and removes disconnected repos when the default factory rejects new rows", async () => {
    const requests = mockRepositorySync("P0011");

    const result = await syncGitHubRepositoriesForWorkspace(
      { installationId: installation.installation_id, workspaceId: workspaceA },
      {},
    );

    expect(requests.map(({ method }) => method)).toEqual(["GET", "POST", "PATCH", "DELETE", "GET"]);
    const upsert = requests[1]!.body;
    expect(upsert).toMatchObject([{ repo_id: 1 }, { repo_id: 3 }]);
    expect(upsert).not.toHaveProperty("0.id");
    expect(upsert).not.toHaveProperty("0.factory_id");
    const refresh = requests[2]!;
    expect(Object.fromEntries(refresh.url.searchParams)).toEqual({
      github_installation_id: `eq.${installation.id}`,
      workspace_id: `eq.${workspaceA}`,
      repo_id: "eq.1",
    });
    expect(refresh.body).toEqual({
      default_branch: null,
      default_programming_language: null,
      description: null,
      full_name: "fixture/renamed",
      html_url: "https://github.com/fixture/renamed",
      is_archived: false,
      name: "renamed",
      private: true,
    });
    expect(requests[3]!.url.searchParams.get("repo_id")).toBe("in.(2)");
    expect(result.repositories).toMatchObject([{ id: retained.id, fullName: "fixture/renamed" }]);
  });

  it("keeps a repository granted while an older listing was still in flight", async () => {
    const repo = (id: number) => ({
      id,
      name: `r${id}`,
      full_name: `fixture/r${id}`,
      html_url: `https://github.com/fixture/r${id}`,
      private: true,
      archived: false,
    });
    const table = new Map<number, Record<string, unknown>>([
      [1, { id: "row-1", repo_id: 1, full_name: "fixture/r1" }],
    ]);
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.pathname.endsWith("/github_installations")) return Response.json(installation);
      if (request.method === "POST") {
        for (const row of (await request.json()) as { repo_id: number }[])
          table.set(row.repo_id, { id: `row-${row.repo_id}`, ...table.get(row.repo_id), ...row });
        return new Response(null, { status: 201 });
      }
      if (request.method === "DELETE") {
        const ids = url.searchParams.get("repo_id")!.match(/\d+/g)!.map(Number);
        ids.forEach((id) => table.delete(id));
        return new Response(null, { status: 204 });
      }
      return Response.json([...table.values()]);
    };
    mocked.createSupabaseAdminClient.mockReturnValue(
      createClient<Database>("http://localhost:54321", "fixture-key", {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch },
      }),
    );
    let granted = [repo(1)];
    let releaseOlder!: () => void;
    const olderHeld = new Promise<void>((resolve) => (releaseOlder = resolve));
    let listings = 0;
    mocked.request.mockImplementation(async () => {
      const repositories = granted;
      if (listings++ === 0) await olderHeld;
      return { data: { repositories } };
    });
    const values = { installationId: installation.installation_id, workspaceId: workspaceA };

    const older = syncGitHubRepositoriesForWorkspace(values, {});
    await vi.waitFor(() => expect(listings).toBe(1));
    granted = [repo(1), repo(2)];
    await syncGitHubRepositoriesForWorkspace(values, {});
    releaseOlder();
    await older;

    expect([...table.keys()]).toEqual([1, 2]);
    // A listing that starts later still removes what GitHub stopped granting.
    granted = [repo(2)];
    await syncGitHubRepositoriesForWorkspace(values, {});
    expect([...table.keys()]).toEqual([2]);
  });

  it("returns and cleans up every repository when there are more than one response holds", async () => {
    const repos = Array.from({ length: 1201 }, (_, index) => ({
      id: index + 1,
      name: `r${index + 1}`,
      full_name: `fixture/r${String(index + 1).padStart(4, "0")}`,
      html_url: `https://github.com/fixture/r${index + 1}`,
      private: true,
      archived: false,
    }));
    const table = new Map<number, Record<string, unknown>>();
    let longestUrl = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      longestUrl = Math.max(longestUrl, request.url.length);
      if (url.pathname.endsWith("/github_installations")) return Response.json(installation);
      if (request.method === "POST") {
        for (const row of (await request.json()) as { repo_id: number }[])
          table.set(row.repo_id, { id: `row-${row.repo_id}`, ...row });
        return new Response(null, { status: 201 });
      }
      if (request.method === "DELETE") {
        const ids = url.searchParams.get("repo_id")!.match(/\d+/g)!.map(Number);
        ids.forEach((id) => table.delete(id));
        return new Response(null, { status: 204 });
      }
      expect(url.searchParams.get("order")).toMatch(/\b(repo_)?id\.asc$/);
      const key = url.searchParams.get("order")!.split(".")[0]!;
      const after = url.searchParams.get(key)?.replace("gt.", "");
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 1000), 1000);
      const compare = (a: unknown, b: unknown) =>
        typeof a === "number" ? a - Number(b) : String(a) < String(b) ? -1 : a === b ? 0 : 1;
      return Response.json(
        [...table.values()]
          .filter((row) => after === undefined || compare(row[key], after) > 0)
          .sort((a, b) => compare(a[key], b[key]))
          .slice(0, limit),
      );
    };
    mocked.createSupabaseAdminClient.mockReturnValue(
      createClient<Database>("http://localhost:54321", "fixture-key", {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch },
      }),
    );
    let granted = repos;
    mocked.request.mockImplementation(
      async (_route: string, { page, per_page }: { page: number; per_page: number }) => ({
        data: { repositories: granted.slice((page - 1) * per_page, page * per_page) },
      }),
    );
    const sync = () =>
      syncGitHubRepositoriesForWorkspace(
        { installationId: installation.installation_id, workspaceId: workspaceA },
        {},
      );

    const result = await sync();
    expect(result.repositories.map(({ fullName }) => fullName)).toEqual(
      repos.map(({ full_name }) => full_name),
    );

    granted = repos.slice(0, 1);
    expect((await sync()).repositories).toHaveLength(1);
    expect([...table.keys()]).toEqual([1]);
    expect(longestUrl).toBeLessThan(4_000);
  });

  it("propagates unrelated database errors before mutating existing inventory", async () => {
    const requests = mockRepositorySync("42501");

    await expect(
      syncGitHubRepositoriesForWorkspace(
        { installationId: installation.installation_id, workspaceId: workspaceA },
        {},
      ),
    ).rejects.toMatchObject({ code: "42501" });

    expect(requests.map(({ method }) => method)).toEqual(["GET", "POST"]);
  });
});

describe("disconnectGitHubInstallationForWorkspace", () => {
  function createDeleteAdmin(rows: Tables<"github_installations">[]) {
    const filters: Array<[string, unknown]> = [];
    mocked.createSupabaseAdminClient.mockReturnValue({
      from(table: string) {
        expect(table).toBe("github_installations");
        return {
          delete() {
            return {
              eq(column: string, value: unknown) {
                filters.push([column, value]);
                return {
                  async select(columns: string) {
                    expect(columns).toBe("id");
                    const removed = rows.filter((row) => row.workspace_id === value);
                    for (const row of removed) rows.splice(rows.indexOf(row), 1);
                    return { data: removed.map(({ id }) => ({ id })), error: null };
                  },
                };
              },
            };
          },
        };
      },
    });
    return { filters, rows };
  }

  it("unlinks only the requesting workspace from a shared installation", async () => {
    const shared = installationRow(workspaceA, 42);
    const db = createDeleteAdmin([shared, installationRow(workspaceB, 42)]);

    await expect(disconnectGitHubInstallationForWorkspace(workspaceB, {})).resolves.toBe(true);

    expect(db.filters).toEqual([["workspace_id", workspaceB]]);
    expect(db.rows).toEqual([shared]);
  });

  it("reports when the workspace had nothing to unlink", async () => {
    const db = createDeleteAdmin([installationRow(workspaceA, 42)]);

    await expect(disconnectGitHubInstallationForWorkspace(workspaceB, {})).resolves.toBe(false);
    expect(db.rows).toHaveLength(1);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ access: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocked.access }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocked.admin }));
vi.mock("@/features/github/config", () => ({
  resolveGitHubAppConfig: () => ({ appId: "1", privateKey: "key" }),
}));
// Every setup path is a folder already, so setup stops at a recorded conflict and writes no files.
vi.mock("@octokit/app", () => ({
  App: class {
    getInstallationOctokit = async () => ({ request: async () => ({ data: [] }) });
  },
}));

import { PATCH, POST } from "./route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const repositoryId = "11111111-1111-4111-8111-111111111111";

const repositories = ["ready", "archived", "missing"] as const;
const installations = ["connected", "missing"] as const;
/** The last two are deletions that begin between the check and the write. */
const workspaces = ["ready", "deleting", "deleted", "deletes first", "vanishes first"] as const;
type State = {
  installation: (typeof installations)[number];
  repository: (typeof repositories)[number];
  workspace: (typeof workspaces)[number];
};
const states: State[] = repositories.flatMap((repository) =>
  installations.flatMap((installation) =>
    workspaces.map((workspace) => ({ installation, repository, workspace })),
  ),
);

function database({ installation, repository, workspace }: State) {
  const rows: Record<string, unknown> = {
    github_installations: installation === "connected" ? { installation_id: 21 } : null,
    github_repositories:
      repository === "missing"
        ? null
        : {
            default_branch: "main",
            full_name: "acme/app",
            github_installation_id: "installation-1",
            id: repositoryId,
            is_archived: repository === "archived",
            name: "app",
            repo_id: 42,
            workspace_id: workspaceId,
          },
    repository_onboarding_status: null,
    workspaces:
      workspace === "deleted"
        ? null
        : { deletion_requested_at: workspace === "deleting" ? "2026-12-01T00:00:00Z" : null },
  };
  const refusal =
    workspace === "deletes first"
      ? { code: "P0010", message: "Workspace is being deleted." }
      : workspace === "vanishes first"
        ? { code: "23503", message: "Workspace not found." }
        : null;
  return {
    from(table: string) {
      const query = {
        eq: () => query,
        maybeSingle: async () => ({ data: rows[table], error: null }),
        select: () => query,
        single: async () =>
          refusal
            ? { data: null, error: refusal }
            : { data: { github_repository_id: repositoryId, status: "conflict" }, error: null },
        upsert: () => query,
      };
      return query;
    },
  };
}

function expectedStatus({ installation, repository, workspace }: State) {
  if (repository === "missing") return 404;
  if (repository === "archived") return 400;
  if (installation === "missing") return 409;
  return workspace === "ready" ? 200 : 409;
}

beforeEach(() => {
  mocked.access.mockResolvedValue({ context: { workspace: { id: workspaceId } }, ok: true });
});

describe("repository setup", () => {
  // Fix: 50b65470 (#929)
  it("explains every known setup problem with the same client error, whether setup is started or marked ready", async () => {
    const context = { params: Promise.resolve({ repositoryId, workspaceId }) };
    const send = async (method: "PATCH" | "POST") => {
      const request = new Request("http://localhost/onboarding", {
        body: JSON.stringify({ action: "mark_ready" }),
        method,
      });
      try {
        const response = await (method === "POST" ? POST : PATCH)(request, context);
        const body = (await response.json()) as { error?: string };
        return { error: body.error, status: response.status };
      } catch (error) {
        // Next.js answers an error the handler does not catch with a bare 500.
        return { error: `uncaught: ${String(error)}`, status: 500 };
      }
    };
    const wrong: unknown[] = [];
    for (const state of states) {
      mocked.admin.mockReturnValue(database(state));
      const [started, marked] = [await send("POST"), await send("PATCH")];
      const status = expectedStatus(state);
      const explained = status === 200 ? started.error === undefined : Boolean(started.error);
      if (
        started.status !== status ||
        marked.status !== status ||
        started.error !== marked.error ||
        !explained
      ) {
        wrong.push({ expected: status, marked, started, state });
      }
    }
    expect(wrong, JSON.stringify(wrong.slice(0, 5), null, 1)).toEqual([]);
  });
});

import fc from "fast-check";
import { expect, it, vi } from "vitest";

import { postgrestClient, type PostgrestRow } from "../../../test/support/postgrest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  granted: [] as { id: number }[],
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/features/github/config", () => ({ resolveGitHubAppConfig: () => ({}) }));
vi.mock("@octokit/app", () => ({
  App: class {
    getInstallationOctokit = async () => ({
      request: async (_route: string, { page, per_page }: { page: number; per_page: number }) => ({
        data: { repositories: mocked.granted.slice((page - 1) * per_page, page * per_page) },
      }),
    });
  },
}));

import { syncGitHubRepositoriesForWorkspace } from "./service";

const workspaceId = "workspace-1";
const installation = {
  app_id: 1,
  id: "installation-row",
  installation_id: 42,
  installation_url: "https://github.com/settings/installations/42",
  permissions: {},
  suspended: false,
  target_name: "acme",
  target_type: "Organization",
  updated_at: "2026-10-01T00:00:00Z",
  workspace_id: workspaceId,
};
/** GitHub's repository IDs are nine or ten digits long. */
const repoId = (index: number) => 1_000_000_000 + index;
const fullName = (index: number) => `acme/repository-${String(index).padStart(5, "0")}`;
const granted = (index: number) => ({
  archived: false,
  full_name: fullName(index),
  html_url: `https://github.com/${fullName(index)}`,
  id: repoId(index),
  name: `repository-${index}`,
  private: true,
});
const stored = (index: number): PostgrestRow => ({
  default_branch: "main",
  default_programming_language: null,
  description: null,
  full_name: fullName(index),
  github_installation_id: installation.id,
  html_url: `https://github.com/${fullName(index)}`,
  id: `row-${index}`,
  is_archived: false,
  name: `repository-${index}`,
  private: true,
  repo_id: repoId(index),
  workspace_id: workspaceId,
});
const range = (count: number) => Array.from({ length: count }, (_, index) => index);

it("a sync leaves exactly the repositories GitHub still grants, however many were stored or removed", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(fc.nat(150), fc.constantFrom(700, 900)),
      fc.oneof(fc.nat(150), fc.constant(900)),
      fc.nat(120),
      async (before, removed, added) => {
        const kept = range(before).slice(0, Math.max(0, before - removed));
        const expected = [...kept, ...range(added).map((index) => before + index)];
        mocked.granted = expected.map(granted);
        const tables = {
          github_installations: [installation],
          github_repositories: range(before).map(stored),
        };
        mocked.createSupabaseAdminClient.mockReturnValue(postgrestClient(tables));

        const result = await syncGitHubRepositoriesForWorkspace(
          { installationId: installation.installation_id, workspaceId },
          {},
        );

        const names = expected.map(fullName);
        expect(tables.github_repositories.map((row) => row.full_name).sort()).toEqual(names);
        expect(result.repositories.map((repository) => repository.fullName)).toEqual(names);
      },
    ),
    {
      examples: [[900, 900, 0]],
      numRuns: 12,
    },
  );
});

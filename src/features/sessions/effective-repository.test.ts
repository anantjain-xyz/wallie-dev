import { describe, expect, it, vi } from "vitest";

import { resolveEffectiveSessionRepository } from "./effective-repository";

const FACTORY_ID = "factory-1";
const WORKSPACE_ID = "ws-1";
const SESSION_ID = "sess-1";

type Repo = {
  default_branch: string | null;
  factory_id: string;
  full_name: string;
  github_installation_id: string;
  html_url: string;
  id: string;
  is_archived: boolean;
  workspace_id: string;
};

function repo(id: string, fullName: string, overrides: Partial<Repo> = {}): Repo {
  return {
    default_branch: "main",
    factory_id: FACTORY_ID,
    full_name: fullName,
    github_installation_id: "ghi-1",
    html_url: `https://github.com/${fullName}`,
    id,
    is_archived: false,
    workspace_id: WORKSPACE_ID,
    ...overrides,
  };
}

/** Only answers reads of repositories, so a fallback to another source of the choice throws. */
function buildSupabaseMock(repositories: Repo[], error: unknown = null) {
  return {
    from(table: string) {
      if (table !== "github_repositories") throw new Error(`unexpected table ${table}`);
      return {
        select: () => {
          const filters = new Map<string, unknown>();
          const builder = {
            eq: (column: string, value: unknown) => {
              filters.set(column, value);
              return builder;
            },
            maybeSingle: async () => ({
              data:
                repositories.find(
                  (candidate) =>
                    candidate.id === filters.get("id") &&
                    candidate.workspace_id === filters.get("workspace_id") &&
                    candidate.factory_id === filters.get("factory_id"),
                ) ?? null,
              error,
            }),
          };
          return builder;
        },
      };
    },
  };
}

describe("resolveEffectiveSessionRepository", () => {
  it("keeps a text-only session on its job's pinned repository despite newer PR and workspace defaults", async () => {
    const supabase = buildSupabaseMock([
      repo("repo-new-primary", "acme/new-primary"),
      repo("repo-job", "acme/reviewed", { default_branch: "release" }),
    ]);
    const from = vi.spyOn(supabase, "from");

    const resolution = await resolveEffectiveSessionRepository({
      factoryId: FACTORY_ID,
      sessionId: SESSION_ID,
      supabase: supabase as never,
      workspaceId: WORKSPACE_ID,
      pinnedRepositoryId: "repo-job",
    });

    expect(resolution).toMatchObject({
      repositoryId: "repo-job",
      repository: {
        id: "repo-job",
        fullName: "acme/reviewed",
        defaultBranch: "release",
        isArchived: false,
      },
    });
    expect(from.mock.calls).toEqual([["github_repositories"]]);
  });

  it("propagates a pinned repository lookup failure without trying workspace defaults", async () => {
    const error = { message: "Pinned repository lookup failed", code: "DB_UNAVAILABLE" };
    const supabase = buildSupabaseMock([repo("repo-primary", "acme/primary")], error);
    const from = vi.spyOn(supabase, "from");

    await expect(
      resolveEffectiveSessionRepository({
        factoryId: FACTORY_ID,
        sessionId: SESSION_ID,
        supabase: supabase as never,
        workspaceId: WORKSPACE_ID,
        pinnedRepositoryId: "repo-job",
      }),
    ).rejects.toBe(error);
    expect(from.mock.calls).toEqual([["github_repositories"]]);
  });
});

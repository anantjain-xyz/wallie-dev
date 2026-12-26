import { describe, expect, it, vi } from "vitest";

import { resolveEffectiveSessionRepository } from "./effective-repository";

const FACTORY_ID = "factory-1";
const WORKSPACE_ID = "ws-1";
const SESSION_ID = "sess-1";

type Repo = {
  default_branch: string | null;
  default_programming_language: string | null;
  factory_id: string;
  full_name: string;
  github_installation_id: string;
  html_url: string;
  id: string;
  is_archived: boolean;
  private: boolean;
  workspace_id: string;
};

function repo(id: string, fullName: string, overrides: Partial<Repo> = {}): Repo {
  return {
    default_branch: "main",
    default_programming_language: "TypeScript",
    factory_id: FACTORY_ID,
    full_name: fullName,
    github_installation_id: "ghi-1",
    html_url: `https://github.com/${fullName}`,
    id,
    is_archived: false,
    private: false,
    workspace_id: WORKSPACE_ID,
    ...overrides,
  };
}

function buildSupabaseMock(input: {
  onboardingRepositoryId?: string | null;
  primaryRepositoryId?: string | null;
  pullRequestRepositoryId?: string | null;
  repositories?: Repo[];
  repositoryError?: { message: string; code?: string };
  sessionRepositoryId?: string | null;
}) {
  const repositories = input.repositories ?? [];

  return {
    from(table: string) {
      if (table === "sessions") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: input.sessionRepositoryId
                    ? { github_repository_id: input.sessionRepositoryId }
                    : null,
                  error: null,
                }),
              }),
            }),
          }),
        };
      }

      if (table === "session_pull_requests") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({
                      data: input.pullRequestRepositoryId
                        ? { github_repository_id: input.pullRequestRepositoryId }
                        : null,
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }

      if (table === "workspace_repository_profiles") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: input.primaryRepositoryId
                    ? { github_repository_id: input.primaryRepositoryId }
                    : null,
                  error: null,
                }),
              }),
            }),
          }),
        };
      }

      if (table === "workspace_onboarding") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: input.onboardingRepositoryId
                  ? { selected_github_repository_id: input.onboardingRepositoryId }
                  : null,
                error: null,
              }),
            }),
          }),
        };
      }

      if (table === "github_repositories") {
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
                error: input.repositoryError ?? null,
              }),
            };

            return builder;
          },
        };
      }

      throw new Error(`unexpected table ${table}`);
    },
  };
}

describe("resolveEffectiveSessionRepository", () => {
  it("keeps a text-only session on its job's pinned repository despite newer PR and workspace defaults", async () => {
    const supabase = buildSupabaseMock({
      primaryRepositoryId: "repo-new-primary",
      pullRequestRepositoryId: "repo-new-pr",
      onboardingRepositoryId: "repo-onboarding",
      repositories: [
        repo("repo-job", "acme/reviewed", { default_branch: "release", private: true }),
        repo("repo-new-primary", "acme/new-primary"),
        repo("repo-new-pr", "acme/new-pr"),
        repo("repo-onboarding", "acme/onboarding"),
      ],
    });
    const from = vi.spyOn(supabase, "from");

    const resolution = await resolveEffectiveSessionRepository({
      factoryId: FACTORY_ID,
      sessionId: SESSION_ID,
      supabase: supabase as never,
      workspaceId: WORKSPACE_ID,
      pinnedRepositoryId: "repo-job",
    });

    expect(resolution).toMatchObject({
      source: "job_git_input",
      repositoryId: "repo-job",
      repository: {
        id: "repo-job",
        fullName: "acme/reviewed",
        defaultBranch: "release",
        isPrivate: true,
        isArchived: false,
      },
    });
    expect(from.mock.calls).toEqual([["github_repositories"]]);
  });

  it("propagates a pinned repository lookup failure without trying workspace defaults", async () => {
    const error = { message: "Pinned repository lookup failed", code: "DB_UNAVAILABLE" };
    const supabase = buildSupabaseMock({
      repositoryError: error,
      primaryRepositoryId: "repo-primary",
      repositories: [repo("repo-primary", "acme/primary")],
    });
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

  it.each([{ factory_id: "factory-2" }, { workspace_id: "ws-2" }])(
    "omits out-of-scope fallback metadata for %o",
    async (repoScope) => {
      const resolution = await resolveEffectiveSessionRepository({
        factoryId: FACTORY_ID,
        sessionId: SESSION_ID,
        supabase: buildSupabaseMock({
          primaryRepositoryId: "repo-other",
          repositories: [repo("repo-other", "acme/other", repoScope)],
        }) as never,
        workspaceId: WORKSPACE_ID,
      });

      expect(resolution).toEqual({ repository: null, repositoryId: null, source: null });
    },
  );
});

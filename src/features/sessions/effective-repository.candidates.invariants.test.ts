import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { InMemoryDatabase, type Row } from "@/lib/pipeline/processor-world.fixtures";

import { resolveEffectiveSessionRepository } from "./effective-repository";

const own = { workspace_id: "workspace" };

/** What a source points to: nothing, a repository the session has, or one it does not have. */
type Candidate =
  | "none"
  | "unset"
  | "usable"
  | "archived"
  | "deleted"
  | "other workspace"
  | "other factory";
const candidate = fc.oneof(
  { arbitrary: fc.constantFrom<Candidate>("none", "unset"), weight: 2 },
  { arbitrary: fc.constantFrom<Candidate>("usable", "usable", "archived"), weight: 2 },
  {
    arbitrary: fc.constantFrom<Candidate>("deleted", "other workspace", "other factory"),
    weight: 1,
  },
);
const sources = [
  "session",
  "session_pull_request",
  "workspace_primary_profile",
  "workspace_onboarding",
];
const world = fc.record({
  candidates: fc.tuple(candidate, candidate, candidate, candidate),
  /** Whether an older pull request of the session names yet another repository. */
  olderPullRequest: fc.boolean(),
  /** Names of repositories in the same factory that no source points to. */
  unrelated: fc.array(fc.stringMatching(/^acme\/[a-z]{1,6}$/), { maxLength: 4 }),
});

type World = typeof world extends fc.Arbitrary<infer Value> ? Value : never;

function repository(id: string, fullName: string, scope: Partial<Row> = {}): Row {
  return {
    ...own,
    default_branch: "main",
    default_programming_language: null,
    factory_id: "factory",
    full_name: fullName,
    github_installation_id: "installation",
    github_installations: { ...own, suspended: false },
    html_url: `https://github.com/${fullName}`,
    id,
    is_archived: false,
    private: true,
    ...scope,
  };
}

function database({ candidates, olderPullRequest, unrelated }: World, extra: Row[] = []) {
  const [session, pullRequest, profile, onboarding] = candidates.map((kind, index) =>
    kind === "none"
      ? []
      : [{ ...own, github_repository_id: kind === "unset" ? null : sources[index] }],
  );
  const named = candidates.flatMap((kind, index): Row[] => {
    if (kind === "none" || kind === "unset" || kind === "deleted") return [];
    return [
      repository(sources[index], `acme/${sources[index]}`, {
        ...(kind === "other workspace" ? { workspace_id: "other" } : {}),
        ...(kind === "other factory" ? { factory_id: "other" } : {}),
        is_archived: kind === "archived",
      }),
    ];
  });
  return new InMemoryDatabase({
    // Unrelated repositories come first, as the alphabetically first one did.
    github_repositories: [
      ...unrelated.map((name, index) => repository(`unrelated-${index}`, name)),
      repository("older", "acme/older"),
      ...named,
      ...extra,
    ],
    session_pull_requests: pullRequest.flatMap((row) => [
      ...(olderPullRequest
        ? [
            {
              ...own,
              created_at: "2026-01-01",
              github_repository_id: "older",
              session_id: "session",
            },
          ]
        : []),
      { ...row, created_at: "2026-02-01", session_id: "session" },
    ]),
    sessions: session.map((row) => ({ ...row, id: "session" })),
    workspace_onboarding: onboarding.map(({ github_repository_id, ...row }) => ({
      ...row,
      selected_github_repository_id: github_repository_id,
    })),
    workspace_repository_profiles: profile.map((row) => ({ ...row, is_primary: true })),
  }).client;
}
const request = { factoryId: "factory", sessionId: "session", workspaceId: "workspace" };

describe("resolveEffectiveSessionRepository", () => {
  // Fix: 06722b25 (#122)
  it("uses the first repository that exists in the session's workspace and factory among those named by the session, its latest pull request, the primary profile and onboarding, in that order, and none otherwise, whatever other repositories exist", async () => {
    await fc.assert(
      fc.asyncProperty(world, async (state) => {
        const { repositoryId, repository, source } = await resolveEffectiveSessionRepository({
          ...request,
          supabase: database(state),
        });
        const first =
          sources[state.candidates.findIndex((kind) => kind === "usable" || kind === "archived")] ??
          null;
        expect({ loaded: repository?.id ?? null, repositoryId, source }).toEqual({
          loaded: first,
          repositoryId: first,
          source: first,
        });
      }),
      { numRuns: 300 },
    );
  });

  // Fix: dd976473 (#577)
  it("uses the repository a job was queued with, whatever the session, pull request, profile and onboarding name now", async () => {
    await fc.assert(
      fc.asyncProperty(world, fc.boolean(), async (state, connected) => {
        const resolved = await resolveEffectiveSessionRepository({
          ...request,
          pinnedRepositoryId: "pinned",
          supabase: database(state, connected ? [repository("pinned", "acme/pinned")] : []),
        });
        expect(resolved.repositoryId).toBe("pinned");
        expect(resolved.repository?.id).toBe(connected ? "pinned" : undefined);
      }),
      { numRuns: 200 },
    );
  });
});

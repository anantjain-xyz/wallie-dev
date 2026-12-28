import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { processPipelineJob } from "./processor";
import { INPUT_SHA, PipelineWorld } from "./processor-world.fixtures";

const current = vi.hoisted(() => ({
  sandboxes: [] as string[],
  tokens: [] as string[],
  world: undefined as unknown,
}));

vi.mock("@/lib/agent-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-runner")>()),
  createAgentRunner: () => (current.world as PipelineWorld).createRunner(),
}));
vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: async ({ repoFullName }: { repoFullName: string }) => {
    current.sandboxes.push(repoFullName);
    throw new Error("No capacity");
  },
  resolveSandboxImplementation: () => "vercel",
  stopSandboxById: async () => false,
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: async () => ({
    connection: { credentials: {}, provider: "vercel", revision: "revision-1" },
    provider: "vercel",
  }),
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  assertCurrentSandboxCapabilityCheck: async () => undefined,
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async ({ repositoryFullName }: { repositoryFullName: string }) => {
    current.tokens.push(repositoryFullName);
    return "synthetic-token";
  },
}));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

/** The fixture's repository is the pinned one; another connected repository stands beside it. */
const PINNED = { full_name: "acme/widgets", id: "repo-1" };
const OTHER = { full_name: "acme/api", id: "repo-2" };
/** What the job recorded: the pinned repository's name now, or the one it had before a rename. */
const recordedNames = fc.constantFrom(PINNED.full_name, "acme/widgets-before-rename");
const names = fc.constantFrom(null, PINNED.id, OTHER.id);
const linked = fc.constantFrom(PINNED.id, OTHER.id);

describe("a job with a recorded Git input, in a session without a pinned factory definition", () => {
  // Fix: dd976473 (#577)
  it("asks for a token and a sandbox only for the recorded repository, whatever it was called then and the session, pull request, profile and onboarding name now", async () => {
    await fc.assert(
      fc.asyncProperty(
        names,
        names,
        names,
        names,
        fc.constantFrom("connected", "connected", "suspended", "archived"),
        recordedNames,
        async (session, pullRequest, profile, onboarding, connection, recordedName) => {
          const world = new PipelineWorld();
          current.world = world;
          current.sandboxes.length = 0;
          current.tokens.length = 0;
          const { tables } = world.database;
          const scope = { workspace_id: "ws-1" };
          const [pinned] = tables.github_repositories;
          tables.github_repositories.push({ ...pinned, ...OTHER });
          if (connection === "suspended")
            pinned.github_installations = { ...scope, suspended: true };
          pinned.is_archived = connection === "archived";
          world.session.github_repository_id = session;
          tables.session_pull_requests = [
            { ...scope, github_repository_id: pullRequest, session_id: "sess-1" },
          ];
          tables.workspace_repository_profiles = [
            {
              ...scope,
              env_key_suggestions: [],
              github_repository_id: profile,
              is_primary: true,
              setup_notes: "",
            },
          ];
          tables.workspace_onboarding = [{ ...scope, selected_github_repository_id: onboarding }];
          tables.session_job_git_inputs = [
            {
              ...scope,
              base_branch: "trunk",
              input_ref: null,
              input_sha: INPUT_SHA,
              job_id: world.job.id,
              repository_full_name: recordedName,
              repository_id: PINNED.id,
              session_id: "sess-1",
            },
          ];
          await processPipelineJob({ admin: world.database.client, job: world.job });
          // A session moved to another repository, or a lost connection, stops the job instead.
          const runs = connection === "connected" && session !== OTHER.id;
          const asked = runs ? [PINNED.full_name] : [];
          expect({ sandboxes: current.sandboxes, tokens: current.tokens }).toEqual({
            sandboxes: asked,
            tokens: asked,
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("a session without a repository and without a pinned factory definition", () => {
  it("never asks for a token or a sandbox, whatever repositories its workspace has linked since", async () => {
    await fc.assert(
      fc.asyncProperty(names, linked, async (profile, onboarding) => {
        const world = new PipelineWorld();
        current.world = world;
        current.sandboxes.length = 0;
        current.tokens.length = 0;
        const { tables } = world.database;
        const scope = { workspace_id: "ws-1" };
        tables.github_repositories.push({ ...tables.github_repositories[0], ...OTHER });
        world.session.github_repository_id = null;
        tables.workspace_repository_profiles = [
          {
            ...scope,
            env_key_suggestions: [],
            github_repository_id: profile,
            is_primary: true,
            setup_notes: "",
          },
        ];
        tables.workspace_onboarding = [{ ...scope, selected_github_repository_id: onboarding }];
        await processPipelineJob({ admin: world.database.client, job: world.job });
        expect({ sandboxes: current.sandboxes, tokens: current.tokens }).toEqual({
          sandboxes: [],
          tokens: [],
        });
        expect(world.job.last_error).toBe(
          "Session has no GitHub repository. Start a new session with one.",
        );
      }),
      { numRuns: 20 },
    );
  });
});

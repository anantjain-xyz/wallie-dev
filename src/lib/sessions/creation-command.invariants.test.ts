import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";

const mocked = vi.hoisted(() => ({
  createSessionWithFirstJob: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  loadActiveFactoryExecution: vi.fn(),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/factory-definitions/runtime-definition", () => ({
  loadActiveFactoryExecution: mocked.loadActiveFactoryExecution,
}));
vi.mock("@/lib/sessions/browser-factory", () => ({
  loadBrowserSessionFactories: async () => [
    { id: "factory", isDefault: true, name: "Default", status: "active" },
  ],
}));
vi.mock("@/lib/wallie/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/wallie/service")>()),
  assertSessionFactoryCredentialReady: async () => undefined,
  assertSessionFirstRunReady: () => ({ model: "gpt-5.5", provider: "codex" }),
  assertSessionSandboxCapabilityReady: async () => undefined,
  createSessionWithFirstJob: mocked.createSessionWithFirstJob,
  loadSessionFirstRunPrerequisites: async () => ({ vercelSandboxConnection: null }),
}));

import { createSessionCommand } from "./creation-command";

const REPOSITORY_ID = "00000000-0000-4000-8000-000000000006";
const bools = [true, false];
const states = bools.flatMap((ownWorkspace) =>
  bools.flatMap((ownFactory) =>
    bools.flatMap((archived) =>
      bools.flatMap((suspended) =>
        bools.flatMap((ownInstallation) =>
          bools.map((published) => ({
            archived,
            ownFactory,
            ownInstallation,
            ownWorkspace,
            published,
            suspended,
          })),
        ),
      ),
    ),
  ),
);

/** PostgREST over one repository and a finished workspace setup. */
function database(state: (typeof states)[number]) {
  const values = new Map<string, unknown>([
    ["id", REPOSITORY_ID],
    ["workspace_id", state.ownWorkspace ? "workspace" : "other"],
    ["factory_id", state.ownFactory ? "factory" : "other"],
    ["is_archived", state.archived],
    ["github_installations.workspace_id", state.ownInstallation ? "workspace" : "other"],
    ["github_installations.suspended", state.suspended],
  ]);
  return createClient<Database>("http://localhost:9999", "test-key", {
    global: {
      fetch: async (request: string | URL | Request) => {
        const url = new URL(request instanceof Request ? request.url : request);
        if (url.pathname.endsWith("/workspace_onboarding")) {
          return Response.json([{ selected_github_repository_id: null, status: "completed" }]);
        }
        expect(url.pathname).toBe("/rest/v1/github_repositories");
        const joined = url.searchParams.get("select")?.includes("github_installations!inner");
        const matches = [...url.searchParams].every(
          ([key, filter]) =>
            key === "select" ||
            (key.startsWith("github_installations.") && !joined) ||
            filter === `eq.${String(values.get(key))}`,
        );
        return Response.json(
          matches
            ? [{ id: REPOSITORY_ID, full_name: "acme/app", is_archived: state.archived }]
            : [],
        );
      },
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.createSessionWithFirstJob.mockResolvedValue({ sessionId: "session" });
});

// Fix: 45e0bb8d (#663)
it("creates a session only on an unarchived repository of its workspace and factory whose installation is not suspended", async () => {
  for (const state of states) {
    const admin = database(state);
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.createSessionWithFirstJob.mockClear();
    mocked.loadActiveFactoryExecution.mockResolvedValue(
      state.published
        ? {
            canonicalDigest: "digest",
            factoryId: "factory",
            repositoryId: REPOSITORY_ID,
            stages: [],
          }
        : null,
    );
    const result = await createSessionCommand({
      actor: {
        member: { id: "member", is_active: true, kind: "human", role: "member" },
        workspaceId: "workspace",
      },
      payload: {
        githubRepositoryId: REPOSITORY_ID,
        promptMd: "Build it",
        title: "Build it",
      },
      reader: admin,
    });
    const usable =
      state.ownWorkspace &&
      state.ownFactory &&
      state.ownInstallation &&
      !state.archived &&
      !state.suspended;
    const created = mocked.createSessionWithFirstJob.mock.calls.map(
      ([input]: { githubRepositoryId: string | null }[]) => input?.githubRepositoryId,
    );
    expect({ created, ok: result.ok }, JSON.stringify(state)).toEqual({
      created: usable ? [REPOSITORY_ID] : [],
      ok: usable,
    });
  }
});

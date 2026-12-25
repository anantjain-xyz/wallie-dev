import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import {
  SANDBOX_PROVIDER_IDS,
  type CreateSessionSandboxInput,
  type SandboxConnection,
  type SandboxProvider,
} from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

import { completeSandboxCapabilityCheck } from "./server";

type Row = Record<string, unknown>;

const edge = vi.hoisted(() => ({
  connection: undefined as unknown,
  createSandbox: undefined as unknown,
}));

vi.mock("@octokit/app", () => ({
  App: class {
    octokit = { request: async () => ({ data: { token: "synthetic-token" } }) };
  },
}));
vi.mock("@/features/github/config", () => ({
  resolveGitHubAppConfig: () => ({ appId: "1", privateKey: "key" }),
}));
vi.mock("@/lib/agent-runner", () => ({
  loadWorkspaceAgentConfig: async () => ({ model: "gpt-5.5", provider: "codex" }),
}));
vi.mock("@/lib/codex/tokens", () => ({ getCodexCredentialForUser: async () => ({}) }));
vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: (request: CreateSessionSandboxInput) =>
    (edge.createSandbox as (request: CreateSessionSandboxInput) => Promise<never>)(request),
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: async () => ({
    connection: edge.connection,
    provider: (edge.connection as SandboxConnection).provider,
  }),
}));

const CONNECTIONS = {
  daytona: { credentials: { apiKey: "daytona-key" }, provider: "daytona", revision: "daytona-1" },
  e2b: { credentials: { apiKey: "e2b-key" }, provider: "e2b", revision: "e2b-1" },
  vercel: {
    credentials: { projectId: "prj_1", teamId: "team_1", token: "vercel-token" },
    provider: "vercel",
    revision: "vercel-1",
  },
} satisfies { [Provider in SandboxProvider]: Extract<SandboxConnection, { provider: Provider }> };

const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Applies updates to the one check row, each after `writeTurns` turns. */
function database(check: Row, writeTurns: number) {
  return {
    from: (table: string) => {
      let patch: Row = {};
      const run = async () => {
        if (table === "github_installations") return { data: { installation_id: 42 }, error: null };
        for (let i = 0; i < writeTurns; i += 1) await turn();
        Object.assign(check, patch);
        return { data: { ...check }, error: null };
      };
      const query = {
        eq: () => query,
        is: () => query,
        maybeSingle: run,
        select: () => query,
        single: run,
        update: (row: Row) => ((patch = row), query),
      };
      return query;
    },
    rpc: async () => ({ data: "operation-1", error: null }),
  } as unknown as SupabaseClient<Database>;
}

describe("the sandbox of a capability check", () => {
  // Fix: 422f5a04 (#178)
  it("is named on the check row with its provider and connection before setup starts, for every hosted provider", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...SANDBOX_PROVIDER_IDS),
        fc.uuid(),
        fc.nat({ max: 3 }),
        async (provider, sandboxId, writeTurns) => {
          const connection = CONNECTIONS[provider];
          const check: Row = { id: "check-1", sandbox_id: null, status: "running" };
          const ownersAtSetup: Row[] = [];
          edge.connection = connection;
          edge.createSandbox = async (request: CreateSessionSandboxInput) => {
            await request.onSandboxCreated?.({ provider, sandboxId });
            // What a server that dies during clone or install leaves behind.
            ownersAtSetup.push({ ...check });
            throw new Error("The server died during setup");
          };

          await completeSandboxCapabilityCheck({
            admin: database(check, writeTurns),
            checkId: "check-1",
            repository: {
              default_branch: "main",
              full_name: "acme/app",
              github_installation_id: "installation",
              id: "repository",
              workspace_id: "workspace",
            },
            userId: "user",
            workspaceId: "workspace",
          });

          const vercel = provider === "vercel" ? CONNECTIONS.vercel.credentials : null;
          expect(ownersAtSetup).toEqual([
            expect.objectContaining({
              sandbox_connection_revision: connection.revision,
              sandbox_id: sandboxId,
              sandbox_provider: provider,
              sandbox_vercel_project_id: vercel?.projectId ?? null,
              sandbox_vercel_team_id: vercel?.teamId ?? null,
            }),
          ]);
        },
      ),
      { numRuns: 40 },
    );
  });
});

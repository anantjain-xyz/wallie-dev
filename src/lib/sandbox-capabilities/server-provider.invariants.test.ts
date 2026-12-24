import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SANDBOX_PROVIDER_IDS,
  type CreateSessionSandboxInput,
  type SandboxConnection,
  type SandboxProvider,
} from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

import { completeSandboxCapabilityCheck } from "./server";

type Row = Record<string, unknown>;

/** The provider SDK drivers and the credentials around them are the I/O edge. */
const edge = vi.hoisted(() => {
  const created: { connection: unknown; driver: string }[] = [];
  const driver = (name: string) => ({
    create: async (input: CreateSessionSandboxInput, connection: unknown) => {
      created.push({ connection, driver: name });
      await input.onSandboxCreated?.({ provider: name as SandboxProvider, sandboxId: `${name}-1` });
      throw new Error("The check row refused the sandbox.");
    },
  });
  return { connection: undefined as unknown, created, driver };
});
vi.mock("@/lib/sandbox/vercel", () => ({ vercelSandboxDriver: edge.driver("vercel") }));
vi.mock("@/lib/sandbox/e2b", () => ({ e2bSandboxDriver: edge.driver("e2b") }));
vi.mock("@/lib/sandbox/daytona", () => ({ daytonaSandboxDriver: edge.driver("daytona") }));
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

/** Keeps the sandbox ids written to the check, and refuses them so that no probe starts. */
function database(named: unknown[]) {
  return {
    from: (table: string) => {
      let patch: Row = {};
      const run = async () => {
        if (table === "github_installations") return { data: { installation_id: 42 }, error: null };
        if (!("sandbox_id" in patch)) return { data: { id: "check-1", ...patch }, error: null };
        named.push(patch.sandbox_id);
        return { data: null, error: new Error("The check row refused the sandbox.") };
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

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the provider of a capability check", () => {
  // Fix: f163957d (#119)
  it.each(
    [undefined, "", "fake", ...SANDBOX_PROVIDER_IDS, "unknown"].flatMap((implementation) =>
      SANDBOX_PROVIDER_IDS.map((provider) => ({ implementation, provider })),
    ),
  )(
    "is the $provider workspace connection when WALLIE_SANDBOX_IMPL is $implementation",
    async ({ implementation, provider }) => {
      vi.stubEnv("WALLIE_SANDBOX_IMPL", implementation);
      edge.connection = CONNECTIONS[provider];
      edge.created.length = 0;
      const named: unknown[] = [];

      await completeSandboxCapabilityCheck({
        admin: database(named),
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

      expect(named).toEqual([`${provider}-1`]);
      expect(edge.created).toEqual([{ connection: CONNECTIONS[provider], driver: provider }]);
    },
  );
});

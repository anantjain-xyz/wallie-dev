import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SANDBOX_PROVIDER_IDS, type SandboxProvider } from "@/lib/sandbox/types";
import { encryptSecretValue } from "@/lib/secrets/crypto";

type Row = Record<string, unknown>;

const edge = vi.hoisted(() => ({ admin: undefined as unknown }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => edge.admin }));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: async () => ({
    context: { currentMember: { id: "member-1" }, workspace: { id: "workspace-1" } },
    ok: true,
  }),
}));
/** Every provider accepts the submitted credentials and runs nothing for the old ones. */
const driver = vi.hoisted(() => ({
  listRunning: async () => [],
  validate: async () => ({ ok: true }),
}));
vi.mock("@/lib/sandbox/vercel", () => ({ vercelSandboxDriver: driver }));
vi.mock("@/lib/sandbox/e2b", () => ({ e2bSandboxDriver: driver }));
vi.mock("@/lib/sandbox/daytona", () => ({ daytonaSandboxDriver: driver }));
vi.mock("@/lib/vercel-sandbox/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/vercel-sandbox/server")>()),
  validateVercelSandboxCredentialsUnbounded: async () => ({ ok: true, projectName: "Project" }),
}));
vi.mock("@/lib/sandbox-connections/cleanup-receipts", () => ({
  confirmConnectionSandboxCleanup: async () => undefined,
}));

import { PUT } from "./route";

const TABLES: Record<SandboxProvider, string> = {
  daytona: "workspace_daytona_sandbox_connections",
  e2b: "workspace_e2b_sandbox_connections",
  vercel: "workspace_vercel_sandbox_connections",
};
const BODIES: Record<SandboxProvider, Row> = {
  daytona: { apiKey: "new-daytona-key" },
  e2b: { apiKey: "new-e2b-key" },
  vercel: { projectId: "prj_new", teamId: "team_new", token: "new-vercel-token" },
};

/** A stored connection with the columns of all three connection tables. */
const stored = (status: string): Row => ({
  api_key_preview: "...abcdef",
  api_url: "https://app.daytona.io/api",
  connection_revision: "revision-1",
  created_by_member_id: "member-1",
  encrypted_api_key: encryptSecretValue("old-key"),
  encrypted_token: encryptSecretValue("old-token"),
  last_validated_at: "2026-06-01T12:00:00Z",
  last_validation_error: null,
  project_id: "prj_old",
  project_name: "Project",
  status,
  target: null,
  team_id: "team_old",
  template: null,
  token_preview: "...abcdef",
  updated_at: "2026-06-01T12:00:00Z",
  workspace_id: "workspace-1",
});

type Interference = "active" | "none" | "stale";

/** One workspace's rows, and the two functions that guard its sandbox settings. */
function database(
  connections: Record<SandboxProvider, string | null>,
  active: SandboxProvider,
  interference: Interference,
) {
  const tables: Record<string, Row[]> = {
    agent_runs: [],
    workspace_sandbox_connection_mutations: [],
    workspace_sandbox_settings: [
      { active_provider: active, revision: 1, updated_at: null, workspace_id: "workspace-1" },
    ],
  };
  for (const provider of SANDBOX_PROVIDER_IDS) {
    const status = connections[provider];
    tables[TABLES[provider]] = status ? [stored(status)] : [];
  }
  const settings = tables.workspace_sandbox_settings[0];
  const functions: Record<string, (args: Row) => string> = {
    begin_sandbox_connection_mutation: (args) => {
      tables.workspace_sandbox_connection_mutations.push({
        lock_id: "lock-1",
        provider: args.target_provider,
        workspace_id: args.target_workspace_id,
      });
      return "lock-1";
    },
    set_active_sandbox_provider: (args) => {
      if (interference !== "none") return interference;
      if (tables.workspace_sandbox_connection_mutations.length) return "locked";
      if (args.expected_revision !== settings.revision) return "stale";
      const target = tables[TABLES[args.target_provider as SandboxProvider]][0];
      if (!target) return "missing";
      if (target.status !== "connected") return "invalid";
      Object.assign(settings, { active_provider: args.target_provider, revision: 2 });
      return "updated";
    },
  };
  const admin = {
    from: (table: string) => {
      const filters: ((row: Row) => boolean)[] = [];
      let action: "delete" | "read" | "upsert" = "read";
      let values: Row = {};
      const rows = () => {
        if (action === "upsert") tables[table] = [{ ...stored("connected"), ...values }];
        const matches = tables[table].filter((row) => filters.every((filter) => filter(row)));
        if (action === "delete")
          tables[table] = tables[table].filter((row) => !matches.includes(row));
        return matches;
      };
      const query = {
        delete: () => ((action = "delete"), query),
        eq: (key: string, value: unknown) => (filters.push((row) => row[key] === value), query),
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        select: () => query,
        single: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: rows(), error: null }).then(resolve),
        upsert: (row: Row) => ((action = "upsert"), (values = row), query),
      };
      return query;
    },
    rpc: async (name: string, args: Row) => ({ data: functions[name](args), error: null }),
  };
  return { admin, settings };
}

const STATUSES = [null, "connected", "error"];
const cases = STATUSES.flatMap((vercel) =>
  STATUSES.flatMap((e2b) =>
    STATUSES.flatMap((daytona) =>
      SANDBOX_PROVIDER_IDS.flatMap((active) =>
        SANDBOX_PROVIDER_IDS.flatMap((saved) =>
          (["none", "stale", "active"] as const).map((interference) => ({
            active,
            connections: { daytona, e2b, vercel },
            interference,
            saved,
          })),
        ),
      ),
    ),
  ),
);

beforeEach(() => {
  vi.stubEnv("WALLIE_ENCRYPTION_KEY", "a synthetic encryption key");
  vi.stubEnv("WALLIE_ENABLED_SANDBOX_PROVIDERS", "");
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("saving a sandbox connection", () => {
  // Fix: 83c53d0d (#1243)
  it("makes the provider the workspace default exactly when the current default has no saved connection and nothing blocks the switch", async () => {
    const wrong: unknown[] = [];
    for (const state of cases) {
      const { active, connections, interference, saved } = state;
      const { admin, settings } = database(connections, active, interference);
      edge.admin = admin;
      const response = await PUT(
        new Request("http://localhost/", { body: JSON.stringify(BODIES[saved]), method: "PUT" }),
        { params: Promise.resolve({ provider: saved, workspaceId: "workspace-1" }) },
      );
      const expected = connections[active] === null && interference === "none" ? saved : active;
      const found = settings.active_provider;
      if (response.status !== 200 || found !== expected) {
        wrong.push({ ...state, expected, found, status: response.status });
      }
    }
    expect(cases).toHaveLength(729);
    expect(wrong.slice(0, 3)).toEqual([]);
  });
});

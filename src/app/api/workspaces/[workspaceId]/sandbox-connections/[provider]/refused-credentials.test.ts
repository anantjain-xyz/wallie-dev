import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.WALLIE_ENCRYPTION_KEY = "ab".repeat(32);
});

type Provider = "daytona" | "e2b" | "vercel";
type ProviderSandbox = { id: string; name?: string; operationId?: string; state?: string };
/** The provider's side: which account a credential opens, and the sandboxes of each account. */
const remote = vi.hoisted(() => ({
  accounts: {} as Record<string, string>,
  /** A credential whose requests fail with `outageStatus`. */
  outageFor: null as string | null,
  outageStatus: 503,
  sandboxes: {} as Record<string, ProviderSandbox[]>,
  stopped: [] as string[],
}));
const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));
vi.mock("@/lib/sandbox-connections/server", async (original) => ({
  ...(await original<typeof import("@/lib/sandbox-connections/server")>()),
  validateVercelSandboxCredentials: async () => ({ ok: true, projectName: "project" }),
}));

// Only the provider SDKs are replaced: the route, adapters, lock, cleanup and save are real.
vi.mock("e2b", async (original) => {
  const { AuthenticationError, SandboxError, SandboxNotFoundError } =
    await original<typeof import("e2b")>();
  const open = (apiKey: string) => {
    if (remote.outageFor === apiKey)
      throw new SandboxError(`${remote.outageStatus}: upstream unavailable`);
    const account = remote.accounts[apiKey];
    if (!account) throw new AuthenticationError("Unauthorized, please check your credentials.");
    return (remote.sandboxes[account] ??= []);
  };
  return {
    ...(await original<typeof import("e2b")>()),
    Sandbox: {
      getInfo: async (id: string, { apiKey }: { apiKey: string }) => {
        if (!open(apiKey).some((sandbox) => sandbox.id === id)) {
          throw new SandboxNotFoundError("404");
        }
        return { sandboxId: id };
      },
      kill: async (id: string, { apiKey }: { apiKey: string }) => {
        const sandboxes = open(apiKey);
        const index = sandboxes.findIndex((sandbox) => sandbox.id === id);
        if (index < 0) return false;
        sandboxes.splice(index, 1);
        remote.stopped.push(id);
        return true;
      },
      list: ({ apiKey }: { apiKey: string }) => ({
        hasNext: true,
        async nextItems() {
          this.hasNext = false;
          return open(apiKey).map(({ id, operationId }) => ({
            metadata: { wallie_acquisition_id: operationId, wallie_workspace_id: WORKSPACE },
            sandboxId: id,
            startedAt: new Date(),
            state: "running",
          }));
        },
      }),
    },
  };
});
vi.mock("@daytona/sdk", async (original) => {
  const { DaytonaAuthenticationError, DaytonaError, DaytonaNotFoundError } =
    await original<typeof import("@daytona/sdk")>();
  return {
    DaytonaNotFoundError,
    Daytona: class {
      static createAxiosInstance() {}
      constructor(private readonly options: { apiKey: string }) {}
      private open() {
        if (remote.outageFor === this.options.apiKey)
          throw new DaytonaError("upstream unavailable", remote.outageStatus);
        const account = remote.accounts[this.options.apiKey];
        if (!account) throw new DaytonaAuthenticationError("Invalid credentials", 401);
        return (remote.sandboxes[account] ??= []);
      }
      async *list() {
        for (const { id, state = "started" } of this.open()) yield { id, state };
      }
      async get(id: string) {
        const sandbox = this.open().find((candidate) => candidate.id === id);
        if (!sandbox) throw new DaytonaNotFoundError("Sandbox not found", 404);
        return sandbox;
      }
      async delete({ id }: { id: string }) {
        const sandboxes = this.open();
        sandboxes.splice(
          sandboxes.findIndex((sandbox) => sandbox.id === id),
          1,
        );
        remote.stopped.push(id);
      }
      async [Symbol.asyncDispose]() {}
    },
  };
});
vi.mock("@vercel/sandbox", () => {
  class APIError extends Error {
    constructor(readonly response: { status: number }) {
      super(`Status code ${response.status} is not ok`);
    }
  }
  const open = (token: string) => {
    if (remote.outageFor === token) throw new APIError({ status: 503 });
    const account = remote.accounts[token];
    if (!account) throw new APIError({ status: 403 });
    return (remote.sandboxes[account] ??= []);
  };
  return {
    APIError,
    Sandbox: {
      get: async ({ name, token }: { name: string; token: string }) => {
        const sandboxes = open(token);
        const index = sandboxes.findIndex((sandbox) => sandbox.id === name);
        if (index < 0) throw new APIError({ status: 404 });
        return {
          stop: async () => {
            sandboxes.splice(index, 1);
            remote.stopped.push(name);
          },
        };
      },
      list: async ({ token }: { token: string }) => ({
        pagination: {},
        sandboxes: open(token).map(({ id, operationId }) => ({
          createdAt: Date.now(),
          name: id,
          persistent: false,
          status: "running",
          tags: { wallie_acquisition_id: operationId, wallie_workspace_id: WORKSPACE },
        })),
      }),
    },
  };
});

import { decryptSecretValue, encryptSecretValue } from "@/lib/secrets/crypto";
import { DELETE, PUT } from "./route";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const HOUR_MS = 60 * 60_000;
type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function memoryAdmin(tables: Tables) {
  const time = (value: unknown) => {
    const parsed = typeof value === "string" ? Date.parse(value) : NaN;
    return Number.isNaN(parsed) ? value : parsed;
  };
  return {
    rpc: async (name: string, args: Record<string, string>) => {
      const operation = tables.workspace_resource_operations?.find(
        (row) => row.id === args.p_operation_id,
      );
      if (name === "begin_sandbox_connection_mutation") return { data: "lock-1", error: null };
      if (name === "record_workspace_sandbox_acquisition_stop") {
        if (!operation) return { data: false, error: null };
        (tables.workspace_sandbox_cleanup_receipts ??= []).push({
          workspace_id: operation.workspace_id,
          provider: operation.provider,
          connection_revision: operation.connection_revision,
          sandbox_id: args.p_sandbox_id,
        });
        return { data: true, error: null };
      }
      if (name === "settle_factory_workflow_sandbox_acquisition")
        return { data: true, error: null };
      throw new Error(`unexpected rpc ${name}`);
    },
    from: (table: string) => {
      const filters: Array<(row: Row) => boolean> = [];
      let action: "delete" | "read" | "update" | "upsert" = "read";
      let patch: Row = {};
      // internal.preserve_deleting_workspace_credentials guards every connection table.
      const provider = /^workspace_(\w+)_sandbox_connections$/.exec(table)?.[1];
      const run = () => {
        const rows = (tables[table] ??= []);
        if (
          action !== "read" &&
          provider &&
          tables.workspace_resource_operations?.some(
            (row) => row.kind === "sandbox" && row.provider === provider,
          )
        ) {
          return {
            data: null,
            error: { code: "P0010", message: "Sandbox acquisition cleanup is still pending." },
          };
        }
        if (action === "upsert") {
          const existing = provider ? rows[0] : undefined;
          if (existing) Object.assign(existing, patch, { connection_revision: "revision-2" });
          else rows.push(patch);
          return { data: [existing ?? patch], error: null };
        }
        const matched = rows.filter((row) => filters.every((filter) => filter(row)));
        if (action === "update") for (const row of matched) Object.assign(row, patch);
        if (action === "delete") tables[table] = rows.filter((row) => !matched.includes(row));
        return { data: matched, error: null };
      };
      const first = async () => {
        const result = run();
        return result.error ? result : { data: result.data?.[0] ?? null, error: null };
      };
      const where = (test: (row: Row) => boolean) => {
        filters.push(test);
        return builder;
      };
      const builder = {
        delete: () => ((action = "delete"), builder),
        eq: (column: string, value: unknown) => where((row) => row[column] === value),
        gt: (column: string, value: unknown) =>
          where((row) => (time(row[column]) as number) > (time(value) as number)),
        gte: (column: string, value: unknown) =>
          where((row) => (time(row[column]) as number) >= (time(value) as number)),
        in: (column: string, values: unknown[]) => where((row) => values.includes(row[column])),
        is: (column: string, value: unknown) => where((row) => (row[column] ?? null) === value),
        limit: () => builder,
        maybeSingle: first,
        not: (column: string, _operator: string, value: unknown) =>
          where((row) => (row[column] ?? null) !== value),
        // Mirrors the one filter the ownership check sends to PostgREST.
        or: (filter: string) => {
          expect(filter).toBe(
            "status.in.(queued,started,running),source_recovery_required.is.true",
          );
          return where(
            (row) =>
              ["queued", "started", "running"].includes(String(row.status)) ||
              row.source_recovery_required === true,
          );
        },
        order: () => builder,
        select: () => builder,
        single: first,
        then: (resolve: (value: unknown) => void) => resolve(run()),
        update: (value: Row) => ((action = "update"), (patch = value), builder),
        upsert: (value: Row) => ((action = "upsert"), (patch = value), builder),
      };
      return builder;
    },
  };
}

const secretColumn = {
  daytona: "encrypted_api_key",
  e2b: "encrypted_api_key",
  vercel: "encrypted_token",
};

/** A connected workspace whose stored credential the provider no longer accepts. */
function fixture(provider: Provider, extra: Tables = {}, activeProvider: Provider = provider) {
  const connection: Row = {
    workspace_id: WORKSPACE,
    [secretColumn[provider]]: encryptSecretValue("stored-key"),
    connection_revision: "revision-1",
    status: "connected",
    ...(provider === "daytona" ? { api_url: "https://app.daytona.io/api", target: null } : {}),
    ...(provider === "e2b" ? { template: null } : {}),
    ...(provider === "vercel" ? { project_id: "prj_a", team_id: "team_a" } : {}),
  };
  const tables: Tables = {
    [`workspace_${provider}_sandbox_connections`]: [connection],
    workspace_sandbox_settings: [
      { workspace_id: WORKSPACE, active_provider: activeProvider, revision: 1, updated_at: null },
    ],
    ...extra,
  };
  mocked.createSupabaseAdminClient.mockReturnValue(memoryAdmin(tables));
  return {
    receipts: () => tables.workspace_sandbox_cleanup_receipts ?? [],
    savedKey: () => decryptSecretValue(String(connection[secretColumn[provider]])),
    tables,
  };
}

function run(provider: Provider, overrides: Row = {}): Row {
  return {
    id: "run-1",
    workspace_id: WORKSPACE,
    agent_job_id: null,
    attempt_count: 1,
    sandbox_connection_revision: "revision-1",
    sandbox_id: "sandbox-1",
    sandbox_provider: provider,
    source_recovery_required: false,
    status: "error",
    updated_at: ago(HOUR_MS / 2),
    ...overrides,
  };
}

function acquisition(provider: Provider, overrides: Row = {}): Row {
  return {
    id: "operation-1",
    workspace_id: WORKSPACE,
    connection_revision: "revision-1",
    kind: "sandbox",
    provider,
    recovery_after: ago(-HOUR_MS),
    resource_id: "sandbox-1",
    settled_at: ago(HOUR_MS / 2),
    ...overrides,
  };
}

const bodies = {
  daytona: { apiKey: "new-key", apiUrl: "https://app.daytona.io/api" },
  e2b: { apiKey: "new-key" },
  vercel: { projectId: "prj_a", teamId: "team_a", token: "new-key" },
};
const context = (provider: Provider) => ({
  params: Promise.resolve({ provider, workspaceId: WORKSPACE }),
});
const settle = async (response: Promise<Response>) => {
  try {
    const result = await response;
    return { body: (await result.json()) as { error?: string }, status: result.status };
  } catch (error) {
    return { status: 500, thrown: (error as Error).message };
  }
};
const save = (provider: Provider, overrides: Row = {}) =>
  settle(
    PUT(
      new Request("http://localhost/", {
        body: JSON.stringify({ ...bodies[provider], ...overrides }),
        headers: { "Content-Type": "application/json" },
        method: "PUT",
      }),
      context(provider),
    ),
  );
const disconnect = (provider: Provider) =>
  settle(DELETE(new Request("http://localhost/", { method: "DELETE" }), context(provider)));

beforeEach(() => {
  remote.accounts = { "new-key": "account-a" };
  remote.outageFor = null;
  remote.outageStatus = 503;
  remote.sandboxes = {};
  remote.stopped = [];
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: { currentMember: { id: "member-1", role: "owner" }, workspace: { id: WORKSPACE } },
  });
});

describe.each([
  ["e2b", "E2B rejected the API key.", "E2B connection check could not finish."],
  ["daytona", "Daytona rejected the connection.", "Daytona connection check could not finish."],
] as const)("checking a new %s key", (provider, rejected, unfinished) => {
  it("separates a refused key from a check that could not finish, in fixed text", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const f = fixture(provider);
    for (const status of [400, 403, 429, 500, 502, 503, 504]) {
      remote.outageFor = "new-key";
      remote.outageStatus = status;
      warn.mockClear();
      expect({ answer: await save(provider), status }).toEqual({
        answer: { body: { error: status === 403 ? rejected : unfinished }, status: 400 },
        status,
      });
      // The provider's own text is only for the log.
      expect(warn).toHaveBeenCalledTimes(status === 403 ? 0 : 1);
      if (status !== 403)
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(unfinished.split(" ")[0] ?? ""), {
          error: expect.any(String),
          workspaceId: WORKSPACE,
        });
    }
    remote.outageFor = null;
    remote.accounts = {};
    expect(await save(provider)).toEqual({ body: { error: rejected }, status: 400 });
    expect(f.savedKey()).toBe("stored-key");
    warn.mockRestore();
  });
});

describe.each(["e2b", "daytona"] as const)("replacing a revoked %s key", (provider) => {
  it("saves the replacement when no sandbox is recorded", async () => {
    const f = fixture(provider);
    expect(await save(provider)).toMatchObject({ status: 200 });
    expect(f.savedKey()).toBe("new-key");
  });

  it("retires the old revision's live sandbox with a replacement from the same account", async () => {
    const f = fixture(provider, { agent_runs: [run(provider)] });
    remote.sandboxes = { "account-a": [{ id: "sandbox-1" }] };
    expect(await save(provider)).toMatchObject({ status: 200 });
    expect(remote.stopped).toEqual(["sandbox-1"]);
    expect(f.receipts()).toEqual([
      expect.objectContaining({ connection_revision: "revision-1", sandbox_id: "sandbox-1" }),
    ]);
    expect(f.savedKey()).toBe("new-key");
  });

  it.each([
    ["an active run", { agent_runs: [run(provider, { status: "running" })] }],
    [
      "a run whose source can still be recovered",
      { agent_runs: [run(provider, { source_recovery_required: true })] },
    ],
    [
      "a repository check",
      {
        sandbox_capability_checks: [run(provider, { status: "success", updated_at: ago(60_000) })],
      },
    ],
    ["a failed acquisition", { workspace_resource_operations: [acquisition(provider)] }],
  ])("refuses a key that cannot see the sandbox of %s", async (_label, owned: Tables) => {
    const f = fixture(provider, structuredClone(owned));
    remote.accounts = { "new-key": "account-b" };
    remote.sandboxes = { "account-a": [{ id: "sandbox-1" }], "account-b": [{ id: "unrelated" }] };
    expect(await save(provider)).toMatchObject({
      body: { error: expect.stringContaining("same account") },
      status: 409,
    });
    expect(f.savedKey()).toBe("stored-key");
    expect(f.receipts()).toEqual([]);
    expect(remote.stopped).toEqual([]);
    expect(f.tables).toMatchObject(owned);
  });

  it("saves the replacement when the last run finished and its sandbox is already gone", async () => {
    const f = fixture(provider, { agent_runs: [run(provider, { status: "success" })] });
    remote.sandboxes = { "account-a": [] };
    expect(await save(provider)).toMatchObject({ status: 200 });
    expect(f.savedKey()).toBe("new-key");
  });

  it("accepts any account once every recorded sandbox is past its lifetime", async () => {
    const f = fixture(provider, {
      agent_runs: [run(provider, { updated_at: ago(48 * HOUR_MS) })],
      sandbox_capability_checks: [run(provider, { updated_at: ago(3 * HOUR_MS) })],
    });
    remote.accounts = { "new-key": "account-b" };
    expect(await save(provider)).toMatchObject({ status: 200 });
    expect(f.savedKey()).toBe("new-key");
  });

  it("clears a failed acquisition with a replacement from the same account", async () => {
    const f = fixture(provider, { workspace_resource_operations: [acquisition(provider)] });
    remote.sandboxes = { "account-a": [{ id: "sandbox-1" }] };
    expect(await save(provider)).toMatchObject({ status: 200 });
    expect(remote.stopped).toEqual(["sandbox-1"]);
    expect(f.tables.workspace_resource_operations).toEqual([]);
    expect(f.savedKey()).toBe("new-key");
  });

  it("recognizes the account by a recorded sandbox that is stopped", async () => {
    const f = fixture(provider, { workspace_resource_operations: [acquisition(provider)] });
    remote.sandboxes = { "account-a": [{ id: "sandbox-1", state: "stopped" }] };
    expect(await save(provider)).toMatchObject({ status: 200 });
    expect(remote.stopped).toEqual(["sandbox-1"]);
    expect(f.savedKey()).toBe("new-key");
  });

  it("does not fall back to the replacement when the stored key fails for another reason", async () => {
    const f = fixture(provider, { agent_runs: [run(provider)] });
    remote.outageFor = "stored-key";
    remote.sandboxes = { "account-a": [{ id: "sandbox-1" }] };
    expect(await save(provider)).toMatchObject({ status: 500 });
    expect(remote.stopped).toEqual([]);
    expect(f.receipts()).toEqual([]);
    expect(f.savedKey()).toBe("stored-key");
  });
});

it("refuses to move a revoked Daytona connection to another endpoint", async () => {
  vi.stubEnv("WALLIE_DAYTONA_API_URL_ALLOWLIST", "https://daytona.acme.test/api");
  const f = fixture("daytona", { agent_runs: [run("daytona")] });
  expect(await save("daytona", { apiUrl: "https://daytona.acme.test/api" })).toMatchObject({
    status: 409,
  });
  expect(f.savedKey()).toBe("stored-key");
  vi.unstubAllEnvs();
});

describe("replacing a revoked Vercel token", () => {
  it.each([
    ["a failed acquisition", {}],
    [
      "an acquisition past recovery whose ID was never recorded",
      {
        recovery_after: ago(60_000),
        resource_id: null,
        settled_at: null,
      },
    ],
  ])("clears %s with the replacement for the same project", async (_label, overrides) => {
    const f = fixture("vercel", {
      workspace_resource_operations: [acquisition("vercel", overrides)],
    });
    const id = "resource_id" in overrides ? "wallie-operation-1" : "sandbox-1";
    remote.sandboxes = { "account-a": [{ id, operationId: "operation-1" }] };
    expect(await save("vercel")).toMatchObject({ status: 200 });
    expect(remote.stopped).toEqual([id]);
    expect(f.receipts()).toEqual([
      expect.objectContaining({ connection_revision: "revision-1", sandbox_id: id }),
    ]);
    expect(f.tables.workspace_resource_operations).toEqual([]);
    expect(f.savedKey()).toBe("new-key");
  });

  it("keeps the old token while an acquisition may still be running", async () => {
    const live = acquisition("vercel", { settled_at: null });
    const f = fixture("vercel", { workspace_resource_operations: [live] });
    remote.sandboxes = { "account-a": [{ id: "sandbox-1" }] };
    expect(await save("vercel")).toMatchObject({ status: 409 });
    expect(remote.stopped).toEqual([]);
    expect(f.tables.workspace_resource_operations).toEqual([live]);
    expect(f.savedKey()).toBe("stored-key");
  });

  it("leaves another provider's acquisition and pending uploads alone", async () => {
    const others = [
      acquisition("e2b", { id: "operation-2" }),
      acquisition("vercel", { id: "operation-3", kind: "upload", provider: null }),
    ];
    const f = fixture("vercel", { workspace_resource_operations: others });
    expect(await save("vercel")).toMatchObject({ status: 200 });
    expect(f.tables.workspace_resource_operations).toEqual(others);
  });
});

describe.each(["vercel", "e2b", "daytona"] as const)("disconnecting %s", (provider) => {
  const other = provider === "e2b" ? "vercel" : "e2b";
  const table = `workspace_${provider}_sandbox_connections`;

  // The default can only be switched to a connected provider, so a lone connection has none.
  it("disconnects the only connection although it is the workspace default", async () => {
    const f = fixture(provider, { agent_runs: [run(provider)] });
    remote.accounts["stored-key"] = "account-a";
    remote.sandboxes["account-a"] = [{ id: "sandbox-1" }];
    expect(await disconnect(provider)).toEqual({ body: { connection: null }, status: 200 });
    expect(f.tables[table]).toEqual([]);
    expect(remote.stopped).toEqual(["sandbox-1"]);
  });

  it.each([
    ["connected", 409],
    ["error", 200],
  ] as const)(
    "with a second connection in state %s, disconnecting the default answers %i",
    async (status, expected) => {
      const second = { connection_revision: "revision-1", status, workspace_id: WORKSPACE };
      const f = fixture(provider, { [`workspace_${other}_sandbox_connections`]: [second] });
      remote.accounts["stored-key"] = "account-a";
      expect(await disconnect(provider)).toMatchObject({ status: expected });
      expect(f.tables[table]).toHaveLength(expected === 409 ? 1 : 0);
    },
  );

  it.each([
    [
      "a running run",
      {
        agent_runs: [
          run(provider, {
            sandbox_vercel_project_id: "prj_a",
            sandbox_vercel_team_id: "team_a",
            status: "running",
          }),
        ],
      },
    ],
    [
      "unsaved source",
      { agent_runs: [run(provider, { sandbox_id: null, source_recovery_required: true })] },
    ],
    ["a failed acquisition", { workspace_resource_operations: [acquisition(provider)] }],
  ] as Array<[string, Tables]>)("keeps the only connection while %s needs it", async (_, extra) => {
    const f = fixture(provider, extra);
    remote.accounts["stored-key"] = "account-a";
    remote.sandboxes["account-a"] = [{ id: "sandbox-1" }];
    expect(await disconnect(provider)).toMatchObject({ status: 409 });
    expect(f.savedKey()).toBe("stored-key");
    expect(f.tables[table]).toHaveLength(1);
    expect(remote.stopped).toEqual([]);
  });

  it("answers 409 when the provider refuses the stored credential", async () => {
    const f = fixture(provider, {}, other);
    expect(await disconnect(provider)).toMatchObject({ status: 409 });
    expect(f.savedKey()).toBe("stored-key");
  });

  it("answers 409 while a failed acquisition awaits cleanup", async () => {
    const f = fixture(provider, { workspace_resource_operations: [acquisition(provider)] }, other);
    remote.accounts["stored-key"] = "account-a";
    expect(await disconnect(provider)).toMatchObject({ status: 409 });
    expect(f.savedKey()).toBe("stored-key");
  });
});

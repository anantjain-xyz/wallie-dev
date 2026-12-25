import "server-only";

import { randomUUID } from "node:crypto";

import type {
  CreateDetachedSandboxInput,
  DetachedSandboxCommand,
  DetachedSandboxHandle,
  SandboxConnection,
  SandboxProvider,
} from "@/lib/sandbox/types";
import { encryptSecretValue } from "@/lib/secrets/crypto";
import type { Database } from "@/lib/supabase/database.types";

export type DeviceAuthFlowRow = Database["public"]["Tables"]["codex_device_auth_flows"]["Row"];
type Row = Record<string, unknown>;
type DbResult = { data: unknown; error: Error | null };

export const FLOWS = "codex_device_auth_flows";
const CONNECTION_TABLES: Record<SandboxProvider, string> = {
  daytona: "workspace_daytona_sandbox_connections",
  e2b: "workspace_e2b_sandbox_connections",
  vercel: "workspace_vercel_sandbox_connections",
};

/** What the saved connection row of a provider looks like to the server. */
export type ConnectionState = "connected" | "error" | "missing" | "undecryptable" | "unreadable";

type CommandScript = { exitCode: number | null; output: string[]; readError?: unknown };

interface LiveSandbox {
  command: CommandScript;
  files: Map<string, string>;
  flowLabel: string | null;
  owner: string;
}

/** The credential a provider account is identified by. */
export function accountOf(connection: SandboxConnection | undefined): string {
  if (!connection) return "none";
  return connection.provider === "vercel"
    ? connection.credentials.token
    : connection.credentials.apiKey;
}

export function accountFor(workspaceId: string, provider: SandboxProvider): string {
  return `account-${provider}-${workspaceId}`;
}

/**
 * The outside world of Codex device sign-in: a Postgres stand-in and a fleet of
 * provider sandboxes that only their owning account can reach. `onStep` runs
 * before every database or provider call; it may change rows (another request)
 * or throw (that call fails).
 */
export class DeviceAuthWorld {
  readonly tables: Record<string, Row[]> = { [FLOWS]: [] };
  readonly live = new Map<string, LiveSandbox>();
  readonly providerCalls: Array<{ account: string; op: "attach" | "create" | "stop" }> = [];
  onStep: ((step: string) => Promise<void> | void) | null = null;
  nextCommand: CommandScript = { exitCode: null, output: [] };
  stopFails = false;
  private created = 0;

  get flows(): DeviceAuthFlowRow[] {
    return this.tables[FLOWS] as DeviceAuthFlowRow[];
  }

  flow(id: string): DeviceAuthFlowRow | undefined {
    return this.flows.find((row) => row.id === id);
  }

  addFlow(values: Partial<DeviceAuthFlowRow> = {}): DeviceAuthFlowRow {
    const now = new Date().toISOString();
    const row: DeviceAuthFlowRow = {
      account_email: null,
      account_id: null,
      auth_cache_last_refresh: null,
      canceled_at: null,
      command_id: "command",
      completed_at: null,
      created_at: now,
      encrypted_auth_json: null,
      error: null,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      id: randomUUID(),
      instructions: null,
      output_tail: null,
      sandbox_connection_revision: null,
      sandbox_id: `sandbox-${randomUUID()}`,
      sandbox_provider: null,
      status: "starting",
      updated_at: now,
      user_code: null,
      user_id: "user-1",
      verification_uri: null,
      workspace_id: null,
      ...values,
    };
    this.flows.push(row);
    return row;
  }

  /** A stored flow and the sandbox it runs in, owned by the workspace's provider account. */
  addRunningFlow(
    values: Partial<DeviceAuthFlowRow> & {
      sandbox_provider: SandboxProvider;
      workspace_id: string;
    },
    command: CommandScript = { exitCode: null, output: [] },
  ): DeviceAuthFlowRow {
    const row = this.addFlow({
      sandbox_connection_revision: revisionOf(values.workspace_id, values.sandbox_provider),
      ...values,
    });
    this.live.set(row.sandbox_id, {
      command,
      files: new Map(),
      flowLabel: row.id,
      owner: accountFor(values.workspace_id, values.sandbox_provider),
    });
    return row;
  }

  setConnection(workspaceId: string, provider: SandboxProvider, state: ConnectionState): void {
    const table = CONNECTION_TABLES[provider];
    const rows = (this.tables[table] ??= []);
    this.tables[table] = rows.filter((row) => row.workspace_id !== workspaceId);
    if (state === "missing") return;
    const secret =
      state === "undecryptable"
        ? "not-a-ciphertext"
        : encryptSecretValue(accountFor(workspaceId, provider));
    this.tables[table].push({
      api_url: null,
      connection_revision: revisionOf(workspaceId, provider),
      encrypted_api_key: secret,
      encrypted_token: secret,
      last_validation_error: state === "error" ? "The key was revoked." : null,
      project_id: `project-${workspaceId}`,
      status: state === "error" ? "error" : "connected",
      target: null,
      team_id: `team-${workspaceId}`,
      template: null,
      unreadable: state === "unreadable",
      updated_at: "2026-12-01T00:00:00.000Z",
      workspace_id: workspaceId,
    });
  }

  setActiveProvider(workspaceId: string, provider: SandboxProvider): void {
    this.tables.workspace_sandbox_settings = [
      ...(this.tables.workspace_sandbox_settings ?? []).filter(
        (row) => row.workspace_id !== workspaceId,
      ),
      { active_provider: provider, revision: 1, updated_at: null, workspace_id: workspaceId },
    ];
  }

  readonly admin = {
    from: (table: string) => ({
      delete: () => new Query(this, table, "delete"),
      insert: (values: Row) => new Query(this, table, "insert", values),
      select: () => new Query(this, table, "select"),
      update: (values: Row) => new Query(this, table, "update", values),
      upsert: (values: Row) => new Query(this, table, "insert", values),
    }),
    rpc: async (name: string, args: Row): Promise<DbResult> => {
      try {
        await this.onStep?.(`rpc:${name}`);
      } catch (error) {
        return { data: null, error: asError(error) };
      }
      switch (name) {
        case "begin_codex_device_auth_flow":
          this.addFlow({
            command_id: "provisioning",
            expires_at: String(args.target_expires_at),
            id: String(args.flow_id),
            sandbox_connection_revision: String(args.target_connection_revision),
            sandbox_id: `provisioning:${String(args.flow_id)}`,
            sandbox_provider: String(args.target_provider),
            user_id: String(args.target_user_id),
            workspace_id: String(args.target_workspace_id),
          });
          return { data: "started", error: null };
        case "begin_workspace_resource_operation":
          return { data: "operation", error: null };
        case "record_workspace_resource_operation":
          return { data: true, error: null };
        case "settle_workspace_resource_operation":
          return { data: null, error: null };
        default:
          throw new Error(`Unexpected RPC ${name}`);
      }
    },
  };

  /** Stand-in for the detached-sandbox functions of `@/lib/sandbox`. */
  readonly provider = {
    attachDetachedSandbox: async (id: string, connection: SandboxConnection) => {
      this.providerCalls.push({ account: accountOf(connection), op: "attach" });
      await this.onStep?.("sandbox:attach");
      if (!this.reachable(id, connection)) throw new Error("Sandbox not found.");
      return this.handle(id);
    },
    createDetachedSandbox: async (
      input: CreateDetachedSandboxInput,
      connection: SandboxConnection,
    ) => {
      this.providerCalls.push({ account: accountOf(connection), op: "create" });
      await this.onStep?.("sandbox:create");
      this.created += 1;
      const id = `created-${this.created}`;
      this.live.set(id, {
        command: this.nextCommand,
        files: new Map(),
        flowLabel: input.labels?.wallie_codex_auth_flow_id ?? null,
        owner: accountOf(connection),
      });
      return this.handle(id);
    },
    stopSandboxById: async (id: string, options: { connection?: SandboxConnection } = {}) => {
      this.providerCalls.push({ account: accountOf(options.connection), op: "stop" });
      if (this.stopFails) return false;
      if (this.live.has(id) && !this.reachable(id, options.connection)) return false;
      this.live.delete(id);
      return true;
    },
  };

  private reachable(id: string, connection: SandboxConnection | undefined): boolean {
    return this.live.get(id)?.owner === accountOf(connection);
  }

  private handle(id: string): DetachedSandboxHandle {
    const script = () => this.live.get(id)?.command ?? { exitCode: 1, output: ["sandbox stopped"] };
    const command = (): DetachedSandboxCommand => ({
      exitCode: script().exitCode,
      id: "command",
      logs: () => replayLogs(script(), async () => this.onStep?.("sandbox:logs")),
      output: async () => script().output.join(""),
      outputIsSnapshot: true,
      wait: async () => {
        throw Object.assign(new Error("aborted"), { name: "AbortError" });
      },
    });
    return {
      close: async () => undefined,
      getCommand: async () => {
        await this.onStep?.("sandbox:get-command");
        return command();
      },
      homePath: "/home/sandbox",
      id,
      readFile: async (path) => {
        await this.onStep?.("sandbox:read");
        return this.live.get(id)?.files.get(path) ?? null;
      },
      startCommand: async () => {
        await this.onStep?.("sandbox:command");
        return command();
      },
      stop: async () => {
        this.live.delete(id);
      },
    };
  }
}

async function* replayLogs(script: CommandScript, before: () => Promise<void>) {
  await before();
  if (script.readError) throw script.readError;
  for (const data of script.output) yield { data };
}

export function revisionOf(workspaceId: string, provider: SandboxProvider): string {
  return `revision-${provider}-${workspaceId}`;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** The filter, mutation and result shapes device sign-in uses from supabase-js. */
class Query implements PromiseLike<DbResult> {
  private readonly filters: Array<(row: Row) => boolean> = [];

  constructor(
    private readonly world: DeviceAuthWorld,
    private readonly table: string,
    private readonly mode: "delete" | "insert" | "select" | "update",
    private readonly values: Row = {},
  ) {}

  eq(key: string, value: unknown): this {
    this.filters.push((row) => row[key] === value);
    return this;
  }

  in(key: string, values: unknown[]): this {
    this.filters.push((row) => values.includes(row[key]));
    return this;
  }

  lte(key: string, value: string): this {
    this.filters.push((row) => String(row[key]) <= value);
    return this;
  }

  select(): this {
    return this;
  }

  maybeSingle(): Promise<DbResult> {
    return this.run(true);
  }

  single(): Promise<DbResult> {
    return this.run(true);
  }

  then<A = DbResult, B = never>(
    resolve?: ((value: DbResult) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.run(false).then(resolve, reject);
  }

  private async run(single: boolean): Promise<DbResult> {
    try {
      await this.world.onStep?.(`${this.mode}:${this.table}`);
    } catch (error) {
      return { data: null, error: asError(error) };
    }
    const matched = this.apply();
    if (matched.some((row) => row.unreadable)) {
      return { data: null, error: new Error("connection read failed") };
    }
    const copies = matched.map((row) => ({ ...row }));
    return { data: single ? (copies[0] ?? null) : copies, error: null };
  }

  private apply(): Row[] {
    const rows = (this.world.tables[this.table] ??= []);
    if (this.mode === "insert") {
      if (this.table === FLOWS)
        return [this.world.addFlow(this.values as Partial<DeviceAuthFlowRow>)];
      rows.push({ ...this.values });
      return rows.slice(-1);
    }
    const matched = rows.filter((row) => this.filters.every((filter) => filter(row)));
    if (this.mode === "update") for (const row of matched) Object.assign(row, this.values);
    if (this.mode === "delete") {
      this.world.tables[this.table] = rows.filter((row) => !matched.includes(row));
    }
    return matched;
  }
}

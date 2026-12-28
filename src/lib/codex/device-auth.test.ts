import { EventEmitter } from "node:events";

import { SANDBOX_TIMEOUT_MESSAGE } from "@/lib/codex/contracts";
import { DETACHED_SANDBOX_ACQUIRE_TIMEOUT_MS } from "@/lib/sandbox";
import { vercelSandboxFetch } from "@/lib/vercel-sandbox/errors";

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  daytonaClient: vi.fn(),
  decryptSecretValue: vi.fn((value: string) => value.replace(/^encrypted:/, "")),
  e2bConnect: vi.fn(),
  e2bCreate: vi.fn(),
  e2bKill: vi.fn(),
  encryptSecretValue: vi.fn((value: string) => `encrypted:${value}`),
  loadWorkspaceSandboxConnection: vi.fn(),
  randomUUID: vi.fn(() => "00000000-0000-0000-0000-000000000123"),
  sandboxCreate: vi.fn(),
  sandboxGet: vi.fn(),
  spawn: vi.fn(),
}));

vi.mock("node:crypto", () => ({
  randomUUID: mocked.randomUUID,
}));

vi.mock("node:child_process", () => ({
  spawn: mocked.spawn,
}));

vi.mock("@vercel/sandbox", () => ({
  APIError: class APIError extends Error {},
  Sandbox: {
    create: mocked.sandboxCreate,
    get: mocked.sandboxGet,
  },
}));

vi.mock("e2b", () => ({
  CommandExitError: class CommandExitError extends Error {},
  FileNotFoundError: class FileNotFoundError extends Error {},
  SandboxNotFoundError: class SandboxNotFoundError extends Error {},
  Sandbox: {
    connect: mocked.e2bConnect,
    create: mocked.e2bCreate,
    kill: mocked.e2bKill,
  },
}));

vi.mock("@daytona/sdk", () => ({
  Daytona: class Daytona {
    static createAxiosInstance = vi.fn();

    constructor(input: unknown) {
      return mocked.daytonaClient(input);
    }
  },
  DaytonaNotFoundError: class DaytonaNotFoundError extends Error {},
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));

vi.mock("@/lib/sandbox-connections/server", () => ({
  loadWorkspaceSandboxConnection: mocked.loadWorkspaceSandboxConnection,
}));

vi.mock("@/lib/secrets/crypto", () => ({
  decryptSecretValue: mocked.decryptSecretValue,
  encryptSecretValue: mocked.encryptSecretValue,
}));

import {
  cancelCodexDeviceAuthFlow,
  consumeAuthenticatedCodexDeviceAuthFlow,
  deleteCodexDeviceAuthFlow,
  getCodexDeviceAuthFlowSnapshot,
  startCodexDeviceAuthFlow,
} from "@/lib/codex/device-auth";

import { DeviceAuthWorld, FLOWS, type DeviceAuthFlowRow } from "./device-auth.fixtures";

const connection = {
  credentials: { projectId: "prj_workspace", teamId: "team_workspace", token: "vca_workspace" },
  provider: "vercel" as const,
  revision: "vercel-revision-1",
};

class FakeCommand {
  cmdId = "cmd-1";
  exitCode: number | null = null;
  logChunks: Array<{ data: string; stream: "stdout" | "stderr" }> = [];
  outputText = "";
  waitResult: FakeCommand | null = null;

  async *logs() {
    for (const chunk of this.logChunks) {
      yield chunk;
    }
  }

  async output() {
    return this.outputText;
  }

  wait = vi.fn(async () => this.waitResult ?? this);
}

const FLOW_ID = "00000000-0000-0000-0000-000000000123";
const signInText = "Open https://chatgpt.com/activate and enter code ABCD-EFGH\n";
const authJson = JSON.stringify({
  auth_mode: "chatgpt",
  last_refresh: "2026-05-19T00:00:00.000Z",
  tokens: {
    access_token: "access-token-value-1234567890",
    refresh_token: "refresh-token-value-1234567890",
  },
});

const buildFlowRow = (values: Partial<DeviceAuthFlowRow>) =>
  new DeviceAuthWorld().addFlow({
    command_id: "cmd-1",
    expires_at: "2099-01-01T00:00:00.000Z",
    id: FLOW_ID,
    sandbox_id: "sandbox-1",
    ...values,
  });

const promptedFlow = (values: Partial<DeviceAuthFlowRow> = {}) =>
  buildFlowRow({
    status: "prompted",
    user_code: "ABCD-EFGH",
    verification_uri: "https://chatgpt.com/activate",
    ...values,
  });

/** An admin client whose flow table is `rows`. */
function buildAdminMock(rows: DeviceAuthFlowRow[]) {
  const world = new DeviceAuthWorld();
  world.tables[FLOWS] = rows;
  return { from: vi.fn(world.admin.from), rpc: vi.fn(world.admin.rpc) };
}

function finishedCommand() {
  const command = new FakeCommand();
  command.exitCode = 0;
  command.outputText = signInText;
  return command;
}

/** The Vercel sandbox every create and reconnect returns; it runs `command` and holds `authJson`. */
function stubSandbox(command: FakeCommand) {
  const sandbox = {
    getCommand: vi.fn().mockResolvedValue(command),
    name: "sandbox-1",
    readFileToBuffer: vi.fn().mockResolvedValue(Buffer.from(authJson, "utf8")),
    runCommand: vi.fn().mockResolvedValue(command),
    stop: vi.fn(),
  };
  mocked.sandboxCreate.mockResolvedValue(sandbox);
  mocked.sandboxGet.mockResolvedValue(sandbox);
  return sandbox;
}

function fakeChildProcess() {
  const stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  const stderr = Object.assign(new EventEmitter(), { setEncoding: vi.fn() });
  const child = Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    pid: 12345,
    stderr,
    stdout,
    unref: vi.fn(),
  });
  return { child, stderr, stdout };
}

describe("Codex device auth", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocked.e2bCreate.mockReset();
    mocked.e2bKill.mockReset();
    mocked.loadWorkspaceSandboxConnection.mockReset();
    delete process.env.CODEX_DEVICE_AUTH_MODE;
    delete process.env.VERCEL_TOKEN;
    delete process.env.VERCEL_TEAM_ID;
    delete process.env.VERCEL_PROJECT_ID;
  });

  it("starts device auth in a bootstrapped sandbox and persists the flow row", async () => {
    const rows: DeviceAuthFlowRow[] = [];
    const admin = buildAdminMock(rows);
    const command = new FakeCommand();
    command.logChunks = [
      {
        data:
          "Device code authorization\n" +
          "Open https://chatgpt.com/activate and enter code ABCD-EFGH\n",
        stream: "stdout",
      },
    ];
    const sandbox = stubSandbox(command);
    mocked.createSupabaseAdminClient.mockReturnValue(admin);

    const snapshot = await startCodexDeviceAuthFlow({
      userId: "user-1",
      connection,
    });

    expect(snapshot).toMatchObject({
      flowId: FLOW_ID,
      status: "prompted",
      userCode: "ABCD-EFGH",
      verificationUri: "https://chatgpt.com/activate",
    });
    expect(mocked.sandboxCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        env: { CI: "1", CODEX_HOME: "/vercel/sandbox/.codex" },
        fetch: vercelSandboxFetch,
        persistent: false,
        projectId: "prj_workspace",
        runtime: "node22",
        teamId: "team_workspace",
        token: "vca_workspace",
      }),
    );
    expect(mocked.sandboxGet).toHaveBeenCalledWith({
      fetch: vercelSandboxFetch,
      name: "sandbox-1",
      projectId: "prj_workspace",
      teamId: "team_workspace",
      token: "vca_workspace",
    });
    expect(sandbox.runCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        cmd: "bash",
        detached: true,
        env: { CI: "1", CODEX_HOME: "/vercel/sandbox/.codex" },
      }),
    );
    expect(sandbox.runCommand.mock.calls[0]?.[0].args[1]).toContain("npm install -g @openai/codex");
    expect(sandbox.runCommand.mock.calls[0]?.[0].args[1]).toContain("codex login --device-auth");
    expect(rows[0]).toMatchObject({
      command_id: "cmd-1",
      sandbox_id: "sandbox-1",
      status: "prompted",
      user_id: "user-1",
    });
  });

  it("stops a provisioned sandbox when cancellation wins the reservation race", async () => {
    const rows: DeviceAuthFlowRow[] = [];
    const admin = buildAdminMock(rows);
    const command = new FakeCommand();
    const sandbox = {
      getCommand: vi.fn().mockResolvedValue(command),
      runCommand: vi.fn(async () => {
        rows[0] = {
          ...rows[0]!,
          canceled_at: "2026-05-19T00:00:30.000Z",
          status: "canceled",
        };
        return command;
      }),
      name: "sandbox-race",
      stop: vi.fn(),
    };
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.sandboxCreate.mockResolvedValue(sandbox);
    mocked.sandboxGet.mockResolvedValue(sandbox);

    const snapshot = await startCodexDeviceAuthFlow({
      userId: "user-1",
      connection,
    });

    expect(snapshot).toMatchObject({ status: "canceled" });
    expect(rows[0]).toMatchObject({
      command_id: "provisioning",
      sandbox_id: "provisioning:00000000-0000-0000-0000-000000000123",
      status: "canceled",
    });
    expect(mocked.sandboxGet).toHaveBeenCalledWith({
      fetch: vercelSandboxFetch,
      name: "sandbox-race",
      projectId: "prj_workspace",
      teamId: "team_workspace",
      token: "vca_workspace",
    });
    expect(sandbox.stop).toHaveBeenCalledTimes(1);
  });

  it("runs and reconnects ChatGPT device auth through E2B", async () => {
    const rows: DeviceAuthFlowRow[] = [];
    const filesRead = vi.fn(async (path: string) => {
      if (path.endsWith(".log")) {
        return "Open https://chatgpt.com/activate and enter code E2B1-AUTH\n";
      }
      if (path.endsWith(".exit")) return "0";
      if (path === "/home/user/.codex/auth.json") return authJson;
      throw new Error(`unexpected E2B file: ${path}`);
    });
    const e2bSandbox = {
      commands: { run: vi.fn().mockResolvedValue({ exitCode: 0, stderr: "" }) },
      files: { read: filesRead },
      kill: vi.fn(),
      sandboxId: "e2b-sandbox-1",
    };
    const admin = buildAdminMock(rows);
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.e2bCreate.mockResolvedValue(e2bSandbox);
    mocked.e2bConnect.mockResolvedValue(e2bSandbox);

    const snapshot = await startCodexDeviceAuthFlow({
      connection: {
        credentials: { apiKey: "e2b-secret" },
        provider: "e2b",
        revision: "e2b-revision-1",
      },
      userId: "user-1",
      workspaceId: "workspace-1",
    });

    expect(snapshot.error).toBeNull();
    expect(snapshot).toMatchObject({ status: "authenticated" });
    expect(mocked.e2bCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "e2b-secret",
        lifecycle: { onTimeout: "kill" },
        metadata: expect.objectContaining({ wallie_workspace_id: "workspace-1" }),
      }),
    );
    expect(mocked.e2bConnect).toHaveBeenCalledWith("e2b-sandbox-1", {
      apiKey: "e2b-secret",
    });
    expect(admin.rpc).toHaveBeenCalledWith("begin_codex_device_auth_flow", {
      flow_id: FLOW_ID,
      target_connection_revision: "e2b-revision-1",
      target_expires_at: expect.any(String),
      target_provider: "e2b",
      target_user_id: "user-1",
      target_workspace_id: "workspace-1",
    });
    expect(admin.rpc.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.e2bCreate.mock.invocationCallOrder[0]!,
    );
    expect(rows[0]).toMatchObject({
      sandbox_connection_revision: "e2b-revision-1",
      sandbox_id: "e2b-sandbox-1",
      sandbox_provider: "e2b",
      status: "authenticated",
      workspace_id: "workspace-1",
    });
    // Cleanup stops by provider id; reconnecting first could resume the sandbox.
    expect(mocked.e2bKill).toHaveBeenCalledWith("e2b-sandbox-1", { apiKey: "e2b-secret" });
  });

  it("runs and reconnects ChatGPT device auth through Daytona", async () => {
    const rows: DeviceAuthFlowRow[] = [];
    const downloadFile = vi.fn(async (path: string) => {
      if (path.endsWith(".log")) {
        return Buffer.from("Open https://chatgpt.com/activate and enter code DAYT-AUTH\n", "utf8");
      }
      if (path.endsWith(".exit")) return Buffer.from("0", "utf8");
      if (path === "/home/daytona/.codex/auth.json") return Buffer.from(authJson, "utf8");
      throw new Error(`unexpected Daytona file: ${path}`);
    });
    const daytonaSandbox = {
      delete: vi.fn(),
      fs: { downloadFile },
      id: "daytona-sandbox-1",
      process: {
        executeCommand: vi.fn().mockResolvedValue({ exitCode: 0, result: "" }),
      },
    };
    const dispose = vi.fn();
    const daytonaClient = {
      [Symbol.asyncDispose]: dispose,
      create: vi.fn().mockResolvedValue(daytonaSandbox),
      delete: vi.fn(),
      get: vi.fn().mockResolvedValue(daytonaSandbox),
    };
    const admin = buildAdminMock(rows);
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.daytonaClient.mockReturnValue(daytonaClient);

    const snapshot = await startCodexDeviceAuthFlow({
      connection: {
        credentials: {
          apiKey: "daytona-secret",
          apiUrl: "https://daytona.example/api",
          target: "enterprise",
        },
        provider: "daytona",
        revision: "daytona-revision-1",
      },
      userId: "user-1",
      workspaceId: "workspace-1",
    });

    expect(snapshot.error).toBeNull();
    expect(snapshot).toMatchObject({ status: "authenticated" });
    expect(mocked.daytonaClient).toHaveBeenCalledWith({
      apiKey: "daytona-secret",
      apiUrl: "https://daytona.example/api",
      target: "enterprise",
    });
    expect(daytonaClient.create).toHaveBeenCalledWith(
      expect.objectContaining({
        autoStopInterval: 0,
        image: "node:22-bookworm",
        labels: expect.objectContaining({ wallie_workspace_id: "workspace-1" }),
        resources: { cpu: 2, disk: 10, memory: 4 },
      }),
      { timeout: 60 },
    );
    expect(admin.rpc.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.daytonaClient.mock.invocationCallOrder[0]!,
    );
    expect(rows[0]).toMatchObject({
      sandbox_connection_revision: "daytona-revision-1",
      sandbox_id: "daytona-sandbox-1",
      sandbox_provider: "daytona",
      status: "authenticated",
      workspace_id: "workspace-1",
    });
    expect(daytonaClient.delete).toHaveBeenCalledWith(daytonaSandbox, 60, true);
    expect(dispose).toHaveBeenCalled();
  });

  it("releases the start-up sandbox handle when the sign-in command fails to launch", async () => {
    const rows: DeviceAuthFlowRow[] = [];
    const daytonaSandbox = {
      delete: vi.fn(),
      fs: { downloadFile: vi.fn() },
      id: "daytona-sandbox-1",
      process: {
        executeCommand: vi.fn().mockResolvedValue({ exitCode: 1, result: "launcher failed" }),
      },
    };
    const startupClient = {
      [Symbol.asyncDispose]: vi.fn(),
      create: vi.fn().mockResolvedValue(daytonaSandbox),
    };
    const cleanupClient = {
      [Symbol.asyncDispose]: vi.fn(),
      delete: vi.fn(),
      get: vi.fn().mockResolvedValue(daytonaSandbox),
    };
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));
    mocked.daytonaClient.mockReturnValueOnce(startupClient).mockReturnValueOnce(cleanupClient);

    const snapshot = await startCodexDeviceAuthFlow({
      connection: {
        credentials: { apiKey: "daytona-secret" },
        provider: "daytona",
        revision: "daytona-revision-1",
      },
      userId: "user-1",
      workspaceId: "workspace-1",
    });

    expect(snapshot).toMatchObject({ error: "launcher failed", status: "error" });
    expect(startupClient[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
    expect(cleanupClient.get).toHaveBeenCalledWith("daytona-sandbox-1");
    expect(cleanupClient.delete).toHaveBeenCalledWith(daytonaSandbox, 60, true);
    expect(cleanupClient[Symbol.asyncDispose]).toHaveBeenCalledTimes(1);
  });

  it("extracts the current Codex CLI one-time code without using banner text", async () => {
    const rows: DeviceAuthFlowRow[] = [];
    const admin = buildAdminMock(rows);
    const command = new FakeCommand();
    command.logChunks = [
      {
        data:
          "\nWelcome to Codex [v0.133.0]\n" +
          "OpenAI's command-line coding agent\n\n" +
          "Follow these steps to sign in with ChatGPT using device code authorization:\n\n" +
          "1. Open this link in your browser and sign in to your account\n" +
          "   https://auth.openai.com/codex/device\n\n" +
          "2. Enter this one-time code (expires in 15 minutes)\n" +
          "   MMP2-IDEMJ\n\n" +
          "Device codes are a common phishing target. Never share this code.\n",
        stream: "stdout",
      },
    ];
    stubSandbox(command);
    mocked.createSupabaseAdminClient.mockReturnValue(admin);

    const snapshot = await startCodexDeviceAuthFlow({ userId: "user-1", connection });

    expect(snapshot).toMatchObject({
      status: "prompted",
      userCode: "MMP2-IDEMJ",
      verificationUri: "https://auth.openai.com/codex/device",
    });
    expect(rows[0]).toMatchObject({
      status: "prompted",
      user_code: "MMP2-IDEMJ",
      verification_uri: "https://auth.openai.com/codex/device",
    });
  });

  it("starts local development auth without a Vercel Sandbox", async () => {
    process.env.CODEX_DEVICE_AUTH_MODE = "local";
    const rows: DeviceAuthFlowRow[] = [];
    const admin = buildAdminMock(rows);
    const child = fakeChildProcess();
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.spawn.mockImplementation(() => {
      setTimeout(() => {
        child.stdout.emit("data", "Open https://chatgpt.com/activate and enter code WXYZ-1234\n");
      }, 0);
      return child.child;
    });

    const snapshot = await startCodexDeviceAuthFlow({ userId: "user-1" });

    expect(snapshot).toMatchObject({
      status: "prompted",
      userCode: "WXYZ-1234",
      verificationUri: "https://chatgpt.com/activate",
    });
    expect(mocked.sandboxCreate).not.toHaveBeenCalled();
    expect(mocked.spawn).toHaveBeenCalledWith(
      "bash",
      [
        "-lc",
        expect.stringContaining(
          "npm exec --yes --package @openai/codex -- codex login --device-auth",
        ),
      ],
      expect.objectContaining({
        detached: true,
        env: expect.objectContaining({
          CODEX_HOME: expect.stringContaining(".codex"),
        }),
      }),
    );
    expect(rows[0]?.sandbox_id).toMatch(/^local:/);
  });

  it("persists completed auth JSON durably and deletes the flow after it is consumed", async () => {
    const rows: DeviceAuthFlowRow[] = [promptedFlow()];
    const command = finishedCommand();
    const sandbox = stubSandbox(command);
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));

    const snapshot = await getCodexDeviceAuthFlowSnapshot({
      flowId: FLOW_ID,
      userId: "user-1",
      connection,
    });

    expect(snapshot).toMatchObject({ status: "authenticated" });
    expect(mocked.sandboxGet).toHaveBeenCalledWith({
      fetch: vercelSandboxFetch,
      name: "sandbox-1",
      projectId: "prj_workspace",
      teamId: "team_workspace",
      token: "vca_workspace",
    });
    expect(rows[0]).toMatchObject({
      auth_cache_last_refresh: "2026-05-19T00:00:00.000Z",
      encrypted_auth_json: `encrypted:${authJson}`,
      status: "authenticated",
    });
    expect(sandbox.stop).toHaveBeenCalled();

    const consumed = await consumeAuthenticatedCodexDeviceAuthFlow({
      flowId: FLOW_ID,
      userId: "user-1",
    });

    expect(consumed).toMatchObject({
      authJson,
      metadata: {
        accountEmail: null,
        accountId: null,
        lastRefresh: "2026-05-19T00:00:00.000Z",
      },
    });
    expect(rows).toHaveLength(1);

    await expect(
      deleteCodexDeviceAuthFlow({
        flowId: FLOW_ID,
        userId: "user-1",
      }),
    ).resolves.toBe(true);
    expect(rows).toHaveLength(0);
  });

  it("waits for detached sandbox commands before deciding a flow is still running", async () => {
    const rows: DeviceAuthFlowRow[] = [promptedFlow()];
    const command = new FakeCommand();
    command.waitResult = finishedCommand();
    stubSandbox(command);
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));

    const snapshot = await getCodexDeviceAuthFlowSnapshot({
      flowId: FLOW_ID,
      userId: "user-1",
      connection,
    });

    expect(command.wait).toHaveBeenCalled();
    expect(snapshot).toMatchObject({ status: "authenticated" });
    expect(rows[0]).toMatchObject({
      encrypted_auth_json: `encrypted:${authJson}`,
      status: "authenticated",
    });
  });

  it("returns an actionable error when OpenAI rejects Codex login with payment required", async () => {
    const rows: DeviceAuthFlowRow[] = [promptedFlow()];
    const command = new FakeCommand();
    command.exitCode = 1;
    command.outputText = "Status code 402 is not ok\n";
    const sandbox = stubSandbox(command);
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));

    const snapshot = await getCodexDeviceAuthFlowSnapshot({
      flowId: FLOW_ID,
      userId: "user-1",
      connection,
    });
    if (!snapshot) {
      throw new Error("Expected payment-required flow snapshot.");
    }

    expect(snapshot).toMatchObject({ status: "error" });
    expect(snapshot.error).toContain("ChatGPT account with Codex access");
    expect(snapshot.error).not.toContain("Status code 402 is not ok");
    expect(sandbox.stop).toHaveBeenCalled();
  });

  it("keeps sandbox polling payment failures distinct from OpenAI login failures", async () => {
    const rows: DeviceAuthFlowRow[] = [promptedFlow()];
    const sandbox = stubSandbox(new FakeCommand());
    sandbox.getCommand.mockRejectedValue(new Error("Status code 402 is not ok"));
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));

    const snapshot = await getCodexDeviceAuthFlowSnapshot({
      flowId: FLOW_ID,
      userId: "user-1",
      connection,
    });
    if (!snapshot) {
      throw new Error("Expected sandbox payment-required flow snapshot.");
    }

    expect(snapshot).toMatchObject({ status: "error" });
    expect(snapshot.error).toContain("sandbox provider returned 402 Payment Required");
    expect(snapshot.error).not.toContain("ChatGPT account with Codex access");
    expect(sandbox.stop).toHaveBeenCalled();
  });

  it("keeps the sandbox of a flow that another poll moved on while this poll failed", async () => {
    const rows: DeviceAuthFlowRow[] = [buildFlowRow({ status: "starting" })];
    const sandbox = stubSandbox(new FakeCommand());
    sandbox.getCommand.mockImplementation(async () => {
      Object.assign(rows[0], promptedFlow());
      throw new Error("connection reset");
    });
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));

    const snapshot = await getCodexDeviceAuthFlowSnapshot({
      flowId: FLOW_ID,
      userId: "user-1",
      connection,
    });

    expect(snapshot).toMatchObject({ status: "prompted", userCode: "ABCD-EFGH" });
    expect(sandbox.stop).not.toHaveBeenCalled();
  });

  it("checks a completed command before expiring an overdue flow", async () => {
    const rows: DeviceAuthFlowRow[] = [
      buildFlowRow({
        expires_at: "2000-01-01T00:00:00.000Z",
        status: "prompted",
      }),
    ];
    const command = finishedCommand();
    stubSandbox(command);
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));

    const snapshot = await getCodexDeviceAuthFlowSnapshot({
      flowId: FLOW_ID,
      userId: "user-1",
      connection,
    });

    expect(snapshot).toMatchObject({ status: "authenticated" });
    expect(rows[0]).toMatchObject({
      encrypted_auth_json: `encrypted:${authJson}`,
      status: "authenticated",
    });
  });

  it("preserves completed auth when cancel races with command completion", async () => {
    const rows: DeviceAuthFlowRow[] = [promptedFlow()];
    const command = new FakeCommand();
    command.waitResult = finishedCommand();
    stubSandbox(command);
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));

    await expect(
      cancelCodexDeviceAuthFlow({
        flowId: FLOW_ID,
        userId: "user-1",
        connection,
      }),
    ).resolves.toBe(false);

    expect(rows[0]).toMatchObject({
      encrypted_auth_json: `encrypted:${authJson}`,
      status: "authenticated",
    });
  });

  it("returns a completed active flow instead of bulk-canceling it when starting another sign-in", async () => {
    const rows: DeviceAuthFlowRow[] = [
      promptedFlow({
        sandbox_connection_revision: "vercel-revision-1",
        sandbox_provider: "vercel",
        workspace_id: "workspace-1",
      }),
    ];
    mocked.loadWorkspaceSandboxConnection.mockResolvedValue({
      connection: {
        credentials: connection.credentials,
        provider: "vercel",
        revision: "vercel-revision-1",
      },
    });
    const command = new FakeCommand();
    command.waitResult = finishedCommand();
    stubSandbox(command);
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));

    const snapshot = await startCodexDeviceAuthFlow({
      userId: "user-1",
      connection,
    });

    expect(snapshot).toMatchObject({
      flowId: FLOW_ID,
      status: "authenticated",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      encrypted_auth_json: `encrypted:${authJson}`,
      status: "authenticated",
    });
    expect(mocked.sandboxCreate).not.toHaveBeenCalled();
    expect(mocked.loadWorkspaceSandboxConnection).toHaveBeenCalledWith(
      expect.anything(),
      "workspace-1",
      "vercel",
    );
    expect(mocked.sandboxGet).toHaveBeenCalledWith({
      fetch: vercelSandboxFetch,
      name: "sandbox-1",
      projectId: "prj_workspace",
      teamId: "team_workspace",
      token: "vca_workspace",
    });
  });

  it.each([
    ["was disconnected", () => mocked.loadWorkspaceSandboxConnection.mockResolvedValue(null)],
    [
      "can no longer be loaded",
      () => mocked.loadWorkspaceSandboxConnection.mockRejectedValue(new Error("decrypt failed")),
    ],
  ])("cancels a flow whose sandbox connection %s", async (_case, arrange) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const rows: DeviceAuthFlowRow[] = [
      buildFlowRow({
        sandbox_connection_revision: "revision-e2b",
        sandbox_provider: "e2b",
        status: "prompted",
        workspace_id: "workspace-1",
      }),
    ];
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));
    arrange();

    await expect(
      cancelCodexDeviceAuthFlow({
        flowId: FLOW_ID,
        userId: "user-1",
      }),
    ).resolves.toBe(true);

    // The canceled row keeps the sandbox id, provider and revision for the reaper to retry.
    expect(rows[0]).toMatchObject({
      sandbox_connection_revision: "revision-e2b",
      sandbox_id: "sandbox-1",
      sandbox_provider: "e2b",
      status: "canceled",
    });
    expect(mocked.loadWorkspaceSandboxConnection).toHaveBeenCalledWith(
      expect.anything(),
      "workspace-1",
      "e2b",
    );
    expect(mocked.e2bConnect).not.toHaveBeenCalled();
    expect(mocked.e2bKill).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "[codex-auth] sandbox connection unavailable; leaving the stop to the reaper",
      { sandboxId: "sandbox-1" },
    );
  });

  it("refuses to start a provider sign-in without a workspace sandbox connection", async () => {
    const rows: DeviceAuthFlowRow[] = [];
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));
    process.env.VERCEL_TOKEN = "vca_operator";
    process.env.VERCEL_TEAM_ID = "team_operator";
    process.env.VERCEL_PROJECT_ID = "prj_operator";

    const snapshot = await startCodexDeviceAuthFlow({ userId: "user-1" });

    expect(snapshot).toMatchObject({
      error: "Codex sign-in needs a workspace sandbox connection.",
      status: "error",
    });
    expect(rows[0]).toMatchObject({ status: "error" });
    expect(mocked.sandboxCreate).not.toHaveBeenCalled();
    expect(mocked.e2bCreate).not.toHaveBeenCalled();
    expect(mocked.daytonaClient).not.toHaveBeenCalled();
  });

  it("gives up on a sandbox that never starts, then stops it if it arrives late", async () => {
    vi.useFakeTimers();
    const rows: DeviceAuthFlowRow[] = [];
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));
    const late = Promise.withResolvers<unknown>();
    mocked.e2bCreate.mockReturnValue(late.promise);

    const pending = startCodexDeviceAuthFlow({
      connection: { credentials: { apiKey: "e2b-secret" }, provider: "e2b", revision: "rev-e2b" },
      userId: "user-1",
      workspaceId: "workspace-1",
    });
    await vi.advanceTimersByTimeAsync(DETACHED_SANDBOX_ACQUIRE_TIMEOUT_MS);
    const snapshot = await pending;

    expect(snapshot).toMatchObject({ error: SANDBOX_TIMEOUT_MESSAGE, status: "error" });
    expect(rows[0]).toMatchObject({ error: SANDBOX_TIMEOUT_MESSAGE, status: "error" });
    const createOptions = mocked.e2bCreate.mock.calls[0]![0] as { signal: AbortSignal };
    expect(createOptions.signal.aborted).toBe(true);

    const lateSandbox = { kill: vi.fn(), sandboxId: "e2b-late" };
    late.resolve(lateSandbox);
    await vi.waitFor(() => expect(lateSandbox.kill).toHaveBeenCalledOnce());
  });

  it("stops the sandbox before deleting a consumed flow", async () => {
    const rows: DeviceAuthFlowRow[] = [
      buildFlowRow({
        encrypted_auth_json: "encrypted:{}",
        sandbox_connection_revision: "revision-e2b",
        sandbox_id: "e2b-sandbox-1",
        sandbox_provider: "e2b",
        status: "authenticated",
        workspace_id: "workspace-1",
      }),
    ];
    const admin = buildAdminMock(rows);
    mocked.createSupabaseAdminClient.mockReturnValue(admin);
    mocked.loadWorkspaceSandboxConnection.mockResolvedValue({
      connection: {
        credentials: { apiKey: "e2b-secret" },
        provider: "e2b",
        revision: "revision-e2b",
      },
    });
    mocked.e2bKill.mockResolvedValue(true);

    await expect(
      deleteCodexDeviceAuthFlow({ flowId: rows[0]!.id, userId: "user-1" }),
    ).resolves.toBe(true);

    expect(mocked.e2bKill).toHaveBeenCalledWith("e2b-sandbox-1", { apiKey: "e2b-secret" });
    expect(rows).toHaveLength(0);
  });

  it.each([
    [
      "its connection can't be loaded",
      () => mocked.loadWorkspaceSandboxConnection.mockRejectedValue(new Error("decrypt failed")),
    ],
    [
      "the provider refuses the stop",
      () => {
        mocked.loadWorkspaceSandboxConnection.mockResolvedValue({
          connection: {
            credentials: { apiKey: "e2b-secret" },
            provider: "e2b",
            revision: "revision-e2b",
          },
        });
        mocked.e2bKill.mockRejectedValue(new Error("503 e2b-secret unavailable"));
      },
    ],
  ])(
    "keeps a consumed flow's row for the reaper when %s, without its auth cache",
    async (_case, arrange) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      onTestFinished(() => {
        warn.mockRestore();
        error.mockRestore();
      });
      const rows: DeviceAuthFlowRow[] = [
        buildFlowRow({
          encrypted_auth_json: "encrypted:{}",
          sandbox_connection_revision: "revision-e2b",
          sandbox_id: "e2b-sandbox-1",
          sandbox_provider: "e2b",
          status: "authenticated",
          workspace_id: "workspace-1",
        }),
      ];
      mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));
      arrange();

      await expect(
        deleteCodexDeviceAuthFlow({ flowId: rows[0]!.id, userId: "user-1" }),
      ).resolves.toBe(true);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        encrypted_auth_json: null,
        sandbox_connection_revision: "revision-e2b",
        sandbox_id: "e2b-sandbox-1",
        sandbox_provider: "e2b",
        workspace_id: "workspace-1",
      });
      // Provider errors are logged with the connection's credentials redacted.
      for (const call of error.mock.calls) expect(JSON.stringify(call)).not.toContain("e2b-secret");
      await expect(
        consumeAuthenticatedCodexDeviceAuthFlow({ flowId: rows[0]!.id, userId: "user-1" }),
      ).resolves.toBeNull();
    },
  );

  it("expires unconsumed authenticated flows after their TTL", async () => {
    const rows: DeviceAuthFlowRow[] = [
      buildFlowRow({
        encrypted_auth_json: "encrypted:{}",
        expires_at: "2000-01-01T00:00:00.000Z",
        status: "authenticated",
      }),
    ];
    const sandbox = {
      name: "sandbox-1",
      stop: vi.fn(),
    };
    mocked.createSupabaseAdminClient.mockReturnValue(buildAdminMock(rows));
    mocked.sandboxGet.mockResolvedValue(sandbox);

    const snapshot = await getCodexDeviceAuthFlowSnapshot({
      flowId: FLOW_ID,
      userId: "user-1",
    });

    expect(snapshot).toMatchObject({ status: "expired" });
    expect(rows[0]).toMatchObject({
      encrypted_auth_json: null,
      status: "expired",
    });
  });
});

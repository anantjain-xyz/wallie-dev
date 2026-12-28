import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => {
  class FileNotFoundError extends Error {}
  class SandboxNotFoundError extends Error {}
  class CommandExitError extends Error {
    exitCode = 1;
    stderr = "failed";
    stdout = "";
  }
  return {
    CommandExitError,
    FileNotFoundError,
    SandboxNotFoundError,
    getInfo: vi.fn(),
    connect: vi.fn(),
    kill: vi.fn(),
    create: vi.fn(),
    list: vi.fn(),
    prepare: vi.fn(),
  };
});

vi.mock("e2b", () => ({
  CommandExitError: mocked.CommandExitError,
  FileNotFoundError: mocked.FileNotFoundError,
  SandboxNotFoundError: mocked.SandboxNotFoundError,
  Sandbox: {
    getInfo: mocked.getInfo,
    connect: mocked.connect,
    kill: mocked.kill,
    create: mocked.create,
    list: mocked.list,
  },
}));

vi.mock("./setup", () => ({ prepareSessionSandbox: mocked.prepare }));

import {
  createE2BSessionSandbox,
  e2bSandboxDriver,
  hasRecoverableE2BSandboxSource,
  listRunningE2BSandboxes,
  stopE2BSandboxById,
  validateE2BConnection,
} from "./e2b";
import type { CreateSessionSandboxInput, SandboxConnection } from "./types";

const connection: Extract<SandboxConnection, { provider: "e2b" }> = {
  credentials: { apiKey: "e2b_secret" },
  provider: "e2b",
  revision: "revision-1",
};

function request(overrides: Partial<CreateSessionSandboxInput> = {}): CreateSessionSandboxInput {
  return {
    agentProvider: "codex",
    baseBranch: "main",
    branch: "wallie/test",
    installationToken: "gh_secret",
    repoFullName: "acme/app",
    sessionId: "session-1",
    workspaceId: "workspace-1",
    ...overrides,
  };
}

function e2bSandbox() {
  const commandKill = vi.fn();
  const command = {
    kill: commandKill,
    stderr: "warn",
    stdout: "hello",
    wait: vi.fn().mockResolvedValue({ exitCode: 0, stderr: "warn", stdout: "hello" }),
  };
  const run = vi.fn(
    async (
      commandText: string,
      options?: { onStderr?: (data: string) => void; onStdout?: (data: string) => void },
    ) => {
      if (commandText.startsWith("chmod ")) return { exitCode: 0, stderr: "", stdout: "" };
      options?.onStdout?.("hello");
      options?.onStderr?.("warn");
      return command;
    },
  );
  const sandbox = {
    commands: { run },
    files: {
      read: vi.fn().mockResolvedValue("contents"),
      write: vi.fn(),
    },
    kill: vi.fn(),
    sandboxId: "e2b-sandbox-1",
  };
  return { command, commandKill, run, sandbox };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.prepare.mockResolvedValue(undefined);
  mocked.kill.mockResolvedValue(true);
});

describe("E2B sandbox driver", () => {
  it("creates with Wallie metadata and timeout policy", async () => {
    const fixture = e2bSandbox();
    mocked.create.mockResolvedValue(fixture.sandbox);
    const onSandboxCreated = vi.fn();

    const handle = await createE2BSessionSandbox(
      request({ onSandboxCreated, ownerId: "run-1", timeoutMs: 90_000 }),
      connection,
    );

    expect(handle.id).toBe("e2b-sandbox-1");
    expect(mocked.create).toHaveBeenCalledWith(
      expect.objectContaining({
        lifecycle: { onTimeout: "kill" },
        metadata: {
          wallie_owner_id: "run-1",
          wallie_session_id: "session-1",
          wallie_workspace_id: "workspace-1",
        },
        timeoutMs: 90_000,
      }),
    );
    expect(onSandboxCreated).toHaveBeenCalledWith({
      provider: "e2b",
      sandboxId: "e2b-sandbox-1",
    });
    expect(mocked.prepare).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "e2b", repoAlreadyCloned: false }),
    );
  });

  it("creates session and utility sandboxes from the connection's template", async () => {
    const templated = {
      ...connection,
      credentials: { ...connection.credentials, template: "wallie-8gb" },
    };
    mocked.create.mockResolvedValue(e2bSandbox().sandbox);

    await createE2BSessionSandbox(request({ timeoutMs: 90_000 }), templated);
    await e2bSandboxDriver.createUtility!(
      {
        onSandboxCreated: vi.fn(),
        ownerId: "check-1",
        timeoutMs: 60_000,
        workspaceId: "workspace-1",
      },
      templated,
    );

    expect(mocked.create).toHaveBeenNthCalledWith(
      1,
      "wallie-8gb",
      expect.objectContaining({ apiKey: "e2b_secret", timeoutMs: 90_000 }),
    );
    expect(mocked.create).toHaveBeenNthCalledWith(
      2,
      "wallie-8gb",
      expect.objectContaining({ apiKey: "e2b_secret", timeoutMs: 60_000 }),
    );
  });

  it("preserves command arguments and replays cached logs and output", async () => {
    const fixture = e2bSandbox();
    mocked.create.mockResolvedValue(fixture.sandbox);
    const handle = await createE2BSessionSandbox(request(), connection);
    const process = await handle.exec("node", ["-e", "console.log('a b')"]);

    expect(fixture.run).toHaveBeenCalledWith(
      `'node' '-e' 'console.log('"'"'a b'"'"')'`,
      expect.objectContaining({ background: true, cwd: "/home/user/wallie/repo", timeoutMs: 0 }),
    );
    expect(await process.output()).toEqual({ stderr: "warn", stdout: "hello" });
    expect(await process.exitCode).toBe(0);
    const logs = [];
    for await (const entry of process.logs()) logs.push(entry);
    expect(logs).toEqual([
      { data: "hello", stream: "stdout" },
      { data: "warn", stream: "stderr" },
    ]);
  });

  it("does not emit an unhandled rejection when the stream drops before exitCode is awaited", async () => {
    const fixture = e2bSandbox();
    fixture.command.wait.mockRejectedValue(new Error("terminated"));
    mocked.create.mockResolvedValue(fixture.sandbox);
    const handle = await createE2BSessionSandbox(request(), connection);

    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", onUnhandled);
    try {
      const proc = await handle.exec("codex", ["exec"]);
      // The agent runners drain logs to completion before awaiting exitCode.
      for await (const _ of proc.logs()) void _;
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
      await expect(proc.exitCode).rejects.toThrow("terminated");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("supports file modes, missing files, abort, and idempotent destruction", async () => {
    const fixture = e2bSandbox();
    mocked.create.mockResolvedValue(fixture.sandbox);
    const controller = new AbortController();
    controller.abort();
    const handle = await createE2BSessionSandbox(request(), connection);
    const process = await handle.exec("sleep", ["10"], { signal: controller.signal });
    await vi.waitFor(() => expect(fixture.commandKill).toHaveBeenCalledTimes(1));
    await process.exitCode;

    await handle.writeFile("/tmp/mode", "secret", { mode: 0o600 });
    expect(fixture.sandbox.files.write).toHaveBeenCalledWith("/tmp/mode", "secret");
    expect(fixture.run).toHaveBeenCalledWith("chmod '600' '/tmp/mode'");
    fixture.sandbox.files.read.mockRejectedValueOnce(new mocked.FileNotFoundError());
    expect(await handle.readFile("/missing")).toBeNull();

    await handle.stop();
    await handle.stop();
    expect(fixture.sandbox.kill).toHaveBeenCalledTimes(1);
  });

  it("logs a failed stop without the provider's message and does not throw", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fixture = e2bSandbox();
    mocked.create.mockResolvedValue(fixture.sandbox);
    const handle = await createE2BSessionSandbox(request(), connection);
    fixture.sandbox.kill.mockRejectedValueOnce(
      Object.assign(new Error("bad key synthetic-secret"), { statusCode: 401 }),
    );

    await expect(handle.stop()).resolves.toBeUndefined();

    expect(log).toHaveBeenCalledExactlyOnceWith("[sandbox] failed to stop sandbox", {
      errorName: "Error",
      provider: "e2b",
      sandboxId: handle.id,
      status: 401,
    });
    log.mockRestore();
  });

  it("cleans up when setup fails and supports validation/list/stop", async () => {
    const fixture = e2bSandbox();
    mocked.create.mockResolvedValue(fixture.sandbox);
    mocked.prepare.mockRejectedValueOnce(new Error("setup failed"));
    await expect(createE2BSessionSandbox(request(), connection)).rejects.toThrow("setup failed");
    expect(fixture.sandbox.kill).toHaveBeenCalledTimes(1);

    const paginator = {
      hasNext: true,
      nextItems: vi.fn(async function (this: { hasNext: boolean }) {
        this.hasNext = false;
        return [
          {
            sandboxId: "e2b-running",
            startedAt: new Date("2026-07-21T12:00:00Z"),
            state: "running",
          },
        ];
      }),
    };
    mocked.list.mockReturnValue(paginator);
    expect(await validateE2BConnection(connection)).toEqual({ ok: true });
    mocked.list.mockReturnValue(paginator);
    paginator.hasNext = true;
    expect(await listRunningE2BSandboxes(connection, { workspaceId: "workspace-1" })).toEqual([
      {
        createdAt: Date.parse("2026-07-21T12:00:00Z"),
        id: "e2b-running",
        status: "running",
      },
    ]);
    await stopE2BSandboxById("e2b-running", connection);
    expect(mocked.kill).toHaveBeenCalledWith("e2b-running", { apiKey: "e2b_secret" });
    expect(mocked.connect).not.toHaveBeenCalled();
  });

  it("does not read an unrelated error that mentions 404 as an already stopped sandbox", async () => {
    const error = new Error("404 in an unrelated error");
    mocked.kill.mockRejectedValueOnce(error);
    await expect(stopE2BSandboxById("e2b-running", connection)).rejects.toBe(error);
  });
});

describe("E2B retained source inspection", () => {
  it.each(["running", "paused", "unknown"])(
    "retains %s source without resuming it",
    async (state) => {
      mocked.getInfo.mockResolvedValue({ state });
      expect(await hasRecoverableE2BSandboxSource("sandbox-1", connection)).toBe(true);
      expect(mocked.connect).not.toHaveBeenCalled();
      expect(mocked.kill).not.toHaveBeenCalled();
    },
  );
  it("releases only provider-confirmed absence", async () => {
    mocked.getInfo.mockRejectedValue(new mocked.SandboxNotFoundError());
    expect(await hasRecoverableE2BSandboxSource("sandbox-1", connection)).toBe(false);
    mocked.getInfo.mockRejectedValue(new Error("Unauthorized"));
    await expect(hasRecoverableE2BSandboxSource("sandbox-1", connection)).rejects.toThrow(
      "Unauthorized",
    );
  });
});

it("finds only exact lost-create metadata without resuming E2B sandboxes", async () => {
  const identity = { operationId: "operation-1", workspaceId: "workspace-1" };
  const metadata = { wallie_acquisition_id: "operation-1", wallie_workspace_id: "workspace-1" };
  mocked.list.mockReturnValue({
    hasNext: false,
    nextItems: vi.fn().mockResolvedValue([
      { sandboxId: "exact", metadata },
      { sandboxId: "foreign", metadata: { ...metadata, wallie_workspace_id: "other" } },
    ]),
  });

  await expect(e2bSandboxDriver.findAcquisition(identity, connection)).resolves.toEqual(["exact"]);
  expect(mocked.list).toHaveBeenCalledWith({
    apiKey: "e2b_secret",
    limit: 10,
    query: { metadata, state: ["running", "paused"] },
  });
  expect(mocked.connect).not.toHaveBeenCalled();
});

describe("E2B detached sandboxes", () => {
  function detachedSandbox(files: Record<string, string>) {
    const run = vi.fn().mockResolvedValue({ exitCode: 0, stderr: "", stdout: "" });
    const read = vi.fn(async (path: string) => {
      const suffix = Object.keys(files).find((key) => path.endsWith(key));
      if (suffix === undefined) throw new mocked.FileNotFoundError(path);
      return files[suffix]!;
    });
    return { commands: { run }, files: { read }, kill: vi.fn(), sandboxId: "e2b-detached-1" };
  }

  it("boots from the base template with the caller's environment and labels", async () => {
    const sandbox = detachedSandbox({});
    mocked.create.mockResolvedValue(sandbox);

    const signal = new AbortController().signal;
    const handle = await e2bSandboxDriver.createDetached(
      {
        env: (home) => ({ CI: "1", TOOL_HOME: `${home}/.tool` }),
        labels: { wallie_workspace_id: "workspace-1" },
        signal,
        timeoutMs: 660_000,
      },
      { ...connection, credentials: { apiKey: "e2b_secret", template: "custom-template" } },
    );

    expect(mocked.create).toHaveBeenCalledWith({
      apiKey: "e2b_secret",
      envs: { CI: "1", TOOL_HOME: "/home/user/.tool" },
      lifecycle: { onTimeout: "kill" },
      metadata: { wallie_workspace_id: "workspace-1" },
      signal,
      timeoutMs: 660_000,
    });
    expect(handle).toMatchObject({ homePath: "/home/user", id: "e2b-detached-1" });
  });

  it("starts file-backed commands that a reattached handle can follow", async () => {
    const started = detachedSandbox({});
    mocked.create.mockResolvedValue(started);
    const handle = await e2bSandboxDriver.createDetached(
      { env: () => ({}), labels: {}, timeoutMs: 60_000 },
      connection,
    );

    const command = await handle.startCommand({
      args: ["-lc", "echo hi"],
      cmd: "bash",
      cwd: "/home/user",
      env: { CI: "1" },
    });

    const [script, options] = started.commands.run.mock.calls[0]!;
    expect(script).toContain(`nohup sh -c `);
    expect(script).toContain(`/tmp/wallie-codex-auth/${command.id}.log`);
    expect(options).toEqual({ cwd: "/home/user", envs: { CI: "1" }, timeoutMs: 30_000 });
    expect(command).toMatchObject({ exitCode: null, outputIsSnapshot: true });

    const attached = detachedSandbox({ ".log": "hello\n", ".exit": "0" });
    mocked.connect.mockResolvedValue(attached);
    const reattached = await e2bSandboxDriver.attachDetached("e2b-detached-1", connection);
    expect(mocked.connect).toHaveBeenCalledWith("e2b-detached-1", { apiKey: "e2b_secret" });

    const followed = await reattached.getCommand(command.id);
    const logs: string[] = [];
    for await (const entry of followed.logs()) logs.push(entry.data);
    expect(logs).toEqual(["hello\n"]);
    expect((await followed.wait()).exitCode).toBe(0);
    expect(await followed.output()).toBe("hello\n");
    expect(attached.files.read).toHaveBeenCalledWith(`/tmp/wallie-codex-auth/${command.id}.exit`);

    await expect(reattached.readFile("/home/user/missing.json")).resolves.toBeNull();
    await reattached.close();
    expect(attached.kill).not.toHaveBeenCalled();
    await reattached.stop();
    expect(attached.kill).toHaveBeenCalledTimes(1);
  });

  it("reports a launcher that fails to start", async () => {
    const sandbox = detachedSandbox({});
    sandbox.commands.run.mockRejectedValue(
      Object.assign(new mocked.CommandExitError(), { stderr: "no shell" }),
    );
    mocked.create.mockResolvedValue(sandbox);
    const handle = await e2bSandboxDriver.createDetached(
      { env: () => ({}), labels: {}, timeoutMs: 60_000 },
      connection,
    );

    await expect(
      handle.startCommand({ args: [], cmd: "true", cwd: "/home/user", env: {} }),
    ).rejects.toThrow("no shell");
  });
});

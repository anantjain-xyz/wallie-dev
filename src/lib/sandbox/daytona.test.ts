import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => {
  class DaytonaNotFoundError extends Error {}
  return {
    Daytona: Object.assign(vi.fn(), { createAxiosInstance: vi.fn() }),
    DaytonaNotFoundError,
    prepare: vi.fn(),
  };
});

vi.mock("@daytona/sdk", () => ({
  Daytona: mocked.Daytona,
  DaytonaNotFoundError: mocked.DaytonaNotFoundError,
}));

// Vitest cannot fake this module's timers, so wait with the global timer, which it can.
vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: (ms: number, value: unknown, { signal }: { signal: AbortSignal }) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms, value);
      signal.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)));
    }),
}));

vi.mock("./setup", () => ({ prepareSessionSandbox: mocked.prepare }));

import {
  createDaytonaSessionSandbox,
  daytonaSandboxDriver,
  hasRecoverableDaytonaSandboxSource,
  listRunningDaytonaSandboxes,
  stopDaytonaSandboxById,
  validateDaytonaConnection,
} from "./daytona";
import { outboundWebSocketTrace } from "./outbound-websocket";
import type { CreateSessionSandboxInput, SandboxConnection } from "./types";

const connection: Extract<SandboxConnection, { provider: "daytona" }> = {
  credentials: {
    apiKey: "daytona_secret",
    apiUrl: "https://daytona.acme.test/api",
    target: "us",
  },
  provider: "daytona",
  revision: "revision-1",
};

function request(overrides: Partial<CreateSessionSandboxInput> = {}): CreateSessionSandboxInput {
  return {
    agentProvider: "claude-code",
    baseBranch: "main",
    branch: "wallie/test",
    installationToken: "gh_secret",
    repoFullName: "acme/app",
    sessionId: "session-1",
    workspaceId: "workspace-1",
    ...overrides,
  };
}

function fixture() {
  const deleteSession = vi.fn().mockResolvedValue(undefined);
  const executeCommand = vi.fn().mockResolvedValue({ exitCode: 0, result: "" });
  const executeSessionCommand = vi.fn().mockResolvedValue({ cmdId: "command-1" });
  const getSessionCommand = vi.fn().mockResolvedValue({ exitCode: 0 });
  const getSessionCommandLogs = vi.fn(
    async (
      _sessionId: string,
      _commandId: string,
      onStdout?: (data: string) => void,
      onStderr?: (data: string) => void,
    ) => {
      if (onStdout || onStderr) {
        onStdout?.("hello");
        onStderr?.("warn");
        return undefined;
      }
      return { stderr: "warn", stdout: "hello" };
    },
  );
  const sandbox = {
    createdAt: "2026-07-21T12:00:00Z",
    delete: vi.fn(),
    fs: {
      downloadFile: vi.fn().mockResolvedValue(Buffer.from("contents")),
      uploadFile: vi.fn(),
    },
    id: "daytona-sandbox-1",
    process: {
      createSession: vi.fn(),
      deleteSession,
      executeCommand,
      executeSessionCommand,
      getSessionCommand,
      getSessionCommandLogs,
    },
    state: "started",
  };
  const dispose = vi.fn();
  const client = {
    [Symbol.asyncDispose]: dispose,
    create: vi.fn().mockResolvedValue(sandbox),
    delete: vi.fn(),
    get: vi.fn().mockResolvedValue(sandbox),
    list: vi.fn(),
  };
  mocked.Daytona.mockImplementation(function MockDaytona() {
    return client;
  });
  return { client, deleteSession, dispose, executeCommand, executeSessionCommand, sandbox };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocked.prepare.mockResolvedValue(undefined);
});

describe("Daytona sandbox driver", () => {
  it("creates the requested Node resources, labels, and destructive TTL", async () => {
    const { client } = fixture();
    const onSandboxCreated = vi.fn();
    const handle = await createDaytonaSessionSandbox(
      request({ onSandboxCreated, ownerId: "run-1", timeoutMs: 20 * 60_000 }),
      connection,
    );

    expect(mocked.Daytona).toHaveBeenCalledWith({
      apiKey: "daytona_secret",
      apiUrl: "https://daytona.acme.test/api",
      target: "us",
    });
    expect(client.create).toHaveBeenCalledWith(
      expect.objectContaining({
        autoStopInterval: 0,
        ephemeral: true,
        image: "node:22-bookworm",
        labels: {
          wallie_owner_id: "run-1",
          wallie_session_id: "session-1",
          wallie_workspace_id: "workspace-1",
        },
        resources: { cpu: 2, disk: 10, memory: 4 },
        ttlMinutes: 30,
      }),
      { timeout: 1200 },
    );
    expect(handle.id).toBe("daytona-sandbox-1");
    expect(onSandboxCreated).toHaveBeenCalledWith({
      provider: "daytona",
      sandboxId: "daytona-sandbox-1",
    });
  });

  it("caps provisioning below the acquire deadline without shortening runtime TTL", async () => {
    const { client } = fixture();
    const handle = await createDaytonaSessionSandbox(
      request({ timeoutMs: 2 * 60 * 60_000 }),
      connection,
    );

    expect(client.create).toHaveBeenCalledWith(expect.objectContaining({ ttlMinutes: 130 }), {
      timeout: 30 * 60,
    });

    await handle.stop();
  });

  it("streams and caches asynchronous session output with safe command joining", async () => {
    const { deleteSession, executeSessionCommand } = fixture();
    const handle = await createDaytonaSessionSandbox(request(), connection);
    const process = await handle.exec("node", ["-e", "console.log('a b')"], {
      env: { VALUE: "x y" },
    });

    expect(executeSessionCommand).toHaveBeenCalledWith(
      expect.stringMatching(/^wallie-/),
      expect.objectContaining({
        command: `cd '/home/daytona/wallie/repo' && env VALUE='x y' 'node' '-e' 'console.log('"'"'a b'"'"')'`,
        runAsync: true,
        suppressInputEcho: true,
      }),
    );
    expect(await process.exitCode).toBe(0);
    expect(await process.output()).toEqual({ stderr: "warn", stdout: "hello" });
    const logs = [];
    for await (const entry of process.logs()) logs.push(entry);
    expect(logs).toEqual([
      { data: "hello", stream: "stdout" },
      { data: "warn", stream: "stderr" },
    ]);
    expect(deleteSession).toHaveBeenCalledTimes(1);
  });

  describe("when the log stream ends before the command", () => {
    // The SDK resolves its log promise on any socket close, and the provider
    // omits exitCode while the command runs.
    function droppedStream(streamed: string, onDrop?: () => void) {
      const { deleteSession, sandbox } = fixture();
      let exited = false;
      const deletions: string[] = [];
      deleteSession.mockImplementation(async () => {
        deletions.push(exited ? "after exit" : "while running");
      });
      sandbox.process.getSessionCommandLogs.mockImplementation(
        async (_sessionId, _commandId, onStdout) => {
          if (onStdout) {
            onStdout(streamed);
            onDrop?.();
            return undefined;
          }
          return { stderr: "", stdout: exited ? "première\nresult\n" : "première\n" };
        },
      );
      const finishAfter = (reads: number) => {
        sandbox.process.getSessionCommand.mockImplementation(async () => {
          exited = --reads <= 0;
          return exited ? { exitCode: 0 } : { exitCode: undefined };
        });
      };
      finishAfter(3);
      return { deletions, finishAfter, sandbox };
    }

    async function observe(streamed: string, onDrop?: () => void) {
      const { deletions } = droppedStream(streamed, onDrop);
      const handle = await createDaytonaSessionSandbox(request(), connection);
      const command = await handle.exec("codex", ["exec"]);
      let logs = "";
      for await (const entry of command.logs()) logs += entry.data;
      return {
        deletions,
        exitCode: await command.exitCode,
        logs,
        stdout: (await command.output()).stdout,
      };
    }

    it("waits for the exit code and replays the output the stream missed", async () => {
      expect(await observe("première\n")).toEqual({
        deletions: ["after exit"],
        exitCode: 0,
        logs: "première\nresult\n",
        stdout: "première\nresult\n",
      });
    });

    it("replays from a character that the closing stream cut in half", async () => {
      expect((await observe("premi\uFFFD")).logs).toBe("premi\uFFFDère\nresult\n");
    });

    it("survives a socket that fails midstream instead of closing", async () => {
      expect(
        await observe("première\n", () => {
          outboundWebSocketTrace.getStore()!.failure = { phase: "midstream" };
          throw new Error("WebSocket error");
        }),
      ).toMatchObject({
        deletions: ["after exit"],
        exitCode: 0,
        logs: "première\nresult\n",
      });
    });

    it("stops waiting when the caller aborts", async () => {
      const { finishAfter, sandbox } = droppedStream("première\n");
      finishAfter(Infinity);
      const handle = await createDaytonaSessionSandbox(request(), connection);
      const attempt = new AbortController();
      const command = await handle.exec("codex", ["exec"], { signal: attempt.signal });
      await vi.waitFor(() =>
        expect(sandbox.process.getSessionCommand.mock.calls.length).toBeGreaterThan(1),
      );
      attempt.abort();
      expect(await command.exitCode).toBe(137);
      const reads = sandbox.process.getSessionCommand.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(sandbox.process.getSessionCommand).toHaveBeenCalledTimes(reads);
    });

    it.each(["status", "output"] as const)(
      "stops at once when the caller aborts during a %s request",
      async (pending) => {
        const { finishAfter, sandbox } = droppedStream("première\n");
        finishAfter(1);
        const answer = Promise.withResolvers<unknown>();
        const logs = sandbox.process.getSessionCommandLogs.getMockImplementation()!;
        const asked = vi.fn(() => answer.promise as never);
        if (pending === "status") sandbox.process.getSessionCommand.mockImplementation(asked);
        else
          sandbox.process.getSessionCommandLogs.mockImplementation((...args) =>
            args[2] ? logs(...args) : asked(),
          );
        const handle = await createDaytonaSessionSandbox(request(), connection);
        const attempt = new AbortController();
        const command = await handle.exec("codex", ["exec"], { signal: attempt.signal });
        await vi.waitFor(() => expect(asked).toHaveBeenCalled());
        attempt.abort();
        const outcome = await Promise.race([
          command.exitCode,
          new Promise((resolve) => setTimeout(() => resolve("still waiting"), 200)),
        ]);
        answer.resolve(pending === "status" ? { exitCode: 0 } : { stderr: "", stdout: "late" });
        expect(outcome).toBe(137);
        expect(await command.exitCode).toBe(137);
      },
    );

    it.each([
      ["a gateway error", Object.assign(new Error("Bad gateway"), { statusCode: 502 })],
      ["a rate limit", Object.assign(new Error("Too many requests"), { statusCode: 429 })],
      ["a lost connection", new Error("socket hang up")],
    ])(
      "keeps following a live command when its status request meets %s",
      async (_name, failure) => {
        const { deletions, sandbox } = droppedStream("première\n");
        sandbox.process.getSessionCommand
          .mockRejectedValueOnce(failure)
          .mockRejectedValueOnce(failure);
        const handle = await createDaytonaSessionSandbox(request(), connection);
        const command = await handle.exec("codex", ["exec"]);
        expect(await command.exitCode).toBe(0);
        expect((await command.output()).stdout).toBe("première\nresult\n");
        expect(deletions).toEqual(["after exit"]);
      },
    );

    describe("while every status request fails", () => {
      beforeEach(() => void vi.useFakeTimers());
      afterEach(() => void vi.useRealTimers());

      const second = 1_000;
      const failAfter = (ms: number) => () =>
        new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error("socket hang up")), ms);
        });

      async function follow(sandbox: ReturnType<typeof fixture>["sandbox"], failMs: number) {
        sandbox.process.getSessionCommand.mockImplementation(failAfter(failMs));
        const handle = await createDaytonaSessionSandbox(request(), connection);
        const command = await handle.exec("codex", ["exec"]);
        const settled = vi.fn();
        void command.exitCode.then(settled, settled);
        return { command, settled };
      }

      it.each([
        ["at once", 0, 63],
        ["only after hanging for almost 30 seconds", 29 * second, 120],
      ])(
        "gives up after a minute of failures, when requests fail %s",
        async (_name, failMs, latestSeconds) => {
          const { deletions, sandbox } = droppedStream("première\n");
          const { command, settled } = await follow(sandbox, failMs);
          await vi.advanceTimersByTimeAsync(59 * second);
          expect(settled).not.toHaveBeenCalled();
          expect(deletions).toEqual([]);
          await vi.advanceTimersByTimeAsync((latestSeconds - 59) * second);
          expect(settled).toHaveBeenCalledOnce();
          await expect(command.exitCode).rejects.toThrow("Daytona command status failed");
          expect(deletions).toEqual(["while running"]);
        },
      );

      it("counts each outage on its own once a request gets through", async () => {
        const { deletions, finishAfter, sandbox } = droppedStream("première\n");
        const { command, settled } = await follow(sandbox, 0);
        for (let outage = 0; outage < 3; outage += 1) {
          await vi.advanceTimersByTimeAsync(50 * second);
          expect(settled).not.toHaveBeenCalled();
          finishAfter(Infinity);
          await vi.advanceTimersByTimeAsync(3 * second);
          sandbox.process.getSessionCommand.mockImplementation(failAfter(0));
        }
        finishAfter(1);
        await vi.advanceTimersByTimeAsync(3 * second);
        expect(await command.exitCode).toBe(0);
        expect(deletions).toEqual(["after exit"]);
      });
    });

    it("gives up at once when Daytona no longer knows the command", async () => {
      const { sandbox } = droppedStream("première\n");
      sandbox.process.getSessionCommand.mockRejectedValue(
        Object.assign(new Error("gone"), { statusCode: 404 }),
      );
      const handle = await createDaytonaSessionSandbox(request(), connection);
      const command = await handle.exec("codex", ["exec"]);
      await expect(command.exitCode).rejects.toThrow("HTTP 404");
      expect(sandbox.process.getSessionCommand).toHaveBeenCalledTimes(1);
    });

    it("gives up when the command outlives the sandbox deadline", async () => {
      droppedStream("première\n").finishAfter(Infinity);
      const handle = await createDaytonaSessionSandbox(request({ timeoutMs: 300 }), connection);
      const command = await handle.exec("codex", ["exec"]);
      await expect(command.exitCode).rejects.toMatchObject({ name: "TimeoutError" });
    });
  });

  it("logs a failed stop without the provider's message and does not throw", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { sandbox } = fixture();
    const handle = await createDaytonaSessionSandbox(request(), connection);
    sandbox.delete.mockRejectedValueOnce(
      Object.assign(new Error("bad key synthetic-secret"), { statusCode: 401 }),
    );

    await expect(handle.stop()).resolves.toBeUndefined();

    expect(log).toHaveBeenCalledExactlyOnceWith("[sandbox] failed to stop sandbox", {
      errorName: "Error",
      provider: "daytona",
      sandboxId: handle.id,
      status: 401,
    });
    log.mockRestore();
  });

  it("supports files, idempotent deletion, validation, listing, and cleanup by id", async () => {
    const { dispose, executeCommand, sandbox } = fixture();
    const handle = await createDaytonaSessionSandbox(request(), connection);
    await handle.writeFile("/tmp/mode", "secret", { mode: 0o600 });
    expect(sandbox.fs.uploadFile).toHaveBeenCalledWith(Buffer.from("secret"), "/tmp/mode");
    expect(executeCommand).toHaveBeenCalledWith("chmod '600' '/tmp/mode'");
    sandbox.fs.downloadFile.mockRejectedValueOnce(new mocked.DaytonaNotFoundError());
    expect(await handle.readFile("/missing")).toBeNull();
    await handle.stop();
    await handle.stop();
    expect(sandbox.delete).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(1);

    const validation = fixture();
    validation.client.list.mockReturnValue(
      (async function* () {
        yield validation.sandbox;
      })(),
    );
    expect(await validateDaytonaConnection(connection)).toEqual({ ok: true });
    expect(validation.dispose).toHaveBeenCalledTimes(1);

    const listing = fixture();
    listing.client.list.mockReturnValue(
      (async function* () {
        yield listing.sandbox;
      })(),
    );
    expect(await listRunningDaytonaSandboxes(connection, { workspaceId: "workspace-1" })).toEqual([
      {
        createdAt: Date.parse("2026-07-21T12:00:00Z"),
        id: "daytona-sandbox-1",
        status: "running",
      },
    ]);
    expect(listing.client.list).toHaveBeenCalledWith({
      labels: { wallie_workspace_id: "workspace-1" },
      limit: 100,
    });
    expect(listing.dispose).toHaveBeenCalledTimes(1);

    const cleanup = fixture();
    await stopDaytonaSandboxById("daytona-sandbox-1", connection);
    expect(cleanup.client.get).toHaveBeenCalledWith("daytona-sandbox-1");
    expect(cleanup.client.delete).toHaveBeenCalledWith(cleanup.sandbox, 60, true);
    expect(cleanup.dispose).toHaveBeenCalledTimes(1);
  });

  it("deletes the sandbox and disposes the client when setup fails", async () => {
    const { dispose, sandbox } = fixture();
    mocked.prepare.mockRejectedValueOnce(new Error("setup failed"));
    await expect(createDaytonaSessionSandbox(request(), connection)).rejects.toThrow(
      "setup failed",
    );
    expect(sandbox.delete).toHaveBeenCalledWith(60, true);
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

describe("Daytona retained source inspection", () => {
  it.each(["started", "starting", "stopped", "paused", "archived", "error", "unknown"])(
    "retains %s source without changing its lifecycle",
    async (state) => {
      const f = fixture();
      f.sandbox.state = state;
      expect(await hasRecoverableDaytonaSandboxSource("sandbox-1", connection)).toBe(true);
      expect(f.client.delete).not.toHaveBeenCalled();
      expect(f.dispose).toHaveBeenCalledOnce();
    },
  );
  it("releases only provider-confirmed absence and disposes after errors", async () => {
    const f = fixture();
    f.client.get.mockRejectedValue(new mocked.DaytonaNotFoundError());
    expect(await hasRecoverableDaytonaSandboxSource("sandbox-1", connection)).toBe(false);
    f.client.get.mockRejectedValue(new Error("Unauthorized"));
    await expect(hasRecoverableDaytonaSandboxSource("sandbox-1", connection)).rejects.toThrow(
      "Unauthorized",
    );
    expect(f.dispose).toHaveBeenCalledTimes(2);
  });
});

it("uses Daytona name lookup and checks both immutable owner labels", async () => {
  const f = fixture();
  const identity = { operationId: "operation-1", workspaceId: "workspace-1" };
  f.client.get.mockResolvedValueOnce({
    id: "exact",
    name: "wallie-operation-1",
    labels: { wallie_acquisition_id: "operation-1", wallie_workspace_id: "workspace-1" },
    state: "archived",
  });
  await expect(daytonaSandboxDriver.findAcquisition(identity, connection)).resolves.toEqual([
    "exact",
  ]);
  expect(f.client.get).toHaveBeenCalledWith("wallie-operation-1");

  f.client.get.mockResolvedValueOnce({
    ...f.sandbox,
    id: "foreign",
    name: "wallie-operation-1",
    labels: { wallie_acquisition_id: "operation-1", wallie_workspace_id: "other" },
  });
  await expect(daytonaSandboxDriver.findAcquisition(identity, connection)).rejects.toThrow(
    "different owner",
  );
});

describe("Daytona detached sandboxes", () => {
  it("boots an ephemeral Node sandbox with the caller's environment, labels, and TTL", async () => {
    const { client } = fixture();

    const handle = await daytonaSandboxDriver.createDetached(
      {
        env: (home) => ({ CI: "1", TOOL_HOME: `${home}/.tool` }),
        labels: { wallie_workspace_id: "workspace-1" },
        timeoutMs: 660_000,
      },
      connection,
    );

    expect(mocked.Daytona).toHaveBeenCalledWith({
      apiKey: "daytona_secret",
      apiUrl: "https://daytona.acme.test/api",
      target: "us",
    });
    expect(client.create).toHaveBeenCalledWith(
      {
        autoStopInterval: 0,
        ephemeral: true,
        envVars: { CI: "1", TOOL_HOME: "/home/daytona/.tool" },
        image: "node:22-bookworm",
        labels: { wallie_workspace_id: "workspace-1" },
        resources: { cpu: 2, disk: 10, memory: 4 },
        ttlMinutes: 11,
      },
      { timeout: 60 },
    );
    expect(handle).toMatchObject({ homePath: "/home/daytona", id: "daytona-sandbox-1" });
  });

  it("releases the client when the sandbox cannot be created or found", async () => {
    const { client, dispose } = fixture();
    client.create.mockRejectedValueOnce(new Error("quota"));
    await expect(
      daytonaSandboxDriver.createDetached(
        { env: () => ({}), labels: {}, timeoutMs: 60_000 },
        connection,
      ),
    ).rejects.toThrow("quota");
    client.get.mockRejectedValueOnce(new mocked.DaytonaNotFoundError());
    await expect(
      daytonaSandboxDriver.attachDetached("daytona-sandbox-1", connection),
    ).rejects.toBeInstanceOf(mocked.DaytonaNotFoundError);
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it("starts file-backed commands that a reattached handle can follow", async () => {
    const { client, dispose, executeCommand, sandbox } = fixture();
    const files: Record<string, string> = {};
    sandbox.fs.downloadFile.mockImplementation(async (path: string) => {
      const suffix = Object.keys(files).find((key) => path.endsWith(key));
      if (suffix === undefined) throw new mocked.DaytonaNotFoundError();
      return Buffer.from(files[suffix]!, "utf8");
    });
    const handle = await daytonaSandboxDriver.createDetached(
      { env: () => ({}), labels: {}, timeoutMs: 60_000 },
      connection,
    );

    const command = await handle.startCommand({
      args: ["-lc", "echo hi"],
      cmd: "bash",
      cwd: "/home/daytona",
      env: { CI: "1" },
    });
    const [script, cwd, env, timeout] = executeCommand.mock.calls[0]!;
    expect(script).toContain(`/tmp/wallie-codex-auth/${command.id}.exit`);
    expect([cwd, env, timeout]).toEqual(["/home/daytona", { CI: "1" }, 30]);
    expect(command.exitCode).toBeNull();
    await handle.close();
    await handle.close();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(sandbox.delete).not.toHaveBeenCalled();

    files[".log"] = "hello\n";
    files[".exit"] = "3";
    const reattached = await daytonaSandboxDriver.attachDetached("daytona-sandbox-1", connection);
    expect(client.get).toHaveBeenCalledWith("daytona-sandbox-1");
    const followed = await reattached.getCommand(command.id);
    expect((await followed.wait()).exitCode).toBe(3);
    expect(await followed.output()).toBe("hello\n");
    await expect(reattached.readFile("/home/daytona/missing.json")).resolves.toBeNull();

    sandbox.delete.mockRejectedValueOnce(new mocked.DaytonaNotFoundError());
    await reattached.stop();
    expect(sandbox.delete).toHaveBeenCalledWith(60, true);
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it("reports a launcher that fails to start", async () => {
    const { executeCommand } = fixture();
    executeCommand.mockResolvedValueOnce({ exitCode: 2, result: "no shell" });
    const handle = await daytonaSandboxDriver.createDetached(
      { env: () => ({}), labels: {}, timeoutMs: 60_000 },
      connection,
    );

    await expect(
      handle.startCommand({ args: [], cmd: "true", cwd: "/home/daytona", env: {} }),
    ).rejects.toThrow("no shell");
  });
});

import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createWorkspaceSessionSandbox } from "@/lib/workspaces/resource-operations";

import { daytonaSandboxDriver } from "./daytona";
import { e2bSandboxDriver } from "./e2b";
import { FakeSandbox } from "./fake";
import {
  SANDBOX_PROVIDER_IDS,
  type SandboxCheckoutMode,
  type SandboxConnection,
  type SandboxHandle,
  type SandboxProvider,
} from "./types";
import { vercelSandboxDriver } from "./vercel";

type Chunk = { data: string; stream: "stderr" | "stdout" };

/** One provider-side command. Subscribers see only what it writes after they attach. */
class RemoteProcess {
  readonly exited: Promise<number>;
  #exit!: (code: number) => void;
  readonly #subscribers = new Set<(chunk: Chunk) => void>();
  readonly #written: Chunk[] = [];

  constructor() {
    this.exited = new Promise((resolve) => (this.#exit = resolve));
  }

  write(chunk: Chunk) {
    this.#written.push(chunk);
    for (const subscriber of this.#subscribers) subscriber(chunk);
  }

  exit(code: number) {
    this.#exit(code);
  }

  subscribe(subscriber: (chunk: Chunk) => void) {
    this.#subscribers.add(subscriber);
  }

  text(stream: Chunk["stream"]) {
    return textOf(this.#written, stream);
  }
}

function textOf(chunks: Chunk[], stream: Chunk["stream"]) {
  return chunks
    .filter((chunk) => chunk.stream === stream)
    .map((chunk) => chunk.data)
    .join("");
}

const SANDBOX_ID = "sandbox-1";
/** What the provider runs for each command, and what it saw. */
const machine = vi.hoisted(() => ({
  kill: async (): Promise<void> => undefined,
  run: undefined as unknown,
  stops: 0,
}));
const startProcess = () => (machine.run as () => RemoteProcess)();
const stopMachine = async () => {
  machine.stops += 1;
  return true;
};

vi.mock("@vercel/sandbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/sandbox")>()),
  Sandbox: {
    create: async () => ({
      name: SANDBOX_ID,
      runCommand: async () => {
        const remote = startProcess();
        return {
          async *logs() {
            const queue: Chunk[] = [];
            let wake = () => {};
            let done = false;
            remote.subscribe((chunk) => {
              queue.push(chunk);
              wake();
            });
            void remote.exited.then(() => {
              done = true;
              wake();
            });
            while (true) {
              while (queue.length) yield queue.shift()!;
              if (done) return;
              await new Promise<void>((resolve) => (wake = resolve));
            }
          },
          output: async (stream: Chunk["stream"]) => {
            await remote.exited;
            return remote.text(stream);
          },
          wait: async () => ({ exitCode: await remote.exited }),
        };
      },
      stop: stopMachine,
    }),
  },
}));

vi.mock("e2b", async (importOriginal) => {
  const actual = await importOriginal<typeof import("e2b")>();
  return {
    ...actual,
    Sandbox: {
      create: async () => ({
        commands: {
          run: async (
            _command: string,
            options: { onStderr?: (data: string) => void; onStdout?: (data: string) => void },
          ) => {
            const remote = startProcess();
            remote.subscribe(({ data, stream }) =>
              (stream === "stdout" ? options.onStdout : options.onStderr)?.(data),
            );
            return {
              kill: () => machine.kill(),
              wait: async () => {
                const exitCode = await remote.exited;
                const result = {
                  exitCode,
                  stderr: remote.text("stderr"),
                  stdout: remote.text("stdout"),
                };
                if (exitCode !== 0) throw new actual.CommandExitError(result);
                return result;
              },
            };
          },
        },
        kill: stopMachine,
        sandboxId: SANDBOX_ID,
      }),
    },
  };
});

vi.mock("@daytona/sdk", () => ({
  Daytona: class {
    static createAxiosInstance = vi.fn();
    async create() {
      const commands = new Map<string, RemoteProcess>();
      return {
        delete: stopMachine,
        id: SANDBOX_ID,
        process: {
          createSession: async () => undefined,
          deleteSession: () => machine.kill(),
          executeSessionCommand: async (session: string) => {
            commands.set(session, startProcess());
            return { cmdId: "command-1" };
          },
          getSessionCommand: async (session: string) => ({
            exitCode: await commands.get(session)!.exited,
          }),
          getSessionCommandLogs: async (
            session: string,
            _command: string,
            onStdout?: (data: string) => void,
            onStderr?: (data: string) => void,
          ) => {
            const remote = commands.get(session)!;
            if (!onStdout) return { stderr: remote.text("stderr"), stdout: remote.text("stdout") };
            remote.subscribe(({ data, stream }) =>
              (stream === "stdout" ? onStdout : onStderr)?.(data),
            );
            await remote.exited;
            return undefined;
          },
        },
      };
    }
    async [Symbol.asyncDispose]() {}
  },
  DaytonaNotFoundError: class extends Error {},
}));

const CONNECTIONS = {
  daytona: { credentials: { apiKey: "daytona-key" }, provider: "daytona", revision: "1" },
  e2b: { credentials: { apiKey: "e2b-key" }, provider: "e2b", revision: "1" },
  vercel: {
    credentials: { projectId: "prj_1", teamId: "team_1", token: "vercel-token" },
    provider: "vercel",
    revision: "1",
  },
} satisfies { [Provider in SandboxProvider]: Extract<SandboxConnection, { provider: Provider }> };

function openSandbox(provider: SandboxProvider): Promise<SandboxHandle> {
  const input = {
    onSandboxCreated: async () => undefined,
    ownerId: "owner-1",
    timeoutMs: 60_000,
    workspaceId: "workspace-1",
  };
  if (provider === "vercel") return vercelSandboxDriver.createUtility(input, CONNECTIONS.vercel);
  if (provider === "e2b") return e2bSandboxDriver.createUtility(input, CONNECTIONS.e2b);
  return daytonaSandboxDriver.createUtility(input, CONNECTIONS.daytona);
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => {
  machine.kill = async () => undefined;
  machine.run = undefined;
});

describe("sandbox provider adapters", () => {
  const chunks = fc.array(
    fc.record({
      data: fc.string({ maxLength: 12, minLength: 1, unit: "grapheme" }),
      stream: fc.constantFrom("stdout" as const, "stderr" as const),
    }),
    { maxLength: 5 },
  );

  // Fix: 2e379914 (#117)
  it.each([...SANDBOX_PROVIDER_IDS, "fake"] as const)(
    "returns everything a %s command wrote from output(), whenever the caller asks for it",
    async (provider) => {
      await fc.assert(
        fc.asyncProperty(
          chunks,
          chunks,
          fc.nat({ max: 5 }),
          fc.constantFrom(0, 1, 137),
          async (beforeAttach, afterAttach, askAt, exitCode) => {
            const written = [...beforeAttach, ...afterAttach];
            const remote = new RemoteProcess();
            machine.run = () => {
              for (const chunk of beforeAttach) remote.write(chunk);
              // A fast command is over before the adapter hands back its handle.
              if (afterAttach.length === 0) remote.exit(exitCode);
              return remote;
            };
            let sandbox: SandboxHandle;
            if (provider === "fake") {
              const fake = new FakeSandbox();
              fake.scriptExec(() => true, written, { exitCode });
              sandbox = fake;
            } else {
              sandbox = await openSandbox(provider);
            }
            const command = await sandbox.exec("agent", []);
            let output: ReturnType<typeof command.output> | undefined;
            for (const [index, chunk] of afterAttach.entries()) {
              if (index === askAt) output = command.output();
              await turn();
              remote.write(chunk);
            }
            remote.exit(exitCode);
            await expect(command.exitCode).resolves.toBe(exitCode);
            await expect(output ?? command.output()).resolves.toEqual({
              stderr: textOf(written, "stderr"),
              stdout: textOf(written, "stdout"),
            });
          },
        ),
        { numRuns: 100 },
      );
    },
  );

  it.each(["e2b", "daytona"] as const)(
    "ends an aborted %s command when the provider answers the kill, and calls it stopped only if the provider does",
    async (provider) => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom("confirms", "refuses"),
          chunks,
          fc.boolean(),
          async (answer, written, abortedEarly) => {
            // The provider never reports an exit of its own.
            const remote = new RemoteProcess();
            const reply = Promise.withResolvers<void>();
            machine.run = () => remote;
            machine.kill = () => reply.promise;
            const sandbox = await openSandbox(provider);
            const controller = new AbortController();
            if (abortedEarly) controller.abort();
            const command = await sandbox.exec("agent", [], { signal: controller.signal });
            for (const chunk of written) remote.write(chunk);
            controller.abort();
            const outcome = { exit: "pending" as number | string, logs: "pending" };
            const name = (error: Error) => error.name;
            void command.exitCode.catch(name).then((exit) => (outcome.exit = exit));
            void (async () => {
              for await (const entry of command.logs()) void entry;
              return "ended";
            })()
              .catch(name)
              .then((logs) => (outcome.logs = logs));
            const settle = async () => {
              for (let turns = 0; turns < 5; turns += 1) await turn();
            };
            // The process can still be running until the provider has answered.
            await settle();
            expect(outcome).toEqual({ exit: "pending", logs: "pending" });

            if (answer === "refuses") reply.reject(new Error("connection lost"));
            else reply.resolve();
            await settle();
            expect(outcome).toEqual(
              answer === "refuses"
                ? { exit: "SandboxKillUnconfirmedError", logs: "SandboxKillUnconfirmedError" }
                : { exit: 137, logs: "ended" },
            );
          },
        ),
        { numRuns: 60 },
      );
    },
  );

  it.each(["e2b", "daytona"] as const)(
    "does not wait forever for an answer to a %s kill",
    async (provider) => {
      machine.run = () => new RemoteProcess();
      const sandbox = await openSandbox(provider);
      const command = await sandbox.exec("agent", []);
      machine.kill = () => new Promise<void>(() => undefined);
      const limit = new AbortController();
      const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
      try {
        const killing = command.kill();
        limit.abort(new DOMException("Timed out", "TimeoutError"));
        await expect(killing).rejects.toThrow("did not confirm");
        await expect(command.exitCode).rejects.toThrow("did not confirm");
      } finally {
        timeout.mockRestore();
      }
    },
  );

  const MODES: SandboxCheckoutMode[] = [
    { kind: "fresh-branch" },
    { kind: "checkout-pr", prBranch: "wallie/test" },
    { kind: "checkpoint", sha: "a".repeat(40) },
  ];

  // Fix: 422f5a04 (#178)
  it.each(SANDBOX_PROVIDER_IDS)(
    "records the owner of a %s session sandbox before any setup command runs in it",
    async (provider) => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(...MODES),
          fc.option(fc.nat({ max: 3 }), { nil: null }),
          fc.oneof(
            { arbitrary: fc.constant("saved" as const), weight: 3 },
            { arbitrary: fc.constantFrom("deleting" as const, "refused" as const), weight: 1 },
          ),
          fc.nat({ max: 3 }),
          async (mode, failingCommand, ownership, writeTurns) => {
            const saved: string[] = [];
            const save = async (record: string) => {
              for (let i = 0; i < writeTurns; i += 1) await turn();
              saved.push(record);
            };
            /** The records a crash during each command would leave behind. */
            const savedAtCommand: string[][] = [];
            machine.stops = 0;
            machine.run = () => {
              savedAtCommand.push([...saved]);
              const remote = new RemoteProcess();
              remote.exit(savedAtCommand.length - 1 === failingCommand ? 1 : 0);
              return remote;
            };
            const admin = {
              rpc: async (name: string, args: { p_resource_id?: string }) => {
                if (name !== "record_workspace_resource_operation") {
                  return { data: "operation-1", error: null };
                }
                await save(`workspace:${args.p_resource_id}`);
                return { data: ownership !== "deleting", error: null };
              },
            } as unknown as Parameters<typeof createWorkspaceSessionSandbox>[0];

            const outcome = await createWorkspaceSessionSandbox(admin, {
              agentProvider: "codex",
              baseBranch: "main",
              branch: "wallie/test",
              connection: CONNECTIONS[provider],
              implementation: provider,
              installationToken: "token",
              mode,
              onSandboxCreated: async ({ sandboxId }) => {
                if (ownership === "refused") throw new Error("Run ownership lost.");
                await save(`run:${sandboxId}`);
              },
              repoFullName: "acme/app",
              sessionId: "session-1",
              workspaceId: "workspace-1",
            }).then(
              () => "ready",
              () => "failed",
            );

            for (const records of savedAtCommand) {
              expect(records).toEqual([`workspace:${SANDBOX_ID}`, `run:${SANDBOX_ID}`]);
            }
            if (ownership === "saved") {
              expect(savedAtCommand.length).toBeGreaterThan(0);
              const setupFailed = failingCommand !== null && failingCommand < savedAtCommand.length;
              expect(outcome).toBe(setupFailed ? "failed" : "ready");
            } else {
              expect(savedAtCommand).toEqual([]);
              expect(outcome).toBe("failed");
            }
            expect(machine.stops > 0).toBe(outcome === "failed");
          },
        ),
        { numRuns: 60 },
      );
    },
  );
});

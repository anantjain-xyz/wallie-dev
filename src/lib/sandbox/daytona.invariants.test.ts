import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { captureSourceCheckpoint, readSourceBase } from "@/lib/pipeline/source-checkpoint";

import { createDaytonaSessionSandbox } from "./daytona";
import { outboundWebSocketTrace, type OutboundWebSocketFailure } from "./outbound-websocket";
import { prepareUtilitySandboxNode } from "./setup";
import type { SandboxConnection, SandboxHandle } from "./types";

type Step = "create" | "submit" | "status" | "output" | "stream";
type Finished = { exitCode: number; stderr: string; stdout: string };
type Backend = {
  /** Provider requests in order; `submit` carries the command text. */
  requests: string[];
  /** Runs before a request is answered; it may throw the SDK's error. */
  before: (step: Step) => Promise<void> | void;
  /** What a submitted command came to, once it has been polled `polls` times. */
  finished: (command: string) => Finished & { polls: number };
  submitted: (commandId: string) => unknown;
};

const mocked = vi.hoisted(() => ({ backend: undefined as unknown, waitedMs: 0 }));
const backend = () => mocked.backend as Backend;

// The poll delay is the only timer these commands use. It passes at once, on a clock of its own.
vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: async (ms: number, value: unknown, options?: { signal?: AbortSignal }) => {
    options?.signal?.throwIfAborted();
    mocked.waitedMs += ms;
    return value;
  },
}));

vi.mock("@daytona/sdk", () => {
  const commands = new Map<string, { polls: number; text: string }>();
  const process = {
    createSession: async () => {
      backend().requests.push("create");
      await backend().before("create");
    },
    deleteSession: async () => {
      backend().requests.push("delete");
    },
    executeSessionCommand: async (_session: string, { command }: { command: string }) => {
      backend().requests.push(`submit ${command}`);
      await backend().before("submit");
      const id = `command-${commands.size}`;
      commands.set(id, { polls: 0, text: command });
      return { cmdId: backend().submitted(id) };
    },
    getSessionCommand: async (_session: string, id: string) => {
      backend().requests.push(`status ${id}`);
      await backend().before("status");
      const command = commands.get(id)!;
      const { exitCode, polls } = backend().finished(command.text);
      return command.polls++ < polls ? {} : { exitCode };
    },
    getSessionCommandLogs: async (
      _session: string,
      id: string,
      onStdout?: (data: string) => void,
    ) => {
      backend().requests.push(`${onStdout ? "stream" : "output"} ${id}`);
      await backend().before(onStdout ? "stream" : "output");
      const command = commands.get(id)!;
      const { stderr, stdout } = backend().finished(command.text);
      if (!onStdout) return { stderr, stdout };
      onStdout(stdout);
      // The log stream ends when the command does.
      command.polls = Infinity;
      return undefined;
    },
  };
  class Daytona {
    static createAxiosInstance = () => ({ defaults: {}, interceptors: { request: { use() {} } } });
    create = async () => ({ delete: async () => undefined, id: "sandbox", process });
    async [Symbol.asyncDispose]() {}
  }
  return { Daytona, DaytonaNotFoundError: class extends Error {} };
});

function newBackend(overrides: Partial<Backend> = {}): Backend {
  const value: Backend = {
    before: () => undefined,
    finished: () => ({ exitCode: 0, polls: 0, stderr: "", stdout: "" }),
    requests: [],
    submitted: (id) => id,
    ...overrides,
  };
  mocked.backend = value;
  return value;
}

const connection: Extract<SandboxConnection, { provider: "daytona" }> = {
  credentials: { apiKey: "daytona-key" },
  provider: "daytona",
  revision: "1",
};
const sha = "a".repeat(40);
const createSandbox = (mode: "checkpoint" | "fresh-branch" = "fresh-branch") =>
  createDaytonaSessionSandbox(
    {
      agentProvider: "codex",
      baseBranch: "main",
      branch: "wallie/session",
      installationToken: "installation-token",
      mode: mode === "checkpoint" ? { kind: mode, sha } : { kind: mode },
      repoFullName: "acme/app",
      sessionId: "session",
    },
    connection,
  );

/** Lets every pending callback run, including rejections nobody handled. */
async function settle() {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

let warnings: string[];
beforeEach(() => {
  warnings = [];
  vi.spyOn(performance, "now").mockImplementation(() => mocked.waitedMs);
  vi.spyOn(console, "warn").mockImplementation((message) => void warnings.push(String(message)));
});
afterEach(() => vi.restoreAllMocks());

/** Runs a command both ways a caller can, reading every member of its handle. */
async function errorsOfRunning(sandbox: SandboxHandle, way: "buffered" | "streamed") {
  if (way === "buffered") {
    return sandbox.execBuffered!("true", []).then(
      () => [],
      (error: unknown) => [error],
    );
  }
  try {
    const command = await sandbox.exec("true", []);
    const results = await Promise.allSettled([command.exitCode, command.output()]);
    return results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  } catch (error) {
    return [error];
  }
}

describe("preparing a Daytona session sandbox", () => {
  // Fix: f7c75696 (#935)
  it("and reading its source commit come to the same result whether log WebSockets open, are refused, break or hang", async () => {
    const steps = {
      checkout: "check-ref-format",
      probe: "rev-parse' '--verify' 'HEAD",
      setup: "npm install -g @openai/codex",
      start: "git init -q",
    };
    const exitCode = fc.oneof(
      { arbitrary: fc.constant(0), weight: 5 },
      { arbitrary: fc.integer({ min: 1, max: 255 }), weight: 1 },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("checkpoint", "fresh-branch"),
        fc.record({ checkout: exitCode, probe: exitCode, setup: exitCode, start: exitCode }),
        fc.nat({ max: 3 }),
        fc.string({ maxLength: 20 }),
        fc.constantFrom("refused", "broken", "hanging"),
        async (mode, codes, polls, stderr, socket) => {
          const prepare = async (state: "open" | typeof socket) => {
            newBackend({
              before: (step) => {
                if (step !== "stream" || state === "open") return;
                if (state === "hanging") return new Promise(() => undefined);
                throw new Error(state === "refused" ? "Unexpected response: 405" : "Closed: 1006");
              },
              finished: (command) => {
                const step = (["checkout", "probe", "setup", "start"] as const).find((name) =>
                  command.includes(steps[name]),
                );
                if (!step) throw new Error(`Unclassified command: ${command}`);
                return {
                  exitCode: codes[step],
                  polls,
                  stderr,
                  stdout: step === "probe" ? `${sha}\n` : "",
                };
              },
            });
            const result = createSandbox(mode)
              .then((sandbox) => readSourceBase(sandbox))
              .catch((error: unknown) => `Failed: ${text(error)}`);
            // Every answered request settles within a few turns of the event loop.
            const patience = async () => {
              for (let turn = 0; turn < 20; turn += 1) await settle();
              return "Still waiting";
            };
            return Promise.race([result, patience()]);
          };
          const withSockets = await prepare("open");
          const used = mode === "checkpoint" ? Object.values(codes) : [codes.setup, codes.probe];
          if (used.every((code) => code === 0)) expect(withSockets).toBe(sha);
          else expect(withSockets).toMatch(/^Failed: /);
          expect(await prepare(socket)).toBe(withSockets);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("a command whose caller needs only its result", () => {
  it("captures a finished run, and prepares a utility sandbox, the same whether log WebSockets open, are refused, break or hang", async () => {
    const exitCode = fc.oneof(
      { arbitrary: fc.constant(0), weight: 4 },
      { arbitrary: fc.integer({ min: 1, max: 255 }), weight: 1 },
    );
    const tasks = {
      "capture a run": (sandbox: SandboxHandle) =>
        captureSourceCheckpoint({ baseSha: sha, sandbox }),
      "capture a run with a scoped credential": (sandbox: SandboxHandle) =>
        captureSourceCheckpoint({
          baseSha: sha,
          sandbox: Object.assign(sandbox, { writeFile: async () => undefined }),
          scopedCredential: true,
          sensitiveValues: ["scoped-credential-value"],
        }),
      "prepare a utility sandbox": async (sandbox: SandboxHandle) => {
        await prepareUtilitySandboxNode(sandbox, "daytona", new AbortController().signal);
        return "prepared";
      },
    };
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...(Object.keys(tasks) as (keyof typeof tasks)[])),
        fc.record({ directory: exitCode, removal: exitCode, script: exitCode }),
        fc.nat({ max: 3 }),
        fc.constantFrom("refused", "broken", "hanging"),
        async (task, codes, polls, socket) => {
          const perform = async (state: "open" | typeof socket) => {
            newBackend();
            const sandbox = await createSandbox();
            newBackend({
              before: (step) => {
                if (step !== "stream" || state === "open") return;
                if (state === "hanging") return new Promise(() => undefined);
                throw new Error(state === "refused" ? "Unexpected response: 405" : "Closed: 1006");
              },
              finished: (command) => ({
                exitCode: command.includes("'mkdir'")
                  ? codes.directory
                  : command.includes("'rm' '-rf'")
                    ? codes.removal
                    : codes.script,
                polls,
                stderr: "",
                stdout: command.includes("UNCHANGED") ? `UNCHANGED\n${sha}\n` : "",
              }),
            });
            const patience = async () => {
              for (let turn = 0; turn < 40; turn += 1) await settle();
              return "Still waiting";
            };
            return Promise.race([
              tasks[task](sandbox).catch((error: unknown) => `Failed: ${text(error)}`),
              patience(),
            ]);
          };
          const withSockets = await perform("open");
          if (Object.values(codes).every((code) => code === 0)) {
            expect(withSockets).toEqual(
              task === "prepare a utility sandbox"
                ? "prepared"
                : { baseSha: sha, headSha: sha, kind: "unchanged" },
            );
          }
          expect(await perform(socket)).toEqual(withSockets);
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("the time limit of one Daytona request", () => {
  it("never cuts off the download of a finished command's output, however it is run", async () => {
    // Every timeout of up to a minute expires while the output downloads.
    const short: AbortController[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      if (ms <= 60_000) short.push(controller);
      return controller.signal;
    });
    const checkpoint = `UNCHANGED\n${sha}\n`;
    newBackend();
    const sandbox = await createSandbox();
    newBackend({
      before: async (step) => {
        if (step !== "output") return;
        for (const each of short) each.abort(new DOMException("Timed out", "TimeoutError"));
        await settle();
      },
      finished: (command) => ({
        exitCode: 0,
        polls: 1,
        stderr: "",
        stdout: command.includes("UNCHANGED") ? checkpoint : "",
      }),
    });

    await expect(captureSourceCheckpoint({ baseSha: sha, sandbox })).resolves.toEqual({
      baseSha: sha,
      headSha: sha,
      kind: "unchanged",
    });
    const streamed = await sandbox.exec("echo", ["UNCHANGED"]);
    await expect(streamed.output()).resolves.toEqual({ stderr: "", stdout: checkpoint });
    expect(short.length).toBeGreaterThan(0);
  });
});

describe("a failed Daytona command request", () => {
  // Fix: f7c75696 (#935)
  it("is reported, or only logged when an open log stream broke, with only the operation, its route and numeric codes, never the SDK's own text", async () => {
    const canary = "CANARY";
    const number = fc.oneof(fc.integer({ min: -1, max: 6_000 }), fc.constantFrom(405, 502, 1006));
    const sdkError = fc
      .record({
        name: fc.constantFrom("DaytonaError", "DaytonaTimeoutError", "TimeoutError", "Error"),
        noise: fc.string({ maxLength: 20 }),
        statusCode: fc.oneof(number, fc.constantFrom(undefined, `405 ${canary}`)),
        url: fc.constantFrom("https://22222-sandbox.proxy.test/?token=", "wss://proxy.test/", ""),
      })
      .map(({ name, noise, statusCode, url }) =>
        Object.assign(new Error(`${noise}${url}${canary}`), {
          cause: new Error(canary),
          headers: { "x-daytona-preview-token": canary },
          name,
          response: { data: canary },
          statusCode,
        }),
      );
    const socketFailure = fc.option(
      fc.record({
        closeCode: number,
        phase: fc.constantFrom("upgrade" as const, "midstream" as const),
        status: number,
      }) satisfies fc.Arbitrary<OutboundWebSocketFailure>,
      { nil: undefined },
    );
    const report =
      /^Daytona [a-z]+ [A-Za-z ]+ (failed|timed out) \((GET|POST|DELETE) [A-Za-z/{}-]+(; HTTP \d{3})?(; close \d{4})?\)\.$/;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("buffered", "streamed"),
        fc.constantFrom<Step>("create", "submit", "status", "output", "stream"),
        sdkError,
        socketFailure,
        async (way, failing, error, failure) => {
          newBackend();
          const sandbox = await createSandbox();
          newBackend({
            before: (step) => {
              if (step === "stream") {
                const trace = outboundWebSocketTrace.getStore();
                if (trace && failure) trace.failure = failure;
              }
              if (step === failing) throw error;
            },
          });
          warnings.length = 0;
          const errors = await errorsOfRunning(sandbox, way);
          // Buffered commands open no stream. A stream that broke after it opened says
          // nothing about the command, so its result is still read.
          const broke = way === "streamed" && failure?.phase === "midstream";
          if (failing === "stream" && (way === "buffered" || broke)) {
            expect(errors).toEqual([]);
            expect(warnings).toHaveLength(broke ? 1 : 0);
          } else expect(errors.length).toBeGreaterThan(0);
          for (const reported of errors) {
            expect(text(reported)).toMatch(report);
            expect((reported as Error).cause).toBeUndefined();
            // Of the SDK's error only its name and status code are kept.
            expect(Object.entries(reported as Error)).toEqual([["name", error.name]]);
          }
          for (const warning of warnings) expect(warning).toMatch(report);
        },
      ),
      { numRuns: 200 },
    );
  });

  // Fix: f7c75696 (#935)
  it("never surfaces as an unhandled rejection, whichever members of the command handle its caller reads", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom<Step>("status", "output", "stream"),
          fc.subarray(["exitCode", "logs", "output"] as const),
          async (failing, read) => {
            newBackend();
            const sandbox = await createSandbox();
            newBackend({
              before: (step) => {
                if (step === failing) throw new Error("connection reset");
              },
            });
            const command = await sandbox.exec("true", []);
            const readers = {
              exitCode: () => command.exitCode,
              logs: async () => {
                for await (const entry of command.logs()) void entry;
              },
              output: () => command.output(),
            };
            await Promise.allSettled(read.map((member) => readers[member]()));
            await settle();
            expect(unhandled).toEqual([]);
          },
        ),
        { numRuns: 40 },
      );
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  // Fix: f7c75696 (#935)
  it("ends at submission when the response carries no command id, and never asks for that command's status or output", async () => {
    const malformed = fc.oneof(
      fc.constantFrom(undefined, null, ""),
      fc.anything().filter((value) => typeof value !== "string"),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("buffered", "streamed"),
        fc.oneof(malformed, fc.string({ minLength: 1 })),
        async (way, commandId) => {
          newBackend();
          const sandbox = await createSandbox();
          const valid = typeof commandId === "string" && commandId !== "";
          const { requests } = newBackend({ submitted: (id) => (valid ? id : commandId) });
          const errors = await errorsOfRunning(sandbox, way);
          if (valid) {
            expect(errors).toEqual([]);
            return;
          }
          expect(errors.map(text)).toEqual([
            "Daytona command submit failed (POST /process/session/{sessionId}/exec).",
          ]);
          expect(requests.map((request) => request.split(" ")[0])).toEqual([
            "create",
            "submit",
            "delete",
          ]);
        },
      ),
      { numRuns: 80 },
    );
  });
});

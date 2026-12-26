import { APIError } from "@vercel/sandbox";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SandboxConnection } from "./types";
import { vercelSandboxDriver } from "./vercel";

type ListRequest = { cursor?: string; limit?: number; namePrefix?: string };
type ListedSandbox = {
  createdAt: number;
  name: string;
  persistent: boolean;
  status: string;
  tags: Record<string, string>;
};
type WaitOptions = { signal?: AbortSignal } | undefined;

const provider = vi.hoisted(() => ({
  create: undefined as unknown,
  get: undefined as unknown,
  list: undefined as unknown,
}));

vi.mock("@vercel/sandbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/sandbox")>()),
  Sandbox: {
    create: async () => (provider.create as () => unknown)(),
    get: async () => (provider.get as () => unknown)(),
    list: async (request: ListRequest) => (provider.list as (r: ListRequest) => unknown)(request),
  },
}));

const connection: Extract<SandboxConnection, { provider: "vercel" }> = {
  credentials: { projectId: "prj_1", teamId: "team_1", token: "vercel-token" },
  provider: "vercel",
  revision: "1",
};

const apiError = (status: number) =>
  new APIError(new Response(null, { status }), { message: `provider ${status}` });

const STATUSES = ["pending", "running", "stopping", "snapshotting", "stopped", "failed", "aborted"];

function listed(index: number, status: string): ListedSandbox {
  return { createdAt: index, name: `sandbox-${index}`, persistent: false, status, tags: {} };
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

async function startCommand(command: object, signal?: AbortSignal) {
  provider.create = () => ({ name: "sandbox-1", runCommand: async () => command });
  const sandbox = await vercelSandboxDriver.createUtility(
    {
      onSandboxCreated: async () => undefined,
      ownerId: "owner-1",
      timeoutMs: 60_000,
      workspaceId: "workspace-1",
    },
    connection,
  );
  return sandbox.exec("agent", [], { signal });
}

describe("Vercel sandbox listing", () => {
  // Fix: 422f5a04 (#178)
  it("lists every pending or running sandbox once, however the provider splits the project into pages", async () => {
    await fc.assert(
      fc.asyncProperty(
        // Pages can be short or empty and still be followed by another one.
        fc.array(fc.array(fc.constantFrom(...STATUSES), { maxLength: 4 }), {
          maxLength: 8,
          minLength: 1,
        }),
        async (statusPages) => {
          let index = 0;
          const pages = statusPages.map((statuses) =>
            statuses.map((status) => listed((index += 1), status)),
          );
          const cursors = pages.map((_, page) => `cursor-${page}`);
          provider.list = ({ cursor }: ListRequest) => {
            const page = cursor === undefined ? 0 : cursors.indexOf(cursor);
            return {
              pagination: { count: pages[page]!.length, next: cursors[page + 1] ?? null },
              sandboxes: pages[page],
            };
          };

          const result = await vercelSandboxDriver.listRunning(connection);

          expect(result).toEqual(
            pages
              .flat()
              .filter(({ status }) => status === "pending" || status === "running")
              .map(({ createdAt, name, status }) => ({ createdAt, id: name, status })),
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  // Fix: ab8c5f8e (#572)
  it("never asks for a page the API rejects and still finds every sandbox, for every driver call that lists", async () => {
    const identity = { operationId: "operation-1", workspaceId: "workspace-1" };
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.nat({ max: 3 }), fc.integer({ max: 52, min: 48 }), fc.nat({ max: 170 })),
        fc.nat(),
        async (count, pick) => {
          const sandboxes = Array.from({ length: count }, (_, index) => listed(index, "running"));
          const reserved: ListedSandbox = {
            ...listed(count, "running"),
            name: `wallie-${identity.operationId}`,
            tags: {
              wallie_acquisition_id: identity.operationId,
              wallie_workspace_id: identity.workspaceId,
            },
          };
          const all = [...sandboxes, reserved];
          provider.list = ({ cursor, limit = 10, namePrefix = "" }: ListRequest) => {
            if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw apiError(400);
            const matches = all.filter(({ name }) => name.startsWith(namePrefix));
            const start = Number(cursor ?? 0);
            const end = start + limit;
            return {
              pagination: { count: limit, next: end < matches.length ? String(end) : null },
              sandboxes: matches.slice(start, end),
            };
          };

          const running = await vercelSandboxDriver.listRunning(connection);
          expect(running.map(({ id }) => id)).toEqual(all.map(({ name }) => name));
          const known = all[pick % all.length]!.name;
          expect(await vercelSandboxDriver.hasRecoverableSource(known, connection)).toBe(true);
          expect(await vercelSandboxDriver.hasRecoverableSource("absent", connection)).toBe(false);
          expect(await vercelSandboxDriver.findAcquisition(identity, connection)).toEqual([
            reserved.name,
          ]);
          expect(await vercelSandboxDriver.validate(connection)).toEqual({ ok: true });
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("a Vercel sandbox lookup answered with an error page", () => {
  it("reports the status of the failed request, for every driver call that lists", async () => {
    const identity = { operationId: "operation-1", workspaceId: "workspace-1" };
    const calls = {
      findAcquisition: () => vercelSandboxDriver.findAcquisition(identity, connection),
      hasRecoverableSource: () => vercelSandboxDriver.hasRecoverableSource("sandbox-1", connection),
      listRunning: () => vercelSandboxDriver.listRunning(connection),
      validate: async () => {
        const result = await vercelSandboxDriver.validate(connection);
        if (!result.ok) throw new Error(result.error);
      },
    };
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...Object.values(calls)),
        fc.constantFrom(401, 402, 403, 429, 500, 502, 504),
        async (call, status) => {
          provider.list = () => {
            throw new APIError(
              new Response("<!DOCTYPE html><title>Error</title>", {
                headers: { "content-type": "text/html" },
                status,
              }),
              { message: "Can't parse JSON: SyntaxError: Unexpected token '<'" },
            );
          };
          const error = await call().then(
            () => undefined,
            (reason: Error) => reason,
          );
          expect(error?.message).toMatch(
            new RegExp(`^Vercel Sandbox request failed \\(${status}\\b`),
          );
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("Vercel sandbox stop", () => {
  // Fix: cef80b59 (#569)
  it("resolves when lookup or stop answers 404 or 410 and rejects on every other error status", async () => {
    for (const step of ["lookup", "stop"] as const) {
      for (let status = 400; status <= 599; status += 1) {
        const fail = async () => {
          throw apiError(status);
        };
        provider.get = step === "lookup" ? fail : () => ({ stop: fail });
        const outcome = await vercelSandboxDriver.stopById("sandbox-1", connection).then(
          () => "stopped",
          () => "rejected",
        );
        expect(outcome, `${step} answered ${status}`).toBe(
          status === 404 || status === 410 ? "stopped" : "rejected",
        );
      }
    }
  });
});

describe("Vercel command wait", () => {
  beforeEach(() => {
    // Only the retry pause is faked; setImmediate still drains the promise queue.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Fix: 0663efba (#604)
  it("returns the exit code after any run of 5xx wait failures and rejects on the first other failure", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ max: 599, min: 500 }), { maxLength: 8 }),
        fc.oneof(
          fc.record({ exitCode: fc.nat({ max: 255 }) }),
          fc.record({ status: fc.integer({ max: 499, min: 400 }) }),
          fc.record({ message: fc.constantFrom("socket hang up", "524 without a response") }),
        ),
        async (gatewayFailures, last) => {
          const answers = [...gatewayFailures.map((status) => ({ status })), last];
          let waits = 0;
          const wait = async () => {
            const answer = answers[waits];
            waits += 1;
            if (!answer) throw new Error("waited again after the final answer");
            if ("exitCode" in answer) return answer;
            throw "status" in answer ? apiError(answer.status) : new Error(answer.message);
          };
          const command = await startCommand({ wait });
          const outcome = command.exitCode.then(
            (exitCode) => ({ exitCode }),
            (error: unknown) => ({ error: String(error) }),
          );
          await vi.runAllTimersAsync();

          if ("exitCode" in last) {
            expect(await outcome).toEqual({ exitCode: last.exitCode });
          } else {
            const expected = "status" in last ? `(${last.status})` : last.message;
            expect(await outcome).toEqual({ error: expect.stringContaining(expected) });
          }
          expect(waits).toBe(answers.length);
        },
      ),
      { numRuns: 150 },
    );
  });

  // Fix: 0663efba (#604)
  it("settles logs and exit code at once and leaves no unhandled rejection, wherever a running command is aborted", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", onUnhandled);
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.constantFrom("output", "gateway failure", "retry pause over"), {
            maxLength: 6,
          }),
          fc.boolean(),
          fc.constantFrom("run cancelled", "deadline exceeded"),
          async (steps, readsLogs, reason) => {
            unhandled.length = 0;
            const controller = new AbortController();
            // Like the SDK, the command never ends by itself and reacts only to a signal it was given.
            const abortable = <T>(options: WaitOptions, arm: (settle: Settle<T>) => void) =>
              new Promise<T>((resolve, reject) => {
                options?.signal?.addEventListener("abort", () => reject(options.signal?.reason));
                arm({ reject, resolve });
              });
            let failWait: ((error: Error) => void) | undefined;
            let wake: (() => void) | undefined;
            let sent = 0;
            const command = await startCommand(
              {
                async *logs(options: WaitOptions) {
                  for (let index = 0; ; index += 1) {
                    while (index >= sent) {
                      await abortable<void>(options, ({ resolve }) => (wake = resolve));
                    }
                    yield { data: String(index), stream: "stdout" };
                  }
                },
                wait: (options: WaitOptions) =>
                  abortable<never>(options, ({ reject }) => (failWait = reject)),
              },
              controller.signal,
            );
            const received: string[] = [];
            const state = { exit: "waiting", logs: readsLogs ? "streaming" : "aborted" };
            if (readsLogs) {
              void (async () => {
                for await (const entry of command.logs()) received.push(entry.data);
              })().catch((error: Error) => {
                state.logs = error.message === reason ? "aborted" : error.message;
              });
            }
            await turn();
            for (const step of steps) {
              if (step === "output") {
                sent += 1;
                wake?.();
              } else if (step === "gateway failure") {
                failWait?.(apiError(524));
              } else {
                await vi.advanceTimersByTimeAsync(60_000);
              }
              await turn();
            }

            controller.abort(new Error(reason));
            await turn();
            await turn();
            // The runners drain the logs first and only then look at the exit code.
            expect(unhandled).toEqual([]);
            command.exitCode.catch((error: Error) => {
              state.exit = error.message === reason ? "aborted" : error.message;
            });
            await turn();
            expect(state).toEqual({ exit: "aborted", logs: "aborted" });
            expect(received).toHaveLength(readsLogs ? sent : 0);
          },
        ),
        { numRuns: 100 },
      );
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

type Settle<T> = { reject: (error: Error) => void; resolve: (value: T) => void };

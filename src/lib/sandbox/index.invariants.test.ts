import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "./daytona";
import "./e2b";
import "./vercel";
import {
  attachDetachedSandbox,
  createDetachedSandbox,
  createSessionSandbox,
  createUtilitySandbox,
  listRunningSandboxes,
  stopSandboxById,
  validateSandboxConnection,
} from "./index";
import { getSandboxProviderContract } from "./provider-contract";
import { SANDBOX_PROVIDER_IDS, type SandboxConnection, type SandboxProvider } from "./types";

type Operation = "attach" | "create" | "delete" | "list" | "look up";
type Cloud = {
  /** One request to the provider's API; a test may delay it or fail it with an HTTP status. */
  request: (operation: Operation) => Promise<void>;
  closed: number;
  resumed: number;
  running: string[][];
  stopped: number;
};

const mocked = vi.hoisted(() => ({ cloud: undefined as unknown }));
const cloud = () => mocked.cloud as Cloud;

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

vi.mock("e2b", async (importOriginal) => {
  const actual = await importOriginal<typeof import("e2b")>();
  const sandbox = {
    kill: async () => {
      cloud().stopped += 1;
      return true;
    },
    sandboxId: "sandbox",
  };
  return {
    ...actual,
    Sandbox: {
      connect: async () => {
        await cloud().request("attach");
        cloud().resumed += 1;
        return sandbox;
      },
      create: async () => {
        await cloud().request("create");
        return sandbox;
      },
      // The SDK's kill answers false for a sandbox that is gone.
      kill: () =>
        cloud()
          .request("delete")
          .then(
            () => true,
            (error: unknown) => {
              if (error instanceof HttpError && error.status === 404) return false;
              throw error;
            },
          ),
      list: () => {
        let page = 0;
        return {
          get hasNext() {
            return page < Math.max(1, cloud().running.length);
          },
          nextItems: async () => {
            await cloud().request("list");
            return (cloud().running[page++] ?? []).map((sandboxId) => ({
              sandboxId,
              startedAt: new Date(0),
              state: "running",
            }));
          },
        };
      },
    },
  };
});

vi.mock("@vercel/sandbox", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@vercel/sandbox")>();
  const request = (operation: Operation) =>
    cloud()
      .request(operation)
      .catch((error: unknown) => {
        throw error instanceof HttpError
          ? new actual.APIError(new Response(null, { status: error.status }))
          : error;
      });
  const sandbox = {
    name: "sandbox",
    stop: async () => {
      await request("delete");
      cloud().stopped += 1;
    },
  };
  return {
    ...actual,
    Sandbox: {
      create: async () => {
        await request("create");
        return sandbox;
      },
      get: async ({ resume }: { resume?: boolean }) => {
        await request("look up");
        if (resume) cloud().resumed += 1;
        return sandbox;
      },
      list: async ({ cursor = "0" }: { cursor?: string }) => {
        await request("list");
        const next = Number(cursor) + 1;
        return {
          pagination: { next: next < cloud().running.length ? `${next}` : null },
          sandboxes: (cloud().running[Number(cursor)] ?? []).map((name) => ({
            createdAt: 0,
            name,
            status: "running",
          })),
        };
      },
    },
  };
});

vi.mock("@daytona/sdk", async () => {
  class DaytonaNotFoundError extends Error {}
  const request = (operation: Operation) =>
    cloud()
      .request(operation)
      .catch((error: unknown) => {
        throw error instanceof HttpError && error.status === 404
          ? new DaytonaNotFoundError(error.message)
          : error;
      });
  const sandbox = {
    delete: async () => {
      cloud().stopped += 1;
    },
    id: "sandbox",
    start: async () => {
      cloud().resumed += 1;
    },
  };
  class Daytona {
    static createAxiosInstance = () => ({ defaults: {}, interceptors: { request: { use() {} } } });
    async create() {
      await request("create");
      return sandbox;
    }
    async delete() {
      await request("delete");
      cloud().stopped += 1;
    }
    async get() {
      await request("look up");
      return sandbox;
    }
    async *list() {
      await request("list");
      for (const [index, page] of cloud().running.entries()) {
        if (index > 0) await request("list");
        for (const id of page) yield { createdAt: "1970-01-01T00:00:00Z", id, state: "started" };
      }
    }
    async [Symbol.asyncDispose]() {
      cloud().closed += 1;
    }
  }
  return { Daytona, DaytonaNotFoundError };
});

const connections = {
  daytona: { credentials: { apiKey: "key-daytona" }, provider: "daytona", revision: "1" },
  e2b: { credentials: { apiKey: "key-e2b" }, provider: "e2b", revision: "1" },
  vercel: {
    credentials: { projectId: "project", teamId: "team", token: "key-vercel" },
    provider: "vercel",
    revision: "1",
  },
} satisfies Record<SandboxProvider, SandboxConnection>;

function newCloud(overrides: Partial<Cloud> = {}): Cloud {
  const value: Cloud = {
    closed: 0,
    request: async () => undefined,
    resumed: 0,
    running: [],
    stopped: 0,
    ...overrides,
  };
  mocked.cloud = value;
  return value;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What `promise` came to, and when, on the fake clock. */
function observe<T>(promise: Promise<T>) {
  const startedAt = Date.now();
  const seen: { error?: unknown; settledAfter?: number; value?: T } = {};
  void promise.then(
    (value) => Object.assign(seen, { settledAfter: Date.now() - startedAt, value }),
    (error: unknown) => Object.assign(seen, { error, settledAfter: Date.now() - startedAt }),
  );
  return seen;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const provider = fc.constantFrom(...SANDBOX_PROVIDER_IDS);

describe("stopping a sandbox by id", () => {
  // Fix: c4f1053b (#541)
  it.each([
    ["vercel", [404, 410], ["look up", "delete"]],
    ["e2b", [404], ["delete"]],
    ["daytona", [404], ["look up", "delete"]],
  ] as const)(
    "succeeds on %s when the provider says it is gone, fails on every other error status, and never resumes it",
    async (id, gone, steps) => {
      const wrong: string[] = [];
      for (const step of steps) {
        for (let status = 400; status < 600; status += 1) {
          const state = newCloud({
            request: async (operation) => {
              // Attaching to a sandbox that is gone finds nothing either.
              if (operation === step || operation === "attach") throw new HttpError(status);
            },
          });
          const stopped = await stopSandboxById("sandbox", {
            connection: connections[id],
            throwOnError: true,
          }).catch(() => "failed");
          const expected = gone.some((value) => value === status) ? true : "failed";
          if (stopped !== expected) wrong.push(`${step} ${status}: ${stopped}`);
          expect(state.resumed).toBe(0);
        }
      }
      expect(wrong).toEqual([]);

      const paused = newCloud();
      await stopSandboxById("sandbox", { connection: connections[id], throwOnError: true });
      expect(paused.resumed).toBe(0);
    },
  );
});

describe("listing running sandboxes", () => {
  // Fix: 8a85bec3 (#1162)
  it("answers with every running sandbox or fails, whichever provider request fails or stalls", async () => {
    const pages = fc.array(fc.array(fc.uuid(), { maxLength: 3 }), { minLength: 1, maxLength: 3 });
    await fc.assert(
      fc.asyncProperty(
        provider,
        pages,
        fc.option(
          fc.record({
            failure: fc.oneof(fc.integer({ min: 400, max: 599 }), fc.constant("no answer")),
            page: fc.nat({ max: 2 }),
          }),
        ),
        async (id, running, fault) => {
          let requests = 0;
          newCloud({
            request: async () => {
              if (requests++ !== fault?.page) return;
              if (typeof fault.failure === "number") throw new HttpError(fault.failure);
              await new Promise(() => undefined);
            },
            running,
          });
          const listing = observe(listRunningSandboxes({ connection: connections[id] }));
          await vi.advanceTimersByTimeAsync(60_000);
          if (fault && fault.page < running.length) {
            expect(listing.value).toBeUndefined();
            expect(listing.error).toBeInstanceOf(Error);
          } else {
            expect(listing.value?.map((sandbox) => sandbox.id)).toEqual(running.flat());
          }
        },
      ),
      {
        examples: SANDBOX_PROVIDER_IDS.map(
          (id): [typeof id, string[][], { failure: number; page: number }] => [
            id,
            [["a"]],
            { failure: 401, page: 0 },
          ],
        ),
        numRuns: 150,
      },
    );
  });

  // Fix: 8a85bec3 (#1162)
  it.each([undefined, ...SANDBOX_PROVIDER_IDS])(
    "fails without a connection (WALLIE_SANDBOX_IMPL %s)",
    async (implementation) => {
      vi.stubEnv("WALLIE_SANDBOX_IMPL", implementation);
      await expect(listRunningSandboxes()).rejects.toThrow(/without a connection/);
    },
  );
});

/** Provider answers on both sides of `boundMs`, never at the same instant. */
const delayAround = (boundMs: number) =>
  fc.oneof(
    fc.integer({ min: 0, max: boundMs - 1 }),
    fc.integer({ min: boundMs + 1, max: boundMs * 4 }),
  );

describe("a detached sandbox", () => {
  const ACQUIRE_MS = 90_000;
  const ATTACH_MS = 30_000;

  // Fix: 0566fa3e (#1268)
  it("is delivered within 90 seconds or refused then, and is stopped if it arrives later", async () => {
    await fc.assert(
      fc.asyncProperty(provider, delayAround(ACQUIRE_MS), async (id, delayMs) => {
        const state = newCloud({
          request: (operation) => (operation === "create" ? wait(delayMs) : Promise.resolve()),
        });
        const acquisition = observe(
          createDetachedSandbox({ env: () => ({}), labels: {}, timeoutMs: 1 }, connections[id]),
        );
        await vi.advanceTimersByTimeAsync(ACQUIRE_MS);
        expect(acquisition.settledAfter).toBe(Math.min(delayMs, ACQUIRE_MS));
        await vi.advanceTimersByTimeAsync(ACQUIRE_MS * 4);
        if (delayMs < ACQUIRE_MS) {
          expect(acquisition.value?.id).toBe("sandbox");
          expect(state.stopped).toBe(0);
        } else {
          expect(acquisition.error).toMatchObject({ name: "SandboxProviderDeadlineError" });
          expect(state.stopped).toBe(1);
        }
      }),
      { numRuns: 60 },
    );
  });

  // Fix: 0566fa3e (#1268)
  it("is reattached within 30 seconds or refused then, and is only closed if it arrives later", async () => {
    await fc.assert(
      fc.asyncProperty(provider, delayAround(ATTACH_MS), async (id, delayMs) => {
        const state = newCloud({ request: () => wait(delayMs) });
        const attachment = observe(attachDetachedSandbox("sandbox", connections[id]));
        await vi.advanceTimersByTimeAsync(ATTACH_MS);
        expect(attachment.settledAfter).toBe(Math.min(delayMs, ATTACH_MS));
        await vi.advanceTimersByTimeAsync(ATTACH_MS * 4);
        const late = delayMs > ATTACH_MS;
        if (late) expect(attachment.error).toMatchObject({ name: "SandboxProviderDeadlineError" });
        else expect(attachment.value?.id).toBe("sandbox");
        expect(state.stopped).toBe(0);
        // Only the Daytona client holds local resources that a late handle must release.
        expect(state.closed).toBe(late && id === "daytona" ? 1 : 0);
      }),
      { numRuns: 60 },
    );
  });
});

describe("a provider that never answers", () => {
  const session = {
    agentProvider: "codex",
    baseBranch: "main",
    branch: "wallie/session",
    installationToken: "installation-token",
    repoFullName: "acme/app",
    sessionId: "session",
  } as const;
  const operations: Record<
    string,
    {
      deadline: "acquire" | "listRunning" | "stopById" | "validate";
      run: (connection: SandboxConnection) => Promise<unknown>;
    }
  > = {
    "creating a session sandbox": {
      deadline: "acquire",
      run: (connection) => createSessionSandbox({ ...session, connection }),
    },
    "creating a utility sandbox": {
      deadline: "acquire",
      run: (connection) =>
        createUtilitySandbox(
          {
            onSandboxCreated: async () => undefined,
            ownerId: "owner",
            timeoutMs: 60_000,
            workspaceId: "workspace",
          },
          connection,
        ),
    },
    "listing sandboxes": {
      deadline: "listRunning",
      run: (connection) => listRunningSandboxes({ connection }),
    },
    "stopping a sandbox": {
      deadline: "stopById",
      run: (connection) => stopSandboxById("sandbox", { connection }),
    },
    "validating a connection": { deadline: "validate", run: validateSandboxConnection },
  };

  // Fix: 66e300de (#312)
  it.each(Object.keys(operations))(
    "cannot hold up %s past the provider's deadline",
    async (name) => {
      const { deadline, run } = operations[name];
      for (const id of SANDBOX_PROVIDER_IDS) {
        newCloud({ request: () => new Promise(() => undefined) });
        const call = observe(run(connections[id]));
        const deadlineMs = getSandboxProviderContract(id).deadlines[deadline];
        await vi.advanceTimersByTimeAsync(deadlineMs);
        expect(call.settledAfter ?? Infinity, id).toBeLessThanOrEqual(deadlineMs);
      }
    },
  );
});

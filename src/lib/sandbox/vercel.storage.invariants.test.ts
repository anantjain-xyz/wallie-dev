import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SandboxConnection, SandboxHandle } from "./types";
import { listRunningVercelSandboxes, stopVercelSandboxById, vercelSandboxDriver } from "./vercel";

type VercelConnection = Extract<SandboxConnection, { provider: "vercel" }>;

const session = {
  id: "ses-1",
  memory: 4096,
  vcpus: 2,
  region: "test",
  runtime: "node22",
  timeout: 120_000,
  status: "running",
  requestedAt: 1,
  createdAt: 1,
  updatedAt: 1,
  cwd: "/vercel/sandbox",
};
const sandbox = {
  name: "sbx-1",
  persistent: false,
  runtime: "node22",
  status: "running",
  createdAt: 1,
  updatedAt: 1,
  currentSessionId: session.id,
};

function answer(url: string, body: string, status: number) {
  const response = new Response(body, { status });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

const onHandle =
  (call: (handle: SandboxHandle) => Promise<unknown>) =>
  async (connection: VercelConnection, fail: () => void) => {
    const handle = await vercelSandboxDriver.createUtility(
      { onSandboxCreated: async () => {}, ownerId: "run", timeoutMs: 60_000, workspaceId: "w" },
      connection,
    );
    fail();
    await call(handle);
  };

/** Every operation reports an error by throwing, or by logging when it is best effort. */
const operations: Record<
  string,
  (connection: VercelConnection, fail: () => void) => Promise<unknown>
> = {
  create: (connection, fail) => {
    fail();
    return vercelSandboxDriver.createUtility(
      { onSandboxCreated: async () => {}, ownerId: "run", timeoutMs: 60_000, workspaceId: "w" },
      connection,
    );
  },
  exec: onHandle((handle) => handle.exec("git", ["status"])),
  list: (connection, fail) => {
    fail();
    return listRunningVercelSandboxes(connection, { throwOnError: true });
  },
  listAndLog: (connection, fail) => {
    fail();
    return listRunningVercelSandboxes(connection);
  },
  readFile: onHandle((handle) => handle.readFile("/tmp/a")),
  stop: (connection, fail) => {
    fail();
    return stopVercelSandboxById("sbx-1", connection, { throwOnError: true });
  },
  writeFile: onHandle((handle) => handle.writeFile("/tmp/a", "data")),
};

const alphanumeric = (length: number) =>
  fc.stringMatching(new RegExp(`^[A-Za-z0-9]{${length}}$`)).filter((text) => /\d/.test(text));
/** The token may straddle the 1,000 and 2,048 character limits of the stored message. */
const filler = fc.oneof(
  fc.constant(0),
  fc.nat({ max: 60 }),
  fc.integer({ min: 940, max: 1010 }),
  fc.integer({ min: 1960, max: 2060 }),
);
const failureBody = fc.record({
  filler,
  kind: fc.constantFrom("html", "text", "json", "jsonString", "empty"),
  leaksToken: fc.boolean(),
});

function renderBody(
  { filler: size, kind, leaksToken }: { filler: number; kind: string; leaksToken: boolean },
  token: string,
) {
  const text = `Upstream said no ${"-".repeat(size)}${leaksToken ? ` ${token} ` : ""}end`;
  if (kind === "empty") return "";
  if (kind === "html") return `<html><body>${text}</body></html>`;
  if (kind === "json") return JSON.stringify({ error: { code: "bad", message: text } });
  if (kind === "jsonString") return JSON.stringify({ error: text });
  return text;
}

describe("Vercel Sandbox provider errors", () => {
  beforeEach(() => {
    // setImmediate stays real: writeFile() builds its upload with real streams.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Fix: cef80b59 (#569)
  for (const [name, operation] of Object.entries(operations)) {
    it(`${name}: every response that counts as a failure reports its HTTP status, request path and body, and never the token`, async () => {
      // stop() and readFile() treat these as an answer instead of an error.
      const handled = name === "stop" ? [404, 410] : name === "readFile" ? [404] : [];
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(
            ...[400, 401, 402, 403, 404, 409, 410, 422, 429, 500, 502, 503, 504].filter(
              (status) => !handled.includes(status),
            ),
          ),
          failureBody,
          alphanumeric(24),
          async (status, body, token) => {
            let failing = false;
            let failedPath = "";
            vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
              const url = input instanceof Request ? input.url : String(input);
              if (!failing) {
                return answer(url, JSON.stringify({ routes: [], sandbox, session }), 200);
              }
              failedPath = new URL(url).pathname;
              return answer(url, renderBody(body, token), status);
            });
            const log = vi.spyOn(console, "error").mockImplementation(() => {});
            log.mockClear();

            const result = operation(
              {
                credentials: { projectId: "prj_1", teamId: "team_1", token },
                provider: "vercel",
                revision: "revision-1",
              },
              () => {
                failing = true;
              },
            ).then(
              () => (log.mock.calls[0]?.[1] as { error?: string } | undefined)?.error,
              (error: Error) => error.message,
            );
            let settled = false;
            void result.then(() => (settled = true));
            while (!settled) {
              await vi.runAllTimersAsync();
              await new Promise((resolve) => setImmediate(resolve));
            }
            const message = await result;

            expect(message).toContain(String(status));
            expect(message).toContain(failedPath);
            if (body.kind !== "empty") expect(message).toContain("body: ");
            if (body.kind !== "empty") expect(message).toContain("Upstream said no");
            // A cut token still gives most of the secret away.
            expect(message).not.toContain(token.slice(0, 12));
          },
        ),
        { numRuns: 60 },
      );
    });
  }
});

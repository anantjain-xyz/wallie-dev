import { afterEach, expect, it, vi } from "vitest";

import { checkoutSandboxCheckpoint } from "@/lib/sandbox/checkout";
import { readSourceBase } from "@/lib/pipeline/source-checkpoint";
import { runBufferedSandboxCommand } from "@/lib/sandbox/command";
import { createSessionSandbox, createUtilitySandbox } from "@/lib/sandbox";
// Load the adapter during collection, not in the first test (see ./sandbox-adapters.ts).
import "@/lib/sandbox/daytona";
import type { CreateSessionSandboxInput, SandboxConnection } from "@/lib/sandbox/types";

const connection = {
  provider: "daytona",
  revision: "synthetic",
  credentials: { apiKey: "synthetic-key", apiUrl: "https://daytona.test/api", target: "test" },
} satisfies SandboxConnection;
const SHA = "a".repeat(40);
const REF = "refs/heads/wallie/checkpoints/accepted";
const BRANCH = "wallie/retry-attempt";
const providerBody =
  "https://user:password@toolbox.test/logs?auth=preview-token Bearer private-header secret command and source";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubDaytona(
  respond?: (request: Request, path: string) => Response | Promise<Response> | undefined,
) {
  const requests: { method: string; path: string; upgrade: boolean }[] = [];
  const submissions: { path: string; command: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, options);
      const url = new URL(request.url);
      const path = url.pathname;
      const upgrade = request.headers.get("Upgrade") === "websocket";
      requests.push({ method: request.method, path, upgrade });
      const override = respond?.(request, path);
      if (override) return override;
      if (upgrade) return new Response(providerBody, { status: 405 });
      if (path.endsWith("/preview-url")) {
        return Response.json({ url: "https://preview.test", token: "synthetic-preview-token" });
      }
      if (path.startsWith("/api/sandbox")) {
        return Response.json({
          id: "daytona-test",
          organizationId: "test-org",
          state: request.method === "DELETE" ? "destroyed" : "started",
          toolboxProxyUrl: "https://toolbox.test",
          labels: {},
          env: {},
        });
      }
      if (path.endsWith("/exec") && request.method === "POST") {
        const body = (await request.json()) as {
          command: string;
          runAsync: boolean;
          suppressInputEcho: boolean;
        };
        expect(body).toMatchObject({ runAsync: true, suppressInputEcho: true });
        submissions.push({ path, command: body.command });
        return Response.json({ cmdId: `command-${submissions.length}` });
      }
      if (path.endsWith("/process/session") && request.method === "POST") return Response.json({});
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      const statusPaths = submissions.map(({ path }, index) =>
        path.replace(/\/exec$/, `/command/command-${index + 1}`),
      );
      if (request.method === "GET" && statusPaths.includes(path))
        return Response.json({ exitCode: 0 });
      if (request.method === "GET" && statusPaths.some((status) => path === `${status}/logs`)) {
        expect(url.searchParams.has("follow")).toBe(false);
        return Response.json({ stdout: "", stderr: "" });
      }
      throw new Error(`Unexpected synthetic Daytona request: ${request.method} ${path}`);
    }),
  );

  return { requests, submissions };
}

function utility(timeoutMs = 120_000) {
  return createUtilitySandbox(
    { workspaceId: "workspace", ownerId: "run", timeoutMs, onSandboxCreated: vi.fn() },
    connection,
  );
}

function acquisition(overrides: Partial<CreateSessionSandboxInput> = {}) {
  return createSessionSandbox({
    implementation: "daytona",
    connection,
    agentProvider: "codex",
    baseBranch: "main",
    branch: BRANCH,
    installationToken: "synthetic-installation-token",
    mode: { kind: "checkpoint", sha: SHA, ref: REF },
    repoFullName: "acme/app",
    sessionId: "session",
    ...overrides,
  });
}

it("initializes, checks out, bootstraps, and rechecks the accepted Retry input without log follow", async () => {
  const { requests, submissions } = stubDaytona((_request, path) =>
    path.endsWith("/command/command-4/logs") ? Response.json({ stdout: `${SHA}\n` }) : undefined,
  );
  const onSandboxCreated = vi.fn(() => {
    expect(requests.some(({ path }) => path.includes("/process/session"))).toBe(false);
  });
  const sandbox = await acquisition({ onSandboxCreated });
  try {
    expect(await readSourceBase(sandbox)).toBe(SHA);
    await checkoutSandboxCheckpoint({
      sandbox,
      branch: BRANCH,
      checkpoint: { sha: SHA, ref: REF },
    });
  } finally {
    await sandbox.stop();
  }

  expect(onSandboxCreated).toHaveBeenCalledExactlyOnceWith({
    provider: "daytona",
    sandboxId: "daytona-test",
  });
  const commands = submissions.map(({ command }) => command);
  const checkout = expect.stringMatching(
    new RegExp(
      `fetch --no-tags --depth 1 origin .*?${REF}.*?\\n.*?FETCH_HEAD\\^\\{commit\\}.*?${SHA}.*?\\n.*?checkout -B .*?${BRANCH}.*?${SHA}.*?\\n.*?HEAD\\^\\{commit\\}.*?${SHA}`,
    ),
  );
  expect(commands).toEqual([
    expect.stringContaining("git init -q"),
    checkout,
    expect.stringContaining("npm install -g @openai/codex"),
    expect.stringContaining("'git' 'rev-parse' '--verify' 'HEAD^{commit}'"),
    checkout,
  ]);
  expect(commands[0]).not.toContain("git clone");
  expect(new Set(submissions.map(({ path }) => path)).size).toBe(5);
  expect(requests.filter(({ path }) => path.endsWith("/exec"))).toHaveLength(5);
  expect(requests.some(({ upgrade, path }) => upgrade || path.endsWith("/preview-url"))).toBe(
    false,
  );
});

it("rejects a mismatched retained commit before bootstrap even without a socket", async () => {
  const { submissions, requests } = stubDaytona((_request, path) =>
    path.endsWith("/command/command-2") ? Response.json({ exitCode: 72 }) : undefined,
  );
  await expect(acquisition()).rejects.toMatchObject({
    name: "SandboxCheckpointRecoveryError",
    code: "sha_mismatch",
    exitCode: 72,
  });
  expect(submissions).toHaveLength(2);
  expect(requests.some(({ upgrade }) => upgrade)).toBe(false);
  expect(requests).toContainEqual({
    method: "DELETE",
    path: "/api/sandbox/daytona-test",
    upgrade: false,
  });
});

it("polls the submitted ID until terminal, then reads stdout and stderr once", async () => {
  let statusReads = 0;
  const { requests, submissions } = stubDaytona((request, path) => {
    if (path.endsWith("/exec")) expect(request.redirect).toBe("manual");
    if (path.endsWith("/command/command-1")) {
      return Response.json([{}, { exitCode: null }, { exitCode: 17 }][statusReads++]);
    }
    if (path.endsWith("/command/command-1/logs") && !request.headers.has("Upgrade")) {
      expect(statusReads).toBe(3);
      expect(new URL(request.url).search).toBe("");
      return Response.json({ stdout: "final output\n", stderr: "failure details\n" });
    }
    return undefined;
  });
  const sandbox = await utility();
  try {
    await expect(runBufferedSandboxCommand(sandbox, "git", ["status"], {})).resolves.toEqual({
      exitCode: 17,
      stdout: "final output\n",
      stderr: "failure details\n",
    });
    expect(submissions).toHaveLength(1);
    const session = submissions[0]!.path.replace(/\/exec$/, "");
    const command = `${session}/command/command-1`;
    expect(requests.filter(({ path }) => path.startsWith(session))).toEqual([
      { method: "POST", path: `${session}/exec`, upgrade: false },
      ...Array.from({ length: 3 }, () => ({ method: "GET", path: command, upgrade: false })),
      { method: "GET", path: `${command}/logs`, upgrade: false },
      { method: "DELETE", path: session, upgrade: false },
    ]);
  } finally {
    await sandbox.stop();
  }
});

it.each([
  ["session create", "POST /process/session", /\/process\/session$/, 0],
  ["command submit", "POST /process/session/{sessionId}/exec", /\/exec$/, 1],
  [
    "command status",
    "GET /process/session/{sessionId}/command/{commandId}",
    /\/command\/command-1$/,
    1,
  ],
  [
    "command output",
    "GET /process/session/{sessionId}/command/{commandId}/logs",
    /\/command\/command-1\/logs$/,
    1,
  ],
] as const)(
  "attributes a buffered HTTP 405 to %s without retrying",
  async (operation, route, matches, submits) => {
    const { requests } = stubDaytona((_request, path) =>
      matches.test(path) ? Response.json({ message: providerBody }, { status: 405 }) : undefined,
    );
    const sandbox = await utility();
    try {
      const error = await runBufferedSandboxCommand(sandbox, "git", ["status"], {}).catch(
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject({
        name: "DaytonaError",
        message: `Daytona ${operation} failed (${route}; HTTP 405).`,
      });
      expect(error).not.toHaveProperty("cause");
      expect(error).not.toHaveProperty("headers");
      expect(
        requests.filter(({ method, path }) => method !== "DELETE" && matches.test(path)),
      ).toHaveLength(1);
      expect(requests.filter(({ path }) => path.endsWith("/exec"))).toHaveLength(submits);
      expect(requests.some(({ upgrade }) => upgrade)).toBe(false);
    } finally {
      await sandbox.stop();
    }
  },
);

it.each([
  ["command deadline", /\/command\/command-1$/],
  ["attempt cancellation", /\/exec$/],
] as const)(
  "aborts a stalled HTTP request on %s and cleans up without resubmitting",
  async (mode, stalls) => {
    let requestStarted!: (request: Request) => void;
    const started = new Promise<Request>((resolve) => {
      requestStarted = resolve;
    });
    const wireAborted = vi.fn();
    const { requests } = stubDaytona((request, path) => {
      if (!stalls.test(path)) return;
      requestStarted(request);
      return new Promise<Response>((_, reject) => {
        request.signal.addEventListener(
          "abort",
          () => {
            wireAborted();
            reject(request.signal.reason);
          },
          { once: true },
        );
      });
    });
    const deadline = mode === "command deadline";
    const attempt = new AbortController();
    const reason = new Error("attempt canceled");
    const sandbox = await utility(deadline ? 750 : undefined);
    try {
      const outcome = runBufferedSandboxCommand(sandbox, "git", ["status"], {
        signal: attempt.signal,
      }).catch((error: unknown) => error);
      const request = await started;
      if (!deadline) attempt.abort(reason);
      const error = await outcome;
      if (deadline) expect(error).toMatchObject({ name: "TimeoutError" });
      else expect(error).toBe(reason);
      expect(wireAborted).toHaveBeenCalledOnce();
      expect(request.signal.aborted).toBe(true);
      const execs = requests.filter(
        ({ method, path }) => method === "POST" && path.endsWith("/exec"),
      );
      expect(execs).toHaveLength(1);
      expect(requests).toContainEqual({
        method: "DELETE",
        path: execs[0]!.path.replace(/\/exec$/, ""),
        upgrade: false,
      });
      expect(requests.some(({ upgrade, path }) => upgrade || path.endsWith("/logs"))).toBe(false);
    } finally {
      await sandbox.stop();
    }
  },
);

it.each([
  ["command log preview", "GET /sandbox/{sandboxId}/ports/{port}/preview-url", false],
  [
    "command log WebSocket upgrade",
    "GET /process/session/{sessionId}/command/{commandId}/logs",
    true,
  ],
] as const)(
  "reports %s failure separately without exposing preview auth or resubmitting",
  async (operation, route, upgrade) => {
    const { requests } = stubDaytona((_request, path) =>
      !upgrade && path.endsWith("/preview-url")
        ? new Response(providerBody, { status: 405 })
        : undefined,
    );
    const sandbox = await utility();
    try {
      const command = await sandbox.exec("codex", ["exec"]);
      await expect(command.exitCode).rejects.toThrow(
        `Daytona ${operation} failed (${route}; HTTP 405).`,
      );
      expect(requests.filter(({ path }) => path.endsWith("/exec"))).toHaveLength(1);
      expect(requests.filter((request) => request.upgrade)).toHaveLength(upgrade ? 1 : 0);
    } finally {
      await sandbox.stop();
    }
  },
);

it("retains the midstream close code without changing the SDK's live command result", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  let closeStream!: () => void;
  const closed = new Promise<void>((resolve) => {
    closeStream = resolve;
  });
  const { requests } = stubDaytona((request) => {
    if (request.headers.get("Upgrade") !== "websocket") return;
    const pair = new WebSocketPair();
    pair[1].accept();
    void closed.then(() => pair[1].close(1011, "synthetic sensitive close reason"));
    setTimeout(() => {
      pair[1].send(new Uint8Array([1, 1, 1, ...new TextEncoder().encode("stdout")]));
    }, 10);
    return new Response(null, { status: 101, webSocket: pair[0] });
  });
  const sandbox = await utility();
  try {
    const command = await sandbox.exec("codex", ["exec"]);
    const entries = command.logs()[Symbol.asyncIterator]();
    expect((await entries.next()).value).toEqual({ data: "stdout", stream: "stdout" });
    closeStream();
    expect((await entries.next()).done).toBe(true);
    expect(await command.exitCode).toBe(0);
    expect(warn).toHaveBeenCalledWith(
      "Daytona command log WebSocket midstream failed (GET /process/session/{sessionId}/command/{commandId}/logs; close 1011).",
    );
    expect(requests.filter(({ path }) => path.endsWith("/exec"))).toHaveLength(1);
  } finally {
    closeStream();
    await sandbox.stop();
  }
});

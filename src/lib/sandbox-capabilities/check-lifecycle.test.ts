import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSessionSandbox: vi.fn(),
  loadRequiredWorkspaceSandboxConnection: vi.fn(),
  loadWorkspaceAgentConfig: vi.fn(),
  probeSandboxCapabilities: vi.fn(),
}));
vi.mock("@octokit/app", () => ({
  App: vi.fn(function MockGitHubApp() {
    return { octokit: { request: vi.fn(async () => ({ data: { token: "gh-token" } })) } };
  }),
}));
vi.mock("@/features/github/config", () => ({
  resolveGitHubAppConfig: vi.fn(() => ({ appId: "1", privateKey: "key" })),
}));
vi.mock("@/lib/agent-runner", () => ({
  loadWorkspaceAgentConfig: mocked.loadWorkspaceAgentConfig,
}));
vi.mock("@/lib/codex/tokens", () => ({ getCodexCredentialForUser: vi.fn(async () => ({})) }));
vi.mock("@/lib/claude-code/tokens", () => ({ getClaudeCodeCredentialForUser: vi.fn() }));
vi.mock("@/lib/cursor/tokens", () => ({ getCursorCredentialForUser: vi.fn() }));
vi.mock("@/lib/opencode/tokens", () => ({ getOpenCodeAuthForUser: vi.fn() }));
vi.mock("@/lib/workspaces/resource-operations", () => ({
  createWorkspaceSessionSandbox: (_admin: unknown, input: unknown) =>
    mocked.createSessionSandbox(input),
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: mocked.loadRequiredWorkspaceSandboxConnection,
}));
vi.mock("@/lib/sandbox-capabilities/probe", async (original) => ({
  ...(await original<typeof import("./probe")>()),
  probeSandboxCapabilities: mocked.probeSandboxCapabilities,
}));

import { SandboxCapabilitySection } from "@/features/settings/sandbox-capability-section";
import { STALE_SANDBOX_CAPABILITY_CHECK_MS } from "./constants";
import { readSandboxCapabilityCheckState } from "./readiness";
import {
  completeSandboxCapabilityCheck,
  getLatestSandboxCapabilityCheck,
  startSandboxCapabilityCheck,
} from "./server";

type Row = Record<string, unknown>;
const connection = { credentials: { apiKey: "k" }, provider: "e2b" as const, revision: "rev-1" };
const workspaceId = "workspace-1";
const repository = {
  default_branch: "main",
  full_name: "acme/app",
  github_installation_id: "installation-row-1",
  id: "11111111-1111-4111-8111-111111111111",
  is_archived: false,
  workspace_id: workspaceId,
};
const passing = Object.fromEntries(
  [
    "git",
    "node",
    "packageManager",
    "agentCli",
    "codexExternalSandbox",
    "playwrightPackage",
    "chromium",
    "screenshotSmoke",
  ].map((name) => [name, { detail: "ok", ok: true }]),
);

/**
 * In-memory PostgREST subset. Rows are only written by the production functions under test.
 * `loseAnswer` picks committed updates whose response never arrives.
 */
function memoryAdmin(loseAnswer: (patch: Row) => boolean = () => false) {
  const tables: Record<string, Row[]> = {
    github_repositories: [{ ...repository }],
    github_installations: [
      { id: "installation-row-1", workspace_id: workspaceId, installation_id: 1 },
    ],
    sandbox_capability_checks: [],
  };
  const admin = {
    from(table: string) {
      const filters: Array<(row: Row) => boolean> = [];
      const orders: Array<{ column: string; ascending: boolean }> = [];
      let patch: Row | null = null;
      const run = () => {
        const rows = (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
        if (patch) for (const row of rows) Object.assign(row, patch);
        for (const { column, ascending } of [...orders].reverse())
          rows.sort(
            (a, b) => String(a[column]).localeCompare(String(b[column])) * (ascending ? 1 : -1),
          );
        return rows.map((row) => ({ ...row }));
      };
      const read = (required: boolean) => {
        const row = run()[0] ?? null;
        if (patch && loseAnswer(patch))
          return { data: null, error: { code: "", message: "TypeError: fetch failed" } };
        return !row && required
          ? { data: null, error: { code: "PGRST116", message: "no row" } }
          : { data: row, error: null };
      };
      const builder = {
        select: () => builder,
        update: (value: Row) => ((patch = value), builder),
        eq: (column: string, value: unknown) => (
          filters.push((row) => row[column] === value),
          builder
        ),
        neq: (column: string, value: unknown) => (
          filters.push((row) => row[column] !== value),
          builder
        ),
        is: (column: string, value: unknown) => (
          filters.push((row) => (row[column] ?? null) === value),
          builder
        ),
        order: (column: string, options?: { ascending?: boolean }) => (
          orders.push({ column, ascending: options?.ascending !== false }),
          builder
        ),
        limit: () => builder,
        maybeSingle: async () => read(false),
        single: async () => read(true),
      };
      return builder;
    },
    // start_sandbox_capability_check: inserts one running row; checked_at defaults to now().
    rpc: async (name: string, args: Row) => {
      expect(name).toBe("start_sandbox_capability_check");
      const row = {
        id: randomUUID(),
        workspace_id: args.target_workspace_id,
        github_repository_id: args.target_github_repository_id,
        status: "running",
        capabilities: {},
        checked_at: new Date().toISOString(),
        sandbox_provider: connection.provider,
        sandbox_connection_revision: connection.revision,
      };
      tables.sandbox_capability_checks!.push(row);
      return { data: { ...row }, error: null };
    },
  };
  return admin as never;
}

const start = (admin: never) =>
  startSandboxCapabilityCheck({ admin, repositoryId: repository.id, workspaceId });
const complete = (admin: never, check: { id: string; checkedAt: string }) =>
  completeSandboxCapabilityCheck({
    admin,
    checkId: check.id,
    repository,
    startedAt: check.checkedAt,
    userId: "user-1",
    workspaceId,
  });
const readState = (admin: never, model: string) =>
  readSandboxCapabilityCheckState({
    admin,
    agent: { provider: "codex", model },
    connection,
    repositoryId: repository.id,
    workspaceId,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T00:00:00Z") });
  mocked.loadRequiredWorkspaceSandboxConnection.mockResolvedValue({
    connection,
    provider: "e2b",
  });
  mocked.createSessionSandbox.mockImplementation(async (input) => {
    await input.onSandboxCreated?.({ provider: "e2b", sandboxId: `sandbox-${randomUUID()}` });
    return { id: "sandbox", repoPath: "/repo", stop: vi.fn() };
  });
  mocked.probeSandboxCapabilities.mockResolvedValue(passing);
});
afterEach(() => vi.useRealTimers());

describe("sandbox capability check ordering", () => {
  it("keeps the newest check authoritative when an older check for a replaced model finishes later", async () => {
    const admin = memoryAdmin();
    const older = await start(admin);
    mocked.loadWorkspaceAgentConfig.mockResolvedValueOnce({ provider: "codex", model: "old" });
    let releaseOlder!: () => void;
    mocked.probeSandboxCapabilities.mockImplementationOnce(
      () => new Promise((resolve) => (releaseOlder = () => resolve(passing))),
    );
    const olderDone = complete(admin, older.check);
    await vi.waitFor(() => expect(releaseOlder).toBeTypeOf("function"));

    vi.setSystemTime(new Date("2026-12-01T00:01:00Z"));
    const newer = await start(admin);
    mocked.loadWorkspaceAgentConfig.mockResolvedValueOnce({ provider: "codex", model: "new" });
    vi.setSystemTime(new Date("2026-12-01T00:02:00Z"));
    expect((await complete(admin, newer.check)).status).toBe("success");
    expect(await readState(admin, "new")).toBe("current");

    vi.setSystemTime(new Date("2026-12-01T00:03:00Z"));
    releaseOlder();
    await olderDone;

    expect(await readState(admin, "new")).toBe("current");
  });

  it("keeps a newer success when an older check for the same settings fails later", async () => {
    const admin = memoryAdmin();
    const older = await start(admin);
    vi.setSystemTime(new Date("2026-12-01T00:01:00Z"));
    const newer = await start(admin);
    mocked.loadWorkspaceAgentConfig.mockResolvedValue({ provider: "codex", model: "new" });
    expect((await complete(admin, newer.check)).status).toBe("success");

    vi.setSystemTime(new Date("2026-12-01T00:02:00Z"));
    mocked.probeSandboxCapabilities.mockRejectedValueOnce(new Error("sandbox lost"));
    expect((await complete(admin, older.check)).status).toBe("error");

    expect(await readState(admin, "new")).toBe("current");
  });
});

describe("sandbox capability check whose committed result got no answer", () => {
  it.each([
    ["success", passing],
    ["error", { ...passing, git: { detail: "git is missing", ok: false } }],
  ])("keeps the committed %s and reports it", async (status, capabilities) => {
    const admin = memoryAdmin(
      (patch) => patch.status !== undefined && patch.capabilities === capabilities,
    );
    mocked.loadWorkspaceAgentConfig.mockResolvedValue({ provider: "codex", model: "new" });
    mocked.probeSandboxCapabilities.mockResolvedValueOnce(capabilities);
    const { check } = await start(admin);

    expect(await complete(admin, check)).toMatchObject({ capabilities, id: check.id, status });

    expect(
      await getLatestSandboxCapabilityCheck({ admin, repositoryId: repository.id, workspaceId }),
    ).toMatchObject({ capabilities, status });
  });
});

describe("repeated starts of a workspace check", () => {
  it("share the check that is still running, and start one again once it finished or went stale", async () => {
    mocked.loadWorkspaceAgentConfig.mockResolvedValue({ provider: "codex", model: "new" });
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom("start", "finish", "10 minutes", "stale window"), {
          maxLength: 12,
        }),
        async (steps) => {
          const admin = memoryAdmin();
          let running: { id: string; since: number } | null = null;
          for (const step of steps) {
            if (step === "10 minutes") vi.setSystemTime(Date.now() + 10 * 60_000);
            if (step === "stale window")
              vi.setSystemTime(Date.now() + STALE_SANDBOX_CAPABILITY_CHECK_MS + 1);
            if (step === "finish" && running) {
              await complete(admin, {
                id: running.id,
                checkedAt: new Date(running.since).toISOString(),
              });
              running = null;
            }
            if (step !== "start") continue;
            const started = await startSandboxCapabilityCheck({
              admin,
              repositoryId: repository.id,
              reuseRunning: true,
              workspaceId,
            });
            const shared =
              running !== null && Date.now() - running.since <= STALE_SANDBOX_CAPABILITY_CHECK_MS;
            expect(started.check.status).toBe("running");
            expect(started.check.id === running?.id).toBe(shared);
            expect(started.reused).toBe(shared);
            if (!shared) running = { id: started.check.id, since: Date.now() };
            vi.setSystemTime(Date.now() + 1);
          }
        },
      ),
      { examples: [[["start", "10 minutes", "start"]], [["start", "stale window", "start"]]] },
    );
  });
});

describe("sandbox capability check that hangs", () => {
  it.each([
    ["setup", 0],
    ["probe", 0],
    ["probe", 5 * 60_000],
  ])("stops during %s before it reads as interrupted, %d ms late", async (phase, lateMs) => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      now: new Date("2026-12-01T00:00:00Z"),
    });
    mocked.loadWorkspaceAgentConfig.mockResolvedValue({ provider: "codex", model: "new" });
    const stop = vi.fn();
    if (phase === "setup") {
      mocked.createSessionSandbox.mockImplementationOnce(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise((_, reject) =>
            signal.addEventListener("abort", () => (stop(), reject(signal.reason))),
          ),
      );
    } else {
      mocked.createSessionSandbox.mockResolvedValueOnce({ id: "sandbox", repoPath: "/r", stop });
      mocked.probeSandboxCapabilities.mockImplementationOnce(() => new Promise(() => {}));
    }
    const admin = memoryAdmin();
    const latest = () =>
      getLatestSandboxCapabilityCheck({ admin, repositoryId: repository.id, workspaceId });
    const { check } = await start(admin);
    // The request answers first, so the check itself can start late.
    await vi.advanceTimersByTimeAsync(lateMs);
    void complete(admin, check);

    await vi.advanceTimersByTimeAsync(13 * 60_000 - lateMs);
    expect(await latest()).toMatchObject({ status: "running" });
    expect(stop).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(90_000);
    expect(await latest()).toMatchObject({
      errorText: expect.stringContaining("took too long"),
      status: "error",
    });
    expect(stop).toHaveBeenCalledOnce();
  });
});

describe("sandbox capability check whose process died", () => {
  it.each([
    ["keeps the run button disabled while a check may still finish", 14 * 60_000, true],
    [
      "lets a manager run another check once a check could no longer be running",
      16 * 60_000,
      false,
    ],
  ])("%s", async (_name, elapsedMs, disabled) => {
    const admin = memoryAdmin();
    // The check reserved its sandbox, then the process died before completing it.
    const { check } = await start(admin);
    mocked.loadWorkspaceAgentConfig.mockResolvedValueOnce({ provider: "codex", model: "new" });
    mocked.probeSandboxCapabilities.mockImplementationOnce(() => new Promise(() => {}));
    void complete(admin, check);
    await vi.waitFor(() => expect(mocked.probeSandboxCapabilities).toHaveBeenCalled());
    vi.setSystemTime(Date.now() + elapsedMs);
    expect(await readState(admin, "new")).toBe(disabled ? "running" : "failed");

    const latest = await getLatestSandboxCapabilityCheck({
      admin,
      repositoryId: repository.id,
      workspaceId,
    });
    const markup = renderToStaticMarkup(
      createElement(SandboxCapabilitySection, {
        canManage: true,
        initialCheck: latest,
        repositories: [
          { id: repository.id, fullName: repository.full_name, isArchived: false } as never,
        ],
        sandboxConnected: true,
        setFlashMessage: () => {},
        workspaceId: "00000000-0000-4000-8000-000000000001",
      }),
    );
    const button = markup.match(/<button[^>]*class="ui-button-primary"[^>]*>/)?.[0];
    expect(button).toBeDefined();
    expect(button!.includes("disabled")).toBe(disabled);
    if (!disabled) {
      expect(latest).toMatchObject({
        errorText: expect.stringContaining("interrupted"),
        status: "error",
      });
    }
  });
});

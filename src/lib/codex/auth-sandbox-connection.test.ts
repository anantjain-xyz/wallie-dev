import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  getEnabledSandboxProviders: vi.fn(),
  loadWorkspaceSandboxConnection: vi.fn(),
  loadWorkspaceSandboxSettings: vi.fn(),
  SandboxConnectionInvalidError: class SandboxConnectionInvalidError extends Error {},
}));

vi.mock("@/lib/sandbox-connections/server", () => ({
  getEnabledSandboxProviders: mocked.getEnabledSandboxProviders,
  loadWorkspaceSandboxConnection: mocked.loadWorkspaceSandboxConnection,
  loadWorkspaceSandboxSettings: mocked.loadWorkspaceSandboxSettings,
  SandboxConnectionInvalidError: mocked.SandboxConnectionInvalidError,
}));

import type { SandboxProvider } from "@/lib/sandbox/types";

import {
  CodexAuthSandboxUnavailableError,
  codexAuthSandboxProviderOrder,
  loadCodexAuthSandboxConnection,
} from "./auth-sandbox-connection";

const admin = {} as Parameters<typeof loadCodexAuthSandboxConnection>[0];

function record(provider: SandboxProvider, status: "connected" | "error") {
  return {
    connection: { credentials: {}, provider, revision: `${provider}-revision` },
    preview: { status },
  };
}

function givenConnections(
  activeProvider: SandboxProvider,
  connections: Partial<Record<SandboxProvider, ReturnType<typeof record> | Error | null>>,
  enabled: SandboxProvider[] = ["vercel", "e2b", "daytona"],
) {
  mocked.loadWorkspaceSandboxSettings.mockResolvedValue({ activeProvider, revision: 1 });
  mocked.getEnabledSandboxProviders.mockReturnValue(enabled);
  mocked.loadWorkspaceSandboxConnection.mockImplementation(
    async (_admin: unknown, _workspaceId: string, provider: SandboxProvider) => {
      const value = connections[provider] ?? null;
      if (value instanceof Error) throw value;
      return value;
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("codexAuthSandboxProviderOrder", () => {
  it("tries the active provider first, then the other enabled providers in order", () => {
    expect(codexAuthSandboxProviderOrder("daytona", ["vercel", "e2b", "daytona"])).toEqual([
      "daytona",
      "vercel",
      "e2b",
    ]);
    expect(codexAuthSandboxProviderOrder("vercel", ["vercel", "e2b", "daytona"])).toEqual([
      "vercel",
      "e2b",
      "daytona",
    ]);
  });

  it("skips an active provider the deployment disabled", () => {
    expect(codexAuthSandboxProviderOrder("vercel", ["e2b", "daytona"])).toEqual(["e2b", "daytona"]);
  });
});

describe("loadCodexAuthSandboxConnection", () => {
  it("uses the active provider when it is connected", async () => {
    givenConnections("e2b", {
      daytona: record("daytona", "connected"),
      e2b: record("e2b", "connected"),
      vercel: record("vercel", "connected"),
    });

    const result = await loadCodexAuthSandboxConnection(admin, "workspace-1");

    expect(result.provider).toBe("e2b");
    expect(result.connection.revision).toBe("e2b-revision");
    expect(mocked.loadWorkspaceSandboxConnection).toHaveBeenCalledTimes(1);
    expect(mocked.loadWorkspaceSandboxConnection).toHaveBeenCalledWith(admin, "workspace-1", "e2b");
  });

  it("falls back to the first connected provider when the active one is missing", async () => {
    givenConnections("vercel", {
      daytona: record("daytona", "connected"),
      e2b: record("e2b", "connected"),
    });

    const result = await loadCodexAuthSandboxConnection(admin, "workspace-1");

    expect(result.provider).toBe("e2b");
    expect(mocked.loadWorkspaceSandboxConnection.mock.calls.map((call) => call[2])).toEqual([
      "vercel",
      "e2b",
    ]);
  });

  it("skips providers whose saved connection failed validation", async () => {
    givenConnections("vercel", {
      daytona: record("daytona", "connected"),
      e2b: record("e2b", "error"),
      vercel: record("vercel", "error"),
    });

    await expect(loadCodexAuthSandboxConnection(admin, "workspace-1")).resolves.toMatchObject({
      provider: "daytona",
    });
  });

  it("skips connections the deployment policy rejects", async () => {
    givenConnections("daytona", {
      daytona: new mocked.SandboxConnectionInvalidError("Daytona API URL is not allowed."),
      vercel: record("vercel", "connected"),
    });

    await expect(loadCodexAuthSandboxConnection(admin, "workspace-1")).resolves.toMatchObject({
      provider: "vercel",
    });
  });

  it("ignores connected providers the deployment disabled", async () => {
    givenConnections(
      "vercel",
      { daytona: record("daytona", "connected"), vercel: record("vercel", "connected") },
      ["e2b", "daytona"],
    );

    await expect(loadCodexAuthSandboxConnection(admin, "workspace-1")).resolves.toMatchObject({
      provider: "daytona",
    });
    expect(mocked.loadWorkspaceSandboxConnection).not.toHaveBeenCalledWith(
      admin,
      "workspace-1",
      "vercel",
    );
  });

  it("explains that the other Codex credentials need no sandbox when none is connected", async () => {
    givenConnections("vercel", { e2b: record("e2b", "error") });

    const result = loadCodexAuthSandboxConnection(admin, "workspace-1");

    await expect(result).rejects.toBeInstanceOf(CodexAuthSandboxUnavailableError);
    await expect(result).rejects.toThrow(
      "A Codex access token or OpenAI API key doesn't need a sandbox.",
    );
  });

  it("propagates unexpected load failures", async () => {
    givenConnections("vercel", { vercel: new Error("database unavailable") });

    await expect(loadCodexAuthSandboxConnection(admin, "workspace-1")).rejects.toThrow(
      "database unavailable",
    );
  });
});

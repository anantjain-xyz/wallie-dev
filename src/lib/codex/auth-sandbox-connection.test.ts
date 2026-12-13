import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  loadWorkspaceSandboxConnection: vi.fn(),
  loadWorkspaceSandboxOverview: vi.fn(),
  SandboxConnectionInvalidError: class SandboxConnectionInvalidError extends Error {},
}));

vi.mock("@/lib/sandbox-connections/server", () => ({
  loadWorkspaceSandboxConnection: mocked.loadWorkspaceSandboxConnection,
  loadWorkspaceSandboxOverview: mocked.loadWorkspaceSandboxOverview,
  SandboxConnectionInvalidError: mocked.SandboxConnectionInvalidError,
}));

import type { SandboxProvider } from "@/lib/sandbox/types";

import { loadCodexAuthSandboxConnection } from "./auth-sandbox-connection";
import { CodexAuthSandboxUnavailableError } from "./auth-sandbox-selection";

const admin = {} as Parameters<typeof loadCodexAuthSandboxConnection>[0];

type Status = "connected" | "error";

function givenOverview(
  activeProvider: SandboxProvider,
  statuses: Partial<Record<SandboxProvider, Status>>,
  lastValidationError: string | null = null,
) {
  const preview = (status: Status | undefined) =>
    status ? { connectionRevision: "revision-1", lastValidationError, status } : null;
  mocked.loadWorkspaceSandboxOverview.mockResolvedValue({
    activeProvider,
    connections: {
      daytona: preview(statuses.daytona),
      e2b: preview(statuses.e2b),
      vercel: preview(statuses.vercel),
    },
    enabledProviders: ["vercel", "e2b", "daytona"],
    revision: 1,
    updatedAt: null,
  });
}

function record(provider: SandboxProvider, status: Status = "connected") {
  return {
    connection: { credentials: {}, provider, revision: `${provider}-revision` },
    preview: { status },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("loadCodexAuthSandboxConnection", () => {
  it("uses the active provider when it is connected", async () => {
    givenOverview("e2b", { daytona: "connected", e2b: "connected", vercel: "connected" });
    mocked.loadWorkspaceSandboxConnection.mockResolvedValue(record("e2b"));

    const result = await loadCodexAuthSandboxConnection(admin, "workspace-1");

    expect(result).toMatchObject({ connection: { revision: "e2b-revision" }, provider: "e2b" });
    expect(mocked.loadWorkspaceSandboxConnection).toHaveBeenCalledExactlyOnceWith(
      admin,
      "workspace-1",
      "e2b",
    );
  });

  it("decrypts only the chosen provider, so a broken non-ready connection can't fail sign-in", async () => {
    givenOverview("vercel", { daytona: "connected", e2b: "error" });
    mocked.loadWorkspaceSandboxConnection.mockImplementation(
      async (_admin: unknown, _workspaceId: string, provider: SandboxProvider) => {
        if (provider !== "daytona")
          throw new Error("Unsupported state or unable to authenticate data");
        return record("daytona");
      },
    );

    await expect(loadCodexAuthSandboxConnection(admin, "workspace-1")).resolves.toMatchObject({
      provider: "daytona",
    });
    expect(mocked.loadWorkspaceSandboxConnection).toHaveBeenCalledExactlyOnceWith(
      admin,
      "workspace-1",
      "daytona",
    );
  });

  it("explains what is wrong with the default connection when nothing qualifies", async () => {
    givenOverview("e2b", { e2b: "error" }, "Saved E2B connection is not valid.");

    const result = loadCodexAuthSandboxConnection(admin, "workspace-1");

    await expect(result).rejects.toBeInstanceOf(CodexAuthSandboxUnavailableError);
    await expect(result).rejects.toThrow(
      "Saved E2B connection is not valid. Connect a sandbox provider for this workspace before signing in with ChatGPT. A Codex access token or OpenAI API key doesn’t need a sandbox.",
    );
    expect(mocked.loadWorkspaceSandboxConnection).not.toHaveBeenCalled();
  });

  it("rejects a connection that changed after the preview was read", async () => {
    givenOverview("vercel", { vercel: "connected" });
    mocked.loadWorkspaceSandboxConnection.mockResolvedValue(record("vercel", "error"));

    await expect(loadCodexAuthSandboxConnection(admin, "workspace-1")).rejects.toBeInstanceOf(
      CodexAuthSandboxUnavailableError,
    );
  });

  it("reports a policy rejection of the chosen connection as unavailable", async () => {
    givenOverview("daytona", { daytona: "connected" });
    mocked.loadWorkspaceSandboxConnection.mockRejectedValue(
      new mocked.SandboxConnectionInvalidError("Daytona API URL is not allowed."),
    );

    await expect(loadCodexAuthSandboxConnection(admin, "workspace-1")).rejects.toThrow(
      new CodexAuthSandboxUnavailableError("Daytona API URL is not allowed."),
    );
  });

  it("propagates unexpected load failures", async () => {
    mocked.loadWorkspaceSandboxOverview.mockRejectedValue(new Error("database unavailable"));

    await expect(loadCodexAuthSandboxConnection(admin, "workspace-1")).rejects.toThrow(
      "database unavailable",
    );
  });
});

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
  loadCodexAuthSandboxConnection: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
  resolveAuthenticatedSettingsPath: vi.fn(),
  startCodexDeviceAuthFlow: vi.fn(),
}));

const sandboxConnection = {
  credentials: { apiKey: "e2b_secret" },
  provider: "e2b" as const,
  revision: "revision-2",
};

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));

vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: mocked.getSupabaseUserOrNull,
}));

vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth");
  return {
    ...actual,
    resolveAuthenticatedSettingsPath: mocked.resolveAuthenticatedSettingsPath,
  };
});

vi.mock("@/lib/codex/device-auth", () => ({
  startCodexDeviceAuthFlow: mocked.startCodexDeviceAuthFlow,
}));

vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

vi.mock("@/lib/codex/auth-sandbox-connection", () => ({
  loadCodexAuthSandboxConnection: mocked.loadCodexAuthSandboxConnection,
}));

import { SANDBOX_TIMEOUT_MESSAGE } from "@/lib/codex/contracts";
import { GET } from "@/app/auth/codex/route";
import { CodexAuthSandboxUnavailableError } from "@/lib/codex/auth-sandbox-selection";

describe("GET /auth/codex", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocked.createSupabaseAdminClient.mockReturnValue({});
    mocked.createSupabaseServerClient.mockResolvedValue({});
    mocked.getSupabaseUserOrNull.mockResolvedValue({ id: "user-123" });
    mocked.loadCodexAuthSandboxConnection.mockResolvedValue({
      connection: sandboxConnection,
      provider: "e2b",
    });
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      context: {
        workspace: { id: "workspace-123" },
      },
      ok: true,
    });
    mocked.resolveAuthenticatedSettingsPath.mockResolvedValue("/settings/integrations");
    mocked.startCodexDeviceAuthFlow.mockResolvedValue({
      error: null,
      expiresAt: "2026-05-19T00:10:00.000Z",
      flowId: "flow-1",
      status: "prompted",
      userCode: "ABCD-EFGH",
      verificationUri: "https://chatgpt.com/activate",
    });
  });

  it("redirects direct authenticated navigation back to settings with a device-flow flash", async () => {
    const response = await GET(new NextRequest("https://wallie.dev/auth/codex"));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://wallie.dev/settings/integrations?codex_connect=chatgpt_device_required",
    );
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(mocked.startCodexDeviceAuthFlow).not.toHaveBeenCalled();
  });

  it.each([
    ["a sandbox that didn't start in time as a retryable 503", SANDBOX_TIMEOUT_MESSAGE, 503],
    ["any other start failure as a 500", "Failed to start Codex sign-in.", 500],
  ])("answers %s", async (_case, error, status) => {
    mocked.startCodexDeviceAuthFlow.mockResolvedValueOnce({
      error,
      expiresAt: "2026-05-19T00:10:00.000Z",
      flowId: "flow-1",
      status: "error",
      userCode: null,
      verificationUri: null,
    });

    const response = await GET(
      new NextRequest("http://localhost:3000/auth/codex?workspaceId=workspace-123", {
        headers: { accept: "application/json" },
      }),
    );

    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error, status: "error" });
  });

  it("logs a thrown start failure and answers with a fixed sentence", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocked.startCodexDeviceAuthFlow.mockRejectedValueOnce(new Error("private provider text"));

    const response = await GET(
      new NextRequest("http://localhost:3000/auth/codex?workspaceId=workspace-123", {
        headers: { accept: "application/json" },
      }),
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Failed to start Codex sign-in." });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it("starts a device-code flow for authenticated JSON requests", async () => {
    const response = await GET(
      new NextRequest(
        "http://localhost:3000/auth/codex?next=/w/acme/onboarding?step=runtime&workspaceId=workspace-123",
        {
          headers: { accept: "application/json" },
        },
      ),
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      flowId: "flow-1",
      status: "prompted",
      userCode: "ABCD-EFGH",
    });
    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith("workspace-123");
    expect(mocked.loadCodexAuthSandboxConnection).toHaveBeenCalledWith(
      expect.anything(),
      "workspace-123",
    );
    expect(mocked.startCodexDeviceAuthFlow).toHaveBeenCalledWith({
      connection: sandboxConnection,
      userId: "user-123",
      workspaceId: "workspace-123",
    });
  });

  it("blocks device-code flow when no sandbox provider is connected", async () => {
    mocked.loadCodexAuthSandboxConnection.mockRejectedValueOnce(
      new CodexAuthSandboxUnavailableError(),
    );

    const response = await GET(
      new NextRequest("http://localhost:3000/auth/codex?workspaceId=workspace-123", {
        headers: { accept: "application/json" },
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error:
        "Connect a sandbox provider for this workspace before signing in with ChatGPT. A Codex access token or OpenAI API key doesn’t need a sandbox.",
    });
    expect(mocked.startCodexDeviceAuthFlow).not.toHaveBeenCalled();
  });

  it("returns workspace access failures before starting a device-code flow", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValueOnce({
      error: "Workspace not found.",
      ok: false,
      status: 404,
    });

    const response = await GET(
      new NextRequest("http://localhost:3000/auth/codex?workspaceId=workspace-404", {
        headers: { accept: "application/json" },
      }),
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Workspace not found." });
    expect(mocked.loadCodexAuthSandboxConnection).not.toHaveBeenCalled();
    expect(mocked.startCodexDeviceAuthFlow).not.toHaveBeenCalled();
  });

  it("sends unauthenticated users through login", async () => {
    mocked.getSupabaseUserOrNull.mockResolvedValue(null);

    const response = await GET(new NextRequest("http://localhost:3000/auth/codex?next=/settings"));

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/login");
  });
});

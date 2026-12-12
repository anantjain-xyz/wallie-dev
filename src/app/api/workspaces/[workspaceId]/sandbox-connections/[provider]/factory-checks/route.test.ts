import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  loadSandboxConnectionFactoryChecks: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));

vi.mock("@/lib/factory-definitions/connection-checks", () => ({
  loadSandboxConnectionFactoryChecks: mocked.loadSandboxConnectionFactoryChecks,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { GET } from "./route";

const workspaceId = "a0000000-0000-4000-8000-000000000001";
const supabase = { from: vi.fn() };
const url = (provider: string) =>
  `http://localhost/api/workspaces/${workspaceId}/sandbox-connections/${provider}/factory-checks`;
const context = (provider: string) => ({ params: Promise.resolve({ provider, workspaceId }) });

beforeEach(() => vi.resetAllMocks());

describe("GET sandbox connection factory checks", () => {
  it("loads the provider's factories through the manager's RLS client", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: true,
      context: { supabase, workspace: { id: workspaceId } },
    });
    const payload = {
      provider: "e2b",
      connectionRevision: "revision-2",
      hasFactoryDefinitions: true,
      factories: [],
    };
    mocked.loadSandboxConnectionFactoryChecks.mockResolvedValue(payload);

    const response = await GET(new Request(url("e2b")), context("e2b"));

    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith(workspaceId, {
      requireManager: true,
    });
    expect(mocked.loadSandboxConnectionFactoryChecks).toHaveBeenCalledWith({
      client: supabase,
      workspaceId,
      provider: "e2b",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual(payload);
  });

  it("refuses members who cannot manage the workspace", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: false,
      status: 403,
      error: "Workspace manager access is required.",
    });

    const response = await GET(new Request(url("vercel")), context("vercel"));

    expect(response.status).toBe(403);
    expect(mocked.loadSandboxConnectionFactoryChecks).not.toHaveBeenCalled();
  });

  it("rejects an unknown provider before checking access", async () => {
    const response = await GET(new Request(url("fake")), context("fake"));

    expect(response.status).toBe(404);
    expect(mocked.requireWorkspaceAccessById).not.toHaveBeenCalled();
  });

  it("hides loader failures behind a generic error", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: true,
      context: { supabase, workspace: { id: workspaceId } },
    });
    mocked.loadSandboxConnectionFactoryChecks.mockRejectedValue(new Error("relation secret"));

    const response = await GET(new Request(url("daytona")), context("daytona"));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Could not load factory sandbox checks." });
  });
});

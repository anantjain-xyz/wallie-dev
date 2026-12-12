import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  after: vi.fn(),
  createSupabaseAdminClient: vi.fn(),
  readFactoryDefinitionCapabilityCheck: vi.fn(),
  startFactoryDefinitionCapabilityCheck: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mocked.after,
}));
vi.mock("@/lib/factory-definitions/capability-checks", () => ({
  readFactoryDefinitionCapabilityCheck: mocked.readFactoryDefinitionCapabilityCheck,
  startFactoryDefinitionCapabilityCheck: mocked.startFactoryDefinitionCapabilityCheck,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { GET, POST } from "./route";

const workspaceId = "a0000000-0000-4000-8000-000000000001";
const actorUserId = "a0000000-0000-4000-8000-000000000002";
const factoryId = "a0000000-0000-4000-8000-000000000009";
const targetId = "a0000000-0000-4000-8000-000000000003";
const repositoryId = "a0000000-0000-4000-8000-000000000005";
const url = `http://localhost/api/workspaces/${workspaceId}/factories/${factoryId}/definition/capability-check`;
const context = (id = factoryId) => ({ params: Promise.resolve({ workspaceId, factoryId: id }) });
const check = { id: "a0000000-0000-4000-8000-000000000004", status: "running" };
const runtime = { provider: "codex", model: "gpt-5.6-sol" };

function authorize() {
  const admin = { rpc: vi.fn() };
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: { user: { id: actorUserId }, workspace: { id: workspaceId } },
  });
  mocked.createSupabaseAdminClient.mockReturnValue(admin);
  return admin;
}

beforeEach(() => vi.resetAllMocks());

describe("per-factory definition capability check", () => {
  it("reads the named factory's runtime check", async () => {
    const admin = authorize();
    mocked.readFactoryDefinitionCapabilityCheck.mockResolvedValue({ ok: true, check });
    const query = new URLSearchParams({
      draftId: targetId,
      repositoryId,
      agentProvider: runtime.provider,
      agentModel: runtime.model,
    });

    const response = await GET(new Request(`${url}?${query}`), context());

    expect(response.status).toBe(200);
    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith(workspaceId, {
      requireManager: true,
    });
    expect(mocked.readFactoryDefinitionCapabilityCheck).toHaveBeenCalledWith({
      admin,
      workspaceId,
      factoryId,
      target: { kind: "draft", id: targetId },
      repositoryId,
      runtime,
    });
  });

  it("starts the check for the named factory only once per request", async () => {
    const admin = authorize();
    const complete = vi.fn();
    mocked.startFactoryDefinitionCapabilityCheck.mockResolvedValue({ ok: true, check, complete });

    const response = await POST(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: { kind: "revision", id: targetId }, repositoryId, runtime }),
      }),
      context(),
    );

    expect(response.status).toBe(202);
    expect(mocked.startFactoryDefinitionCapabilityCheck).toHaveBeenCalledOnce();
    expect(mocked.startFactoryDefinitionCapabilityCheck).toHaveBeenCalledWith({
      admin,
      workspaceId,
      factoryId,
      actorUserId,
      target: { kind: "revision", id: targetId },
      repositoryId,
      runtime,
    });
    expect(mocked.after).toHaveBeenCalledOnce();
    expect(complete).not.toHaveBeenCalled();
  });

  it("rejects a malformed factory id before any access check", async () => {
    const response = await GET(
      new Request(`${url}?revisionId=${targetId}`),
      context("not-a-factory"),
    );

    expect(response.status).toBe(400);
    expect(mocked.requireWorkspaceAccessById).not.toHaveBeenCalled();
  });

  it("refuses members who cannot manage the workspace", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: false,
      status: 403,
      error: "Workspace manager access is required.",
    });

    const response = await POST(
      new Request(url, {
        method: "POST",
        body: JSON.stringify({ target: { kind: "revision", id: targetId } }),
      }),
      context(),
    );

    expect(response.status).toBe(403);
    expect(mocked.startFactoryDefinitionCapabilityCheck).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAccess: vi.fn(),
  adminClient: vi.fn(),
  load: vi.fn(),
  mutate: vi.fn(),
  selectFactory: vi.fn(),
}));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: mocks.requireAccess }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: mocks.adminClient }));
vi.mock("@/lib/factory-definitions/storage", () => ({ selectFactory: mocks.selectFactory }));
vi.mock("@/lib/factory-definitions/settings", () => ({
  loadFactorySettings: mocks.load,
  mutateFactorySettings: mocks.mutate,
}));

import {
  GET as GET_SCOPED,
  POST as POST_SCOPED,
} from "../../factories/[factoryId]/definition/settings/route";
import { GET, POST } from "./route";

const workspaceId = "54200000-0006-4000-8000-000000000001";
const actorUserId = "54200000-0006-4000-8000-000000000002";
const draftId = "54200000-0006-4000-8000-000000000003";
const scopedClient = { scope: "user" };
const adminClient = { scope: "service" };
const context = { params: Promise.resolve({ workspaceId }) };
const routeUrl = "http://localhost/api/workspaces/" + workspaceId + "/factory-definition/settings";

function authorize(role: "member" | "admin") {
  mocks.requireAccess.mockResolvedValue({
    ok: true,
    context: {
      currentMember: { role },
      workspace: { id: workspaceId },
      supabase: scopedClient,
      user: { id: actorUserId },
    },
  });
}

function post(body: unknown) {
  return POST(new Request(routeUrl, { method: "POST", body: JSON.stringify(body) }), context);
}

beforeEach(() => vi.resetAllMocks());

it.each([
  ["member", false],
  ["admin", true],
] as const)(
  "loads Settings through the %s session and preserves the draft access boundary",
  async (role, includeDraft) => {
    authorize(role);
    mocks.load.mockResolvedValue(null);
    const response = await GET(new Request(routeUrl), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ snapshot: null });
    expect(mocks.load).toHaveBeenCalledWith(scopedClient, workspaceId, includeDraft, undefined);
    expect(mocks.selectFactory).not.toHaveBeenCalled();
    expect(mocks.adminClient).not.toHaveBeenCalled();
  },
);

describe("per-factory settings read", () => {
  const factoryId = "54200000-0006-4000-8000-000000000005";
  const scopedUrl = `http://localhost/api/workspaces/${workspaceId}/factories/${factoryId}/definition/settings`;
  const scopedContext = { params: Promise.resolve({ workspaceId, factoryId }) };
  const getScoped = () => GET_SCOPED(new Request(scopedUrl), scopedContext);

  it.each([
    ["member", false],
    ["admin", true],
  ] as const)(
    "reads a non-default factory through the %s session with the same draft boundary",
    async (role, includeDraft) => {
      authorize(role);
      mocks.selectFactory.mockResolvedValue({
        data: { id: factoryId, name: "Mobile", is_default: false },
        error: null,
      });
      mocks.load.mockResolvedValue(null);
      const response = await getScoped();
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      await expect(response.json()).resolves.toEqual({ snapshot: null });
      expect(mocks.requireAccess).toHaveBeenCalledWith(workspaceId);
      expect(mocks.selectFactory).toHaveBeenCalledWith(scopedClient, workspaceId, factoryId);
      expect(mocks.load).toHaveBeenCalledWith(scopedClient, workspaceId, includeDraft, factoryId);
      expect(mocks.adminClient).not.toHaveBeenCalled();
    },
  );

  it("reports a factory the session cannot see, including one from another workspace, as unavailable", async () => {
    authorize("admin");
    // RLS and the workspace filter hide a factory outside the authorized workspace.
    mocks.selectFactory.mockResolvedValue({ data: null, error: null });
    const response = await getScoped();
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Selected factory unavailable." });
    expect(mocks.selectFactory).toHaveBeenCalledWith(scopedClient, workspaceId, factoryId);
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it("refuses a workspace the viewer does not belong to before reading any factory", async () => {
    mocks.requireAccess.mockResolvedValue({
      ok: false,
      status: 404,
      error: "Workspace not found.",
    });
    const response = await getScoped();
    expect(response.status).toBe(404);
    expect(mocks.selectFactory).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it("rejects a malformed factory id", async () => {
    const response = await GET_SCOPED(new Request(scopedUrl), {
      params: Promise.resolve({ workspaceId, factoryId: "not-a-factory" }),
    });
    expect(response.status).toBe(400);
    expect(mocks.requireAccess).not.toHaveBeenCalled();
  });

  it("hides a failed factory lookup behind a generic error", async () => {
    authorize("admin");
    mocks.selectFactory.mockResolvedValue({ data: null, error: new Error("boom") });
    const response = await getScoped();
    expect(response.status).toBe(500);
    expect(mocks.load).not.toHaveBeenCalled();
  });
});

it("passes the displayed revision through and reports a publication conflict", async () => {
  authorize("admin");
  mocks.adminClient.mockReturnValue(adminClient);
  mocks.mutate.mockResolvedValue({ ok: false, status: 409, error: "The factory draft changed." });
  const command = { action: "publish", expectedActivationNumber: 2, draftId };
  const response = await post(command);
  expect(mocks.requireAccess).toHaveBeenCalledWith(workspaceId, { requireManager: true });
  expect(mocks.mutate).toHaveBeenCalledWith({
    client: adminClient,
    workspaceId,
    actorUserId,
    command,
  });
  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toEqual({ error: "The factory draft changed." });
});

it("keeps a selected factory on the shared latest-draft publication command", async () => {
  authorize("admin");
  const factoryId = "54200000-0006-4000-8000-000000000004";
  const command = { action: "publish", expectedActivationNumber: 0, draftId };
  mocks.adminClient.mockReturnValue(adminClient);
  mocks.mutate.mockResolvedValue({ ok: true, snapshot: { activationNumber: 1 } });
  const response = await POST_SCOPED(
    new Request(
      `http://localhost/api/workspaces/${workspaceId}/factories/${factoryId}/definition/settings`,
      {
        method: "POST",
        body: JSON.stringify(command),
      },
    ),
    { params: Promise.resolve({ workspaceId, factoryId }) },
  );
  expect(response.status).toBe(200);
  expect(mocks.mutate).toHaveBeenCalledWith({
    client: adminClient,
    workspaceId,
    factoryId,
    actorUserId,
    command,
  });
});

it("rejects a save without the displayed draft token before obtaining the service client", async () => {
  authorize("admin");
  const response = await post({
    action: "save",
    expectedActivationNumber: 0,
    patch: {
      kind: "agent",
      agent: {
        provider: "codex",
        model: "gpt-5.6-sol",
        effort: null,
        stallTimeoutMs: 300_000,
        maxRetries: 2,
      },
    },
  });
  expect(response.status).toBe(400);
  expect(mocks.adminClient).not.toHaveBeenCalled();
  expect(mocks.mutate).not.toHaveBeenCalled();
});

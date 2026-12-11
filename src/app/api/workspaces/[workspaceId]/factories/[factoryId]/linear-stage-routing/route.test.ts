import { afterEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock("@/lib/linear-routing/server", () => ({
  readFactoryLinearStageRouting: mocked.read,
  saveFactoryLinearStageRouting: mocked.save,
}));
vi.mock("@/lib/factories/route-context", () => ({
  factoryResponseHeaders: {},
  resolveFactoryRouteContext: mocked.resolve,
}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({}) }));

import { GET, PUT } from "./route";

const WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const FACTORY_ID = "00000000-0000-4000-8000-0000000000fb";
const params = Promise.resolve({ workspaceId: WORKSPACE_ID, factoryId: FACTORY_ID });

function allow() {
  mocked.resolve.mockResolvedValue({
    ok: true,
    workspaceId: WORKSPACE_ID,
    factoryId: FACTORY_ID,
    access: { user: { id: "user-1" } },
  });
}

function put(body: unknown) {
  return new Request("http://localhost/x", { body: JSON.stringify(body), method: "PUT" });
}

describe("/factories/[factoryId]/linear-stage-routing", () => {
  afterEach(() => vi.clearAllMocks());

  it("reads the routing of the factory in the URL", async () => {
    allow();
    mocked.read.mockResolvedValue({ canManage: true });
    const response = await GET(new Request("http://localhost/x"), { params });
    expect(response.status).toBe(200);
    expect(mocked.read).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: "user-1",
        factoryId: FACTORY_ID,
        workspaceId: WORKSPACE_ID,
      }),
    );
  });

  it("saves stage targets for that factory only", async () => {
    allow();
    mocked.save.mockResolvedValue({ reworkStageSlug: "fix" });
    const routing = {
      expectedFactoryRevisionId: null,
      landStageSlug: null,
      reworkStageSlug: "fix",
    };
    const response = await PUT(put(routing), { params });
    expect(response.status).toBe(200);
    expect(mocked.save).toHaveBeenCalledWith(
      expect.objectContaining({ factoryId: FACTORY_ID, routing, workspaceId: WORKSPACE_ID }),
    );
  });

  it("rejects an invalid stage slug before calling the database", async () => {
    allow();
    const response = await PUT(put({ landStageSlug: null, reworkStageSlug: "Not A Slug" }), {
      params,
    });
    expect(response.status).toBe(400);
    expect(mocked.save).not.toHaveBeenCalled();
  });

  it.each([
    ["PT422", 422],
    ["PT409", 409],
    ["42501", 403],
  ])("maps save error %s to HTTP %d", async (code, status) => {
    allow();
    mocked.save.mockRejectedValue({ code });
    const response = await PUT(put({ landStageSlug: null, reworkStageSlug: "fix" }), { params });
    expect(response.status).toBe(status);
  });

  it("stops at the route context when the factory is not visible", async () => {
    mocked.resolve.mockResolvedValue({ ok: false, response: new Response(null, { status: 404 }) });
    const response = await GET(new Request("http://localhost/x"), { params });
    expect(response.status).toBe(404);
    expect(mocked.read).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { GET, PUT } from "./route";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    rpc: mocks.rpc,
    from: () => {
      throw new Error("The route reads only through the bot model RPCs.");
    },
  }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const workspaceId = "b0780000-0000-4000-8000-000000000001";
const params = (id = workspaceId) => ({ params: Promise.resolve({ workspaceId: id }) });
const row = (model: string | null, revision: number, canManage = true) => ({
  model,
  revision,
  updated_at: revision === 0 ? null : "2026-12-24T00:00:00.000Z",
  can_manage: canManage,
});
const get = () => new Request(`https://wallie.test/api/workspaces/${workspaceId}/bot-model`);
function put(body: unknown) {
  return new Request(`https://wallie.test/api/workspaces/${workspaceId}/bot-model`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.rpc.mockImplementation(async (name: string) =>
    name === "get_workspace_bot_model"
      ? { data: row(null, 0, false), error: null }
      : { data: row("anthropic/claude-opus-5.5", 1), error: null },
  );
});

describe("workspace bot model route: GET", () => {
  it("answers the default and whether the viewer may change it, privately", async () => {
    const response = await GET(get(), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("get_workspace_bot_model", {
      p_workspace_id: workspaceId,
    });
    await expect(response.json()).resolves.toEqual({
      botModel: { model: null, revision: 0, updatedAt: null, canManage: false },
    });
  });

  it("answers a chosen default", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: row("openai/gpt-6.2-sol", 3), error: null });
    await expect((await GET(get(), params())).json()).resolves.toEqual({
      botModel: {
        model: "openai/gpt-6.2-sol",
        revision: 3,
        updatedAt: "2026-12-24T00:00:00.000Z",
        canManage: true,
      },
    });
  });

  it("answers 404 for a non-member or a bad id, and 401 when signed out", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "x" } });
    const refused = await GET(get(), params());
    expect(refused.status).toBe(404);
    await expect(refused.json()).resolves.toMatchObject({ code: "not_found" });
    expect((await GET(get(), params("nope"))).status).toBe(404);
    mocks.user.mockResolvedValue(null);
    expect((await GET(get(), params())).status).toBe(401);
  });

  it("fails closed on a read error or a malformed answer", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000", message: "x" } });
    expect((await GET(get(), params())).status).toBe(500);
    mocks.rpc.mockResolvedValueOnce({ data: row("Not A Model", 1), error: null });
    expect((await GET(get(), params())).status).toBe(500);
  });

  it("is rate limited per user", async () => {
    for (let index = 0; index < RATE_LIMITS.workspaceBotModel.max; index++)
      await GET(get(), params());
    const limited = await GET(get(), params());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

describe("workspace bot model route: PUT", () => {
  it("saves through set_workspace_bot_model with the expected revision", async () => {
    const response = await PUT(
      put({ model: "anthropic/claude-opus-5.5", expectedRevision: 0 }),
      params(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("set_workspace_bot_model", {
      p_workspace_id: workspaceId,
      p_model: "anthropic/claude-opus-5.5",
      p_expected_revision: 0,
    });
    await expect(response.json()).resolves.toMatchObject({
      botModel: { model: "anthropic/claude-opus-5.5", revision: 1, canManage: true },
    });
  });

  it("clears the default with null", async () => {
    await PUT(put({ model: null, expectedRevision: 2 }), params());
    expect(mocks.rpc).toHaveBeenCalledWith("set_workspace_bot_model", {
      p_workspace_id: workspaceId,
      p_model: null,
      p_expected_revision: 2,
    });
  });

  it.each([
    ["42501", 403, "forbidden"],
    ["PT409", 409, "stale"],
    ["22023", 422, "invalid_model"],
    ["P0010", 409, "workspace_deleting"],
    ["XX000", 500, "server"],
  ])("maps %s to %s %s", async (sqlState, status, code) => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: sqlState, message: "x" } });
    const response = await PUT(put({ model: "openai/gpt-6.2-sol", expectedRevision: 0 }), params());
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({ code });
  });

  it("refuses a malformed model id as invalid_model without calling the database", async () => {
    for (const model of ["Not A Model", "openrouter/acme/model/extra", "x".repeat(161)]) {
      const response = await PUT(put({ model, expectedRevision: 0 }), params());
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ code: "invalid_model" });
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuses bodies that are not exactly a model and a revision, before reading the user", async () => {
    for (const body of [
      "not json",
      { model: 5, expectedRevision: 0 },
      { model: "openai/gpt-6.2-sol" },
      { model: "openai/gpt-6.2-sol", expectedRevision: -1 },
      { model: "openai/gpt-6.2-sol", expectedRevision: 1.5 },
      { model: "openai/gpt-6.2-sol", expectedRevision: 0, workspaceId },
    ]) {
      expect((await PUT(put(body), params())).status).toBe(400);
    }
    expect(mocks.user).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("answers 404 for a bad id and 401 when signed out", async () => {
    expect((await PUT(put({ model: null, expectedRevision: 0 }), params("nope"))).status).toBe(404);
    mocks.user.mockResolvedValue(null);
    expect((await PUT(put({ model: null, expectedRevision: 0 }), params())).status).toBe(401);
  });
});

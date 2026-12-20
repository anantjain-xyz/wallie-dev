import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { DELETE, POST } from "./route";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const botId = "b0760000-0000-4000-8000-000000000702";
const params = (id = botId) => ({ params: Promise.resolve({ botId: id }) });
const request = (method: "POST" | "DELETE") =>
  new Request(`https://wallie.test/api/bots/${botId}/archive`, { method });

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
});

describe("POST and DELETE /api/bots/<botId>/archive", () => {
  it("archives through archive_bot and reports the canceled replies", async () => {
    mocks.rpc.mockResolvedValue({
      data: { id: botId, status: "archived", canceled_turns: 2 },
      error: null,
    });
    const response = await POST(request("POST"), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("archive_bot", { p_bot_id: botId });
    await expect(response.json()).resolves.toEqual({
      bot: { id: botId, status: "archived" },
      canceledTurns: 2,
    });
  });

  it("unarchives through unarchive_bot", async () => {
    mocks.rpc.mockResolvedValue({ data: { id: botId, status: "active" }, error: null });
    const response = await DELETE(request("DELETE"), params());
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("unarchive_bot", { p_bot_id: botId });
    await expect(response.json()).resolves.toEqual({ bot: { id: botId, status: "active" } });
  });

  it("refuses a bad bot id before calling the database", async () => {
    expect((await POST(request("POST"), params("nope"))).status).toBe(404);
    expect((await DELETE(request("DELETE"), params("nope"))).status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "42501" }, 404, "not_found"],
    [{ code: "PT403" }, 409, "default_bot"],
    [{ code: "PT429", details: "active_limit" }, 409, "limit_reached"],
    [{ code: "P0010" }, 409, "workspace_deleting"],
    [{ code: "XX000" }, 500, "server"],
  ])("maps %o to %i %s", async (error, status, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "x", ...error } });
    const response = await DELETE(request("DELETE"), params());
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ code });
  });

  it("refuses an answer it cannot trust", async () => {
    mocks.rpc.mockResolvedValue({ data: { id: botId, status: "active" }, error: null });
    expect((await POST(request("POST"), params())).status).toBe(500);
    mocks.rpc.mockResolvedValue({
      data: { id: "b0760000-0000-4000-8000-000000000703", status: "archived" },
      error: null,
    });
    expect((await POST(request("POST"), params())).status).toBe(500);
  });

  it("requires a signed-in user", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await POST(request("POST"), params())).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("limits each signed-in user to the botManagement bucket", async () => {
    mocks.rpc.mockResolvedValue({ data: { id: botId, status: "archived" }, error: null });
    const { max } = RATE_LIMITS.botManagement;
    for (let index = 0; index < max; index++) {
      expect((await POST(request("POST"), params())).status).toBe(200);
    }
    expect((await POST(request("POST"), params())).status).toBe(429);
  });
});

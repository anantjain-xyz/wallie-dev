import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { PATCH } from "./route";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const botId = "b0760000-0000-4000-8000-000000000702";
const params = (id = botId) => ({ params: Promise.resolve({ botId: id }) });

function patch(body: unknown) {
  return new Request(`https://wallie.test/api/bots/${botId}`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "PATCH",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.rpc.mockResolvedValue({ data: { id: botId, name: "Release captain" }, error: null });
});

describe("PATCH /api/bots/<botId>", () => {
  it("renames the bot through rename_bot and answers the stored name", async () => {
    const response = await PATCH(patch({ name: " Release captain " }), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("rename_bot", {
      p_bot_id: botId,
      p_name: " Release captain ",
    });
    await expect(response.json()).resolves.toEqual({
      bot: { id: botId, name: "Release captain" },
    });
  });

  it.each([
    ["a bad bot id", params("nope"), { name: "x" }, 404],
    ["invalid JSON", params(), "{", 400],
    ["an extra field", params(), { name: "x", status: "archived" }, 400],
    ["a number for a name", params(), { name: 7 }, 400],
    ["a very long name", params(), { name: "n".repeat(321) }, 422],
  ])("refuses %s before calling the database", async (_label, routeParams, body, status) => {
    const response = await PATCH(patch(body), routeParams);
    expect(response.status).toBe(status);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "42501" }, 404, "not_found"],
    [{ code: "22023", details: "empty" }, 422, "invalid_name"],
    [{ code: "22023" }, 422, "invalid_name"],
    [{ code: "23505" }, 409, "name_taken"],
    [{ code: "PT403" }, 409, "default_bot"],
    [{ code: "P0003" }, 409, "archived"],
    [{ code: "P0010" }, 409, "workspace_deleting"],
    [{ code: "XX000" }, 500, "server"],
  ])("maps %o to %i %s", async (error, status, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "x", ...error } });
    const response = await PATCH(patch({ name: "x" }), params());
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ code });
  });

  it("refuses an answer about another bot", async () => {
    mocks.rpc.mockResolvedValue({
      data: { id: "b0760000-0000-4000-8000-000000000703", name: "x" },
      error: null,
    });
    expect((await PATCH(patch({ name: "x" }), params())).status).toBe(500);
  });

  it("requires a signed-in user", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await PATCH(patch({ name: "x" }), params())).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("limits each signed-in user to the botManagement bucket", async () => {
    const { max } = RATE_LIMITS.botManagement;
    for (let index = 0; index < max; index++) {
      expect((await PATCH(patch({ name: "Release captain" }), params())).status).toBe(200);
    }
    const limited = await PATCH(patch({ name: "Release captain" }), params());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

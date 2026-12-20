import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { POST } from "./route";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const botId = "b0740000-0000-4000-8000-000000000001";
const params = (id = botId) => ({ params: Promise.resolve({ botId: id }) });

function post(body: unknown) {
  return new Request(`https://wallie.test/api/bots/${botId}/read`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.rpc.mockResolvedValue({ data: { last_read_sequence: 12, unread: 0 }, error: null });
});

describe("bot read route", () => {
  it("moves the marker through mark_bot_read and returns what is unread", async () => {
    const response = await POST(post({ sequence: 12 }), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("mark_bot_read", { p_bot_id: botId, p_sequence: 12 });
    await expect(response.json()).resolves.toEqual({ lastReadSequence: 12, unread: 0 });
  });

  it("requires a signed-in user", async () => {
    mocks.user.mockResolvedValue(null);
    const response = await POST(post({ sequence: 1 }), params());
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["a bad bot id", params("nope"), { sequence: 1 }, 404],
    ["a negative sequence", params(), { sequence: -1 }, 400],
    ["a fractional sequence", params(), { sequence: 1.5 }, 400],
    ["a string sequence", params(), { sequence: "3" }, 400],
    ["an extra field", params(), { sequence: 1, botId }, 400],
    ["invalid JSON", params(), "{", 400],
  ])("refuses %s before calling the database", async (_label, routeParams, body, status) => {
    const response = await POST(post(body), routeParams);
    expect(response.status).toBe(status);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["42501", 404, "not_found"],
    ["22023", 400, "invalid_request"],
    ["XX000", 500, "server"],
  ])("maps SQLSTATE %s to %i %s", async (sqlstate, status, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: sqlstate, message: "x" } });
    const response = await POST(post({ sequence: 1 }), params());
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ code });
  });

  it("refuses a result it cannot read", async () => {
    mocks.rpc.mockResolvedValue({ data: { unread: -1 }, error: null });
    const response = await POST(post({ sequence: 1 }), params());
    expect(response.status).toBe(500);
  });

  it("limits each signed-in user to the botReads bucket", async () => {
    const { max } = RATE_LIMITS.botReads;
    for (let index = 0; index < max; index++) {
      expect((await POST(post({ sequence: index }), params())).status).toBe(200);
    }
    const limited = await POST(post({ sequence: max }), params());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledTimes(max);
  });
});

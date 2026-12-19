import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { POST } from "./route";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const botId = "b0730000-0000-4000-8000-000000000001";
const messageId = "b0730000-0000-4000-8000-000000000002";
const params = (ids: { botId?: string; messageId?: string } = {}) => ({
  params: Promise.resolve({ botId, messageId, ...ids }),
});
const notice = {
  id: "b0730000-0000-4000-8000-000000000003",
  sequence: 9,
  request_id: "b0730000-0000-4000-8000-000000000004",
  author: "system",
  kind: "notice",
  body_md: "Confirmed.",
  payload: {
    code: "card_resolved",
    card_message_id: messageId,
    outcome: "confirmed",
    result_code: null,
  },
  turn_id: null,
  created_at: "2026-12-19T10:00:00.000Z",
};

function post(body: unknown) {
  return new Request(`https://wallie.test/api/bots/${botId}/cards/${messageId}/resolution`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.rpc.mockResolvedValue({ data: notice, error: null });
});

describe("bot card resolution route", () => {
  it("records the outcome through resolve_bot_card and returns the notice", async () => {
    const response = await POST(post({ outcome: "confirmed" }), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("resolve_bot_card", {
      p_bot_id: botId,
      p_card_message_id: messageId,
      p_outcome: "confirmed",
    });
    await expect(response.json()).resolves.toMatchObject({
      message: {
        view: "card_resolution",
        resolution: { cardMessageId: messageId, outcome: "confirmed", resultCode: null },
      },
    });
  });

  it("passes a failure's result code", async () => {
    await POST(post({ outcome: "failed", resultCode: "stale_version" }), params());
    expect(mocks.rpc).toHaveBeenCalledWith("resolve_bot_card", {
      p_bot_id: botId,
      p_card_message_id: messageId,
      p_outcome: "failed",
      p_result_code: "stale_version",
    });
  });

  it("requires a signed-in user", async () => {
    mocks.user.mockResolvedValue(null);
    const response = await POST(post({ outcome: "dismissed" }), params());
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["a bad bot id", params({ botId: "nope" }), { outcome: "confirmed" }, 404],
    ["a bad card id", params({ messageId: "nope" }), { outcome: "confirmed" }, 404],
    ["an unknown outcome", params(), { outcome: "approved" }, 400],
    ["a malformed result code", params(), { outcome: "failed", resultCode: "Bad Code" }, 400],
    ["an extra field", params(), { outcome: "confirmed", action: "approve" }, 400],
    ["invalid JSON", params(), "{", 400],
  ])("refuses %s before calling the database", async (_label, routeParams, body, status) => {
    const response = await POST(post(body), routeParams);
    expect(response.status).toBe(status);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["42501", 404, "not_found"],
    ["P0002", 404, "not_found"],
    ["22023", 400, "invalid_request"],
    ["P0005", 409, "already_resolved"],
    ["P0003", 409, "archived"],
    ["P0010", 409, "workspace_deleting"],
    ["XX000", 500, "server"],
  ])("maps SQLSTATE %s to %i %s", async (sqlstate, status, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: sqlstate, message: "x" } });
    const response = await POST(post({ outcome: "dismissed" }), params());
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ code });
  });

  it("limits each signed-in user to the botCards bucket", async () => {
    const { max } = RATE_LIMITS.botCards;
    for (let index = 0; index < max; index++) {
      expect((await POST(post({ outcome: "dismissed" }), params())).status).toBe(200);
    }
    const limited = await POST(post({ outcome: "dismissed" }), params());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledTimes(max);
  });
});

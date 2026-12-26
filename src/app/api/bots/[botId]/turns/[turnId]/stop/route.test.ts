import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { POST as postMessage } from "../../../messages/route";

import { POST } from "./route";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn(), wake: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: mocks.wake }));

const botId = "b0750000-0000-4000-8000-000000000001";
const turnId = "b0750000-0000-4000-8000-000000000002";
const earlierId = "b0750000-0000-4000-8000-000000000003";
const requestId = "b0750000-0000-4000-8000-000000000004";
const params = (ids: { botId?: string; turnId?: string } = {}) => ({
  params: Promise.resolve({ botId, turnId, ...ids }),
});
const turnRow = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  status: "canceled",
  error_code: "stopped_by_member",
  error_detail: "You stopped this reply.",
  queued_at: "2026-12-20T10:00:00.000Z",
  retry_of_turn_id: null,
  brief_of_message_id: null,
  finished_at: "2026-12-20T10:00:05.000Z",
  updated_at: "2026-12-20T10:00:05.000Z",
  ...overrides,
});
const stopped = () => ({
  status: "stopped",
  stopped_turns: 2,
  turn: turnRow(turnId),
  turns: [turnRow(earlierId, { queued_at: "2026-12-20T09:59:00.000Z" }), turnRow(turnId)],
});
const view = (id: string, queuedAt = "2026-12-20T10:00:00.000Z") => ({
  id,
  status: "canceled",
  errorCode: "stopped_by_member",
  errorDetail: "You stopped this reply.",
  queuedAt,
  retryOfTurnId: null,
  briefOfMessageId: null,
  updatedAt: "2026-12-20T10:00:05.000Z",
});

function post(body: unknown) {
  return new Request(`https://wallie.test/api/bots/${botId}/turns/${turnId}/stop`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.rpc.mockResolvedValue({ data: stopped(), error: null });
  mocks.wake.mockResolvedValue(undefined);
});

describe("bot turn stop route", () => {
  it("stops through stop_bot_turn with the RLS client and returns the stopped turns", async () => {
    const response = await POST(post({}), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("stop_bot_turn", { p_bot_id: botId, p_turn_id: turnId });
    await expect(response.json()).resolves.toEqual({
      status: "stopped",
      turn: view(turnId),
      turns: [view(earlierId, "2026-12-20T09:59:00.000Z"), view(turnId)],
    });
    // Nothing new is queued, so the worker is not woken.
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  it("answers a turn that already ended as it ended, not as an error", async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        status: "finished",
        stopped_turns: 0,
        turn: turnRow(turnId, { status: "succeeded", error_code: null, error_detail: null }),
        turns: [],
      },
      error: null,
    });
    const response = await POST(post({}), params());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: "finished",
      turn: { ...view(turnId), status: "succeeded", errorCode: null, errorDetail: null },
      turns: [],
    });
  });

  it("answers 404 not_found when the bot has no such turn", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "refused", reason: "not_found" }, error: null });
    const response = await POST(post({}), params());
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ code: "not_found" });
  });

  it.each([
    ["42501", 404, "unavailable"],
    ["22023", 400, "invalid_request"],
    ["XX000", 500, "server"],
  ])("maps SQLSTATE %s to %i %s", async (sqlstate, status, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: sqlstate, message: "fixture" } });
    const response = await POST(post({}), params());
    expect(response.status).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({ code });
  });

  it("answers 500 for a result it does not know, and never leaks fencing ids", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "refused", reason: "new_reason" }, error: null });
    expect((await POST(post({}), params())).status).toBe(500);
    mocks.rpc.mockResolvedValue({
      data: { ...stopped(), turn: { ...turnRow(turnId), lease_id: turnId, attempt_id: turnId } },
      error: null,
    });
    const body = await (await POST(post({}), params())).json();
    expect(JSON.stringify(body)).not.toContain("lease");
    expect(JSON.stringify(body)).not.toContain("attempt");
  });

  it("refuses malformed input and unknown ids before touching the database", async () => {
    for (const body of ["{", "", { requestId }, []]) {
      expect((await POST(post(body), params())).status).toBe(400);
    }
    expect((await POST(post({}), params({ turnId: "nope" }))).status).toBe(404);
    expect((await POST(post({}), params({ botId: "nope" }))).status).toBe(404);
    mocks.user.mockResolvedValue(null);
    expect((await POST(post({}), params())).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("has its own budget: stopping never uses up the message budget, and vice versa", async () => {
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "stop_bot_turn"
        ? { data: stopped(), error: null }
        : {
            data: {
              id: earlierId,
              sequence: 1,
              request_id: requestId,
              author: "user",
              kind: "message",
              body_md: "Hi",
              payload: {},
              turn_id: turnId,
              created_at: "2026-12-20T10:00:00.000Z",
            },
            error: null,
          },
    );
    const message = () =>
      new Request(`https://wallie.test/api/bots/${botId}/messages`, {
        body: JSON.stringify({ body: "Hi", requestId }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
    for (let index = 0; index < RATE_LIMITS.botStops.max; index++) {
      expect((await POST(post({}), params())).status).toBe(200);
    }
    const limited = await POST(post({}), params());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
    // Sending still works after a burst of stops.
    expect((await postMessage(message(), { params: Promise.resolve({ botId }) })).status).toBe(200);

    clearRateLimitsForTesting();
    for (let index = 0; index < RATE_LIMITS.botMessages.max; index++) {
      expect((await postMessage(message(), { params: Promise.resolve({ botId }) })).status).toBe(
        200,
      );
    }
    // And Stop still works once the message budget is spent.
    expect((await POST(post({}), params())).status).toBe(200);
  });
});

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
const retryId = "b0750000-0000-4000-8000-000000000003";
const requestId = "b0750000-0000-4000-8000-000000000004";
const params = (ids: { botId?: string; turnId?: string } = {}) => ({
  params: Promise.resolve({ botId, turnId, ...ids }),
});
const queued = (replayed = false) => ({
  status: "queued",
  replayed,
  turn: {
    id: retryId,
    status: "queued",
    retry_of_turn_id: turnId,
    queued_at: "2026-12-20T10:00:00.000Z",
    updated_at: "2026-12-20T10:00:00.000Z",
  },
});

function post(body: unknown) {
  return new Request(`https://wallie.test/api/bots/${botId}/turns/${turnId}/retry`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.rpc.mockResolvedValue({ data: queued(), error: null });
  mocks.wake.mockResolvedValue(undefined);
});

describe("bot turn retry route", () => {
  it("queues the retry through retry_bot_turn, wakes the worker and returns the new turn", async () => {
    const response = await POST(post({ requestId }), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("retry_bot_turn", {
      p_bot_id: botId,
      p_turn_id: turnId,
      p_request_id: requestId,
    });
    expect(mocks.wake).toHaveBeenCalledTimes(1);
    await expect(response.json()).resolves.toEqual({
      replayed: false,
      turn: {
        id: retryId,
        status: "queued",
        errorCode: null,
        errorDetail: null,
        queuedAt: "2026-12-20T10:00:00.000Z",
        retryOfTurnId: turnId,
        updatedAt: "2026-12-20T10:00:00.000Z",
      },
    });
  });

  it("returns a replay without waking the worker again", async () => {
    mocks.rpc.mockResolvedValue({ data: queued(true), error: null });
    const response = await POST(post({ requestId }), params());
    expect(response.status).toBe(200);
    expect(mocks.wake).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({ replayed: true });
  });

  it("still answers when the wake fails", async () => {
    mocks.wake.mockRejectedValue(new Error("down"));
    expect((await POST(post({ requestId }), params())).status).toBe(200);
  });

  it.each([
    "not_found",
    "not_failed",
    "not_retryable",
    "already_retried",
    "not_newest",
    "nothing_to_answer",
    "newer_message",
    "turn_active",
  ])("answers 409 %s for that refusal", async (reason) => {
    mocks.rpc.mockResolvedValue({ data: { status: "refused", reason }, error: null });
    const response = await POST(post({ requestId }), params());
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: reason });
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  it.each([
    ["42501", 404, "unavailable"],
    ["22023", 400, "invalid_request"],
    ["P0003", 409, "archived"],
    ["P0005", 409, "request_conflict"],
    ["P0010", 409, "workspace_deleting"],
    ["XX000", 500, "server"],
  ])("maps SQLSTATE %s to %i %s", async (sqlstate, status, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: sqlstate, message: "fixture" } });
    const response = await POST(post({ requestId }), params());
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ code });
  });

  it("answers 500 for a result it does not know", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "refused", reason: "new_reason" }, error: null });
    expect((await POST(post({ requestId }), params())).status).toBe(500);
  });

  it("refuses malformed input and unknown ids before touching the database", async () => {
    for (const body of ["{", {}, { requestId: "nope" }, { requestId, extra: 1 }]) {
      expect((await POST(post(body), params())).status).toBe(400);
    }
    expect((await POST(post({ requestId }), params({ turnId: "nope" }))).status).toBe(404);
    mocks.user.mockResolvedValue(null);
    expect((await POST(post({ requestId }), params())).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("shares the message budget: retries and posted messages count together", async () => {
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "retry_bot_turn"
        ? { data: queued(), error: null }
        : {
            data: {
              id: retryId,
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
    for (let index = 0; index < RATE_LIMITS.botMessages.max; index++) {
      const response =
        index % 2
          ? await POST(post({ requestId }), params())
          : await postMessage(message(), { params: Promise.resolve({ botId }) });
      expect(response.status).toBe(200);
    }
    expect((await POST(post({ requestId }), params())).status).toBe(429);
    expect((await postMessage(message(), { params: Promise.resolve({ botId }) })).status).toBe(429);
  });
});

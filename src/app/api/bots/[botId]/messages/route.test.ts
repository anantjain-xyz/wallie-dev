import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { GET, POST } from "./route";

const mocks = vi.hoisted(() => ({
  readBotThread: vi.fn(),
  rpc: vi.fn(),
  user: vi.fn(),
  wakeWorker: vi.fn(),
}));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: mocks.wakeWorker }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));
vi.mock("@/features/bots/bot-thread.server", async (original) => ({
  ...(await original<typeof import("@/features/bots/bot-thread.server")>()),
  readBotThread: mocks.readBotThread,
}));

const botId = "57300000-0000-4000-8000-000000000001";
const requestId = "57300000-0000-4000-8000-000000000002";
const params = (id = botId) => ({ params: Promise.resolve({ botId: id }) });
const stored = {
  id: "57300000-0000-4000-8000-000000000003",
  sequence: 7,
  request_id: requestId,
  author: "user",
  kind: "message",
  body_md: "<b>hi</b>",
  payload: {},
  turn_id: "57300000-0000-4000-8000-000000000004",
  created_at: "2026-12-19T10:00:00.000Z",
};

function post(body: unknown, contentType = "application/json") {
  return new Request(`https://wallie.test/api/bots/${botId}/messages`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": contentType },
    method: "POST",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.wakeWorker.mockResolvedValue(undefined);
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.rpc.mockResolvedValue({ data: stored, error: null });
  mocks.readBotThread.mockResolvedValue({
    bot: { id: botId, name: "Wallie", status: "active" },
    messages: [],
    turns: [],
    hasOlder: false,
    hasMoreNewer: false,
  });
});

describe("bot messages route", () => {
  it.each([
    ["", { direction: "latest" }],
    ["?before=51", { direction: "before", sequence: 51 }],
    ["?after=0", { direction: "after", sequence: 0 }],
    [
      `?after=7&turns=${botId},${botId}`,
      { direction: "after", sequence: 7, turnIds: [botId, botId] },
    ],
    [
      `?after=7&sessions=${requestId}`,
      { direction: "after", sequence: 7, sessionIds: [requestId] },
    ],
    [
      `?after=7&turns=${botId}&sessions=${requestId},${botId}`,
      { direction: "after", sequence: 7, turnIds: [botId], sessionIds: [requestId, botId] },
    ],
  ])("reads the %s window privately", async (query, window) => {
    const response = await GET(
      new Request(`https://wallie.test/api/bots/${botId}/messages${query}`),
      params(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.readBotThread).toHaveBeenCalledWith(expect.objectContaining({ botId, window }));
  });

  it.each([
    "?before=1&after=2",
    "?after=-1",
    "?before=x",
    "?after=1&after=2",
    "?after=1&turns=nope",
    "?after=1&turns=",
    `?before=9&turns=${botId}`,
    `?turns=${botId}`,
    `?after=1&turns=${Array.from({ length: 9 }, () => botId).join(",")}`,
    "?after=1&sessions=nope",
    "?after=1&sessions=",
    `?after=1&sessions=${botId}&sessions=${botId}`,
    `?before=9&sessions=${botId}`,
    `?sessions=${botId}`,
    `?after=1&sessions=${Array.from({ length: 21 }, () => botId).join(",")}`,
  ])("refuses the cursor %s", async (query) => {
    const response = await GET(
      new Request(`https://wallie.test/api/bots/${botId}/messages${query}`),
      params(),
    );
    expect(response.status).toBe(400);
    expect(mocks.readBotThread).not.toHaveBeenCalled();
  });

  it("answers 404 for a malformed id or a bot the viewer cannot read, 401 when signed out", async () => {
    expect((await GET(new Request("https://wallie.test/x"), params("nope"))).status).toBe(404);
    mocks.readBotThread.mockResolvedValue(null);
    expect((await GET(new Request("https://wallie.test/x"), params())).status).toBe(404);
    mocks.user.mockResolvedValue(null);
    expect((await GET(new Request("https://wallie.test/x"), params())).status).toBe(401);
  });

  it("posts through the authenticated RPC and returns the stored message as plain text", async () => {
    const response = await POST(post({ body: "<b>hi</b>", requestId }), params());
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("post_bot_message", {
      p_bot_id: botId,
      p_body_md: "<b>hi</b>",
      p_request_id: requestId,
      p_image_ids: [],
    });
    expect(await response.json()).toEqual({
      message: expect.objectContaining({ view: "user", text: "<b>hi</b>", requestId, sequence: 7 }),
    });
    expect(mocks.wakeWorker).toHaveBeenCalledTimes(1);
    expect(mocks.wakeWorker.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.rpc.mock.invocationCallOrder[0],
    );
  });

  it("passes image ids and returns the stored message with its images", async () => {
    const imageId = "57300000-0000-4000-8000-000000000009";
    const image = { id: imageId, fileName: "shot.png", contentType: "image/png", sizeBytes: 12 };
    mocks.rpc.mockResolvedValue({ data: { ...stored, payload: { images: [image] } }, error: null });
    const response = await POST(
      post({ body: "what is this?", requestId, imageIds: [imageId] }),
      params(),
    );
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "post_bot_message",
      expect.objectContaining({ p_image_ids: [imageId] }),
    );
    expect((await response.json()).message.images).toEqual([image]);
  });

  it("refuses more than four image ids or malformed ones before the RPC", async () => {
    const ids = Array.from(
      { length: 5 },
      (_, index) => `57300000-0000-4000-8000-00000000001${index}`,
    );
    expect((await POST(post({ body: "hi", requestId, imageIds: ids }), params())).status).toBe(400);
    expect((await POST(post({ body: "hi", requestId, imageIds: ["nope"] }), params())).status).toBe(
      400,
    );
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("maps an image that is no longer available (P0006) to images_unavailable", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "P0006", message: "gone" } });
    const response = await POST(
      post({ body: "hi", requestId, imageIds: ["57300000-0000-4000-8000-000000000009"] }),
      params(),
    );
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("images_unavailable");
  });

  it("still returns the posted message when waking the worker fails", async () => {
    mocks.wakeWorker.mockRejectedValue(new Error("wake failed"));
    const response = await POST(post({ body: "hi", requestId }), params());
    expect(response.status).toBe(200);
    expect((await response.json()).message.sequence).toBe(7);
  });

  it("wakes the worker only after a message was posted", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "P0003", message: "archived" } });
    expect((await POST(post({ body: "hi", requestId }), params())).status).toBe(409);
    await POST(post({ body: "", requestId: "x" }), params());
    expect(mocks.wakeWorker).not.toHaveBeenCalled();
  });

  it("limits each signed-in user to the botMessages bucket", async () => {
    const { max } = RATE_LIMITS.botMessages;
    for (let index = 0; index < max; index++) {
      expect((await POST(post({ body: `m${index}`, requestId }), params())).status).toBe(200);
    }
    const limited = await POST(post({ body: "one more", requestId }), params());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toMatch(/^\d+$/u);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledTimes(max);
    expect(mocks.wakeWorker).toHaveBeenCalledTimes(max);
    mocks.user.mockResolvedValue({ id: "someone-else" });
    expect((await POST(post({ body: "hi", requestId }), params())).status).toBe(200);
  });

  it.each([
    ["42501", 404, "unavailable"],
    ["P0003", 409, "archived"],
    ["22023", 422, "invalid_body"],
    ["P0005", 409, "request_conflict"],
    ["P0010", 409, "workspace_deleting"],
    ["XX000", 500, "server"],
  ])("maps RPC error %s to %i %s", async (code, status, expected) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code, message: "database text" } });
    const response = await POST(post({ body: "hi", requestId }), params());
    expect(response.status).toBe(status);
    expect((await response.json()).code).toBe(expected);
  });

  it("refuses bodies the RPC would refuse before calling it", async () => {
    const tooLong = await POST(post({ body: "😀".repeat(16_001), requestId }), params());
    expect(tooLong.status).toBe(422);
    expect((await POST(post({ body: "hi", requestId: "x" }), params())).status).toBe(400);
    expect((await POST(post({ body: "hi", requestId, extra: 1 }), params())).status).toBe(400);
    expect((await POST(post("hi", "text/plain"), params())).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.user.mockResolvedValue(null);
    expect((await POST(post({ body: "hi", requestId }), params())).status).toBe(401);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { DELETE } from "./route";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const botId = "b0750000-0000-4000-8000-000000000001";
const noteId = "b0750000-0000-4000-8000-000000000002";
const params = (ids: { botId?: string; noteId?: string } = {}) => ({
  params: Promise.resolve({ botId, noteId, ...ids }),
});
const notice = {
  id: "b0750000-0000-4000-8000-000000000003",
  bot_id: botId,
  workspace_id: "b0750000-0000-4000-8000-000000000009",
  sequence: 12,
  request_id: "b0750000-0000-4000-8000-000000000004",
  author: "system",
  kind: "notice",
  body_md: "Forgot: Prefers short answers",
  payload: {
    code: "memory_forgotten",
    note_id: noteId,
    note: "Prefers short answers",
    by: "member",
  },
  turn_id: null,
  created_at: "2026-12-20T10:00:00+00:00",
};

function remove(body?: string) {
  return new Request(`https://wallie.test/api/bots/${botId}/notes/${noteId}`, {
    method: "DELETE",
    ...(body === undefined ? {} : { body }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.rpc.mockResolvedValue({
    data: { status: "forgotten", replayed: false, message: notice },
    error: null,
  });
});

describe("bot note delete route", () => {
  it("deletes through delete_bot_note and returns the thread notice", async () => {
    const response = await DELETE(remove(), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("delete_bot_note", {
      p_bot_id: botId,
      p_note_id: noteId,
    });
    await expect(response.json()).resolves.toEqual({
      status: "forgotten",
      message: expect.objectContaining({
        id: notice.id,
        sequence: 12,
        turnId: null,
        view: "memory",
        memory: { change: "forgotten", noteId, note: "Prefers short answers", by: "member" },
      }),
    });
  });

  it("answers a note that is already gone with not_found and no notice", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "not_found" }, error: null });
    const response = await DELETE(remove(), params());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: "not_found", message: null });
  });

  it("reads a bot the viewer does not own as missing", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "42501" } });
    const response = await DELETE(remove(), params());
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ code: "not_found" });
  });

  it("maps 22023 to a bad request and unknown failures to 500", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "22023" } });
    expect((await DELETE(remove(), params())).status).toBe(400);
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "XX000" } });
    expect((await DELETE(remove(), params())).status).toBe(500);
    mocks.rpc.mockResolvedValue({ data: { status: "forgotten", message: { id: 1 } }, error: null });
    expect((await DELETE(remove(), params())).status).toBe(500);
  });

  it("refuses malformed ids and any body before calling the database", async () => {
    expect((await DELETE(remove(), params({ noteId: "nope" }))).status).toBe(404);
    expect((await DELETE(remove(), params({ botId: "nope" }))).status).toBe(404);
    expect((await DELETE(remove("{}"), params())).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("accepts an empty body", async () => {
    expect((await DELETE(remove(""), params())).status).toBe(200);
  });

  it("requires a signed-in user", async () => {
    mocks.user.mockResolvedValue(null);
    const response = await DELETE(remove(), params());
    expect(response.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("limits each signed-in user to the botNotes bucket", async () => {
    const { max } = RATE_LIMITS.botNotes;
    for (let index = 0; index < max; index++) {
      expect((await DELETE(remove(), params())).status).toBe(200);
    }
    const limited = await DELETE(remove(), params());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

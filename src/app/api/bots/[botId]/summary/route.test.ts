import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { DELETE, GET } from "./route";

type Result = { data: unknown; error: { code?: string } | null };

const mocks = vi.hoisted(() => ({
  bot: vi.fn<() => Result>(),
  summary: vi.fn<() => Result>(),
  covered: vi.fn<() => Result>(),
  rpc: vi.fn(),
  calls: [] as Array<[string, string, unknown]>,
  user: vi.fn(),
}));

/** A chainable query builder that records filters and resolves per table. */
function query(table: string) {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq"]) {
    builder[method] = (...args: unknown[]) => {
      mocks.calls.push([table, method, args]);
      return builder;
    };
  }
  builder.maybeSingle = async () =>
    table === "bots"
      ? mocks.bot()
      : table === "bot_thread_summaries"
        ? mocks.summary()
        : mocks.covered();
  return builder;
}

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ from: query, rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const botId = "b0760000-0000-4000-8000-000000000001";
const params = (id = botId) => ({ params: Promise.resolve({ botId: id }) });
const read = () => new Request(`https://wallie.test/api/bots/${botId}/summary`);
const clear = (body?: string) =>
  new Request(`https://wallie.test/api/bots/${botId}/summary`, {
    method: "DELETE",
    ...(body === undefined ? {} : { body }),
  });
const stored = {
  body: "- Asked about #12.\n- Prefers <b>short</b> answers.",
  covers_through_sequence: 24,
  written_at: "2026-12-20T10:00:00+00:00",
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.calls.length = 0;
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.bot.mockReturnValue({ data: { id: botId }, error: null });
  mocks.summary.mockReturnValue({ data: stored, error: null });
  mocks.covered.mockReturnValue({ data: { created_at: "2026-12-18T09:00:00+00:00" }, error: null });
  mocks.rpc.mockResolvedValue({ data: { status: "cleared", revision: 4 }, error: null });
});

describe("bot summary route: GET", () => {
  it("returns the summary and when its newest covered message was posted, through RLS", async () => {
    const response = await GET(read(), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      summary: {
        text: stored.body,
        coversThroughSequence: 24,
        coversThroughAt: "2026-12-18T09:00:00+00:00",
        writtenAt: stored.written_at,
      },
    });
    expect(mocks.calls).toContainEqual(["bot_thread_summaries", "eq", ["bot_id", botId]]);
    expect(mocks.calls).toContainEqual(["bot_messages", "eq", ["sequence", 24]]);
  });

  it("answers no summary for a bot without one, or after a clear", async () => {
    mocks.summary.mockReturnValue({ data: null, error: null });
    await expect((await GET(read(), params())).json()).resolves.toEqual({ summary: null });
    mocks.summary.mockReturnValue({
      data: { body: null, covers_through_sequence: 0, written_at: null },
      error: null,
    });
    await expect((await GET(read(), params())).json()).resolves.toEqual({ summary: null });
  });

  it("reads a bot the viewer cannot see as missing", async () => {
    mocks.bot.mockReturnValue({ data: null, error: null });
    mocks.summary.mockReturnValue({ data: null, error: null });
    const response = await GET(read(), params());
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ code: "not_found" });
  });

  it("maps read failures to 500 and refuses malformed ids", async () => {
    mocks.summary.mockReturnValue({ data: null, error: { code: "XX000" } });
    expect((await GET(read(), params())).status).toBe(500);
    expect((await GET(read(), params("nope"))).status).toBe(404);
  });
});

describe("bot summary route: DELETE", () => {
  it("clears through clear_bot_thread_summary", async () => {
    const response = await DELETE(clear(), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("clear_bot_thread_summary", { p_bot_id: botId });
    await expect(response.json()).resolves.toEqual({ status: "cleared" });
  });

  it("answers a repeat with already_clear", async () => {
    mocks.rpc.mockResolvedValue({ data: { status: "already_clear", revision: 4 }, error: null });
    await expect((await DELETE(clear(), params())).json()).resolves.toEqual({
      status: "already_clear",
    });
  });

  it("reads a bot the viewer does not own as missing, and maps other failures", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "42501" } });
    expect((await DELETE(clear(), params())).status).toBe(404);
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "XX000" } });
    expect((await DELETE(clear(), params())).status).toBe(500);
    mocks.rpc.mockResolvedValue({ data: { status: "gone" }, error: null });
    expect((await DELETE(clear(), params())).status).toBe(500);
  });

  it("refuses malformed ids and any body before calling the database", async () => {
    expect((await DELETE(clear(), params("nope"))).status).toBe(404);
    expect((await DELETE(clear("{}"), params())).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect((await DELETE(clear(""), params())).status).toBe(200);
  });

  it("requires a signed-in user", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await DELETE(clear(), params())).status).toBe(401);
    expect((await GET(read(), params())).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("limits each signed-in user to the botSummary bucket, shared by reads and clears", async () => {
    const { max } = RATE_LIMITS.botSummary;
    for (let index = 0; index < max; index++) {
      const response = index % 2 ? await GET(read(), params()) : await DELETE(clear(), params());
      expect(response.status).toBe(200);
    }
    const limited = await DELETE(clear(), params());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

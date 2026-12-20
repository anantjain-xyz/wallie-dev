import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { GET, PUT } from "./route";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  user: vi.fn(),
  bot: vi.fn(),
  count: vi.fn(),
  filters: [] as unknown[][],
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    rpc: mocks.rpc,
    from: (table: string) => {
      const builder = {
        select: (...args: unknown[]) => {
          mocks.filters.push([table, "select", ...args]);
          return builder;
        },
        eq: (...args: unknown[]) => {
          mocks.filters.push([table, "eq", ...args]);
          return builder;
        },
        not: (...args: unknown[]) => {
          mocks.filters.push([table, "not", ...args]);
          return builder;
        },
        gt: (...args: unknown[]) => {
          mocks.filters.push([table, "gt", ...args]);
          return mocks.count();
        },
        maybeSingle: () => mocks.bot(),
      };
      return builder;
    },
  }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const botId = "b0760000-0000-4000-8000-000000000701";
const params = (id = botId) => ({ params: Promise.resolve({ botId: id }) });
const get = () => new Request(`https://wallie.test/api/bots/${botId}/briefs`);
function put(body: unknown) {
  return new Request(`https://wallie.test/api/bots/${botId}/briefs`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.filters.length = 0;
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.bot.mockResolvedValue({
    data: { is_default: true, briefs_enabled: false, briefs_revision: 2 },
    error: null,
  });
  mocks.count.mockResolvedValue({ count: 4, error: null });
  mocks.rpc.mockResolvedValue({
    data: { briefs_enabled: true, briefs_revision: 3, canceled_turns: 0 },
    error: null,
  });
});

describe("bot briefs route: GET", () => {
  it("returns the switch, its revision and the brief turns of the last 24 hours through RLS", async () => {
    const response = await GET(get(), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      enabled: false,
      revision: 2,
      lastDay: { queued: 4, cap: 20 },
    });
    expect(mocks.filters).toContainEqual(["bot_turns", "not", "brief_of_message_id", "is", null]);
    expect(mocks.filters).toContainEqual(["bot_turns", "eq", "bot_id", botId]);
  });

  it("refuses another bot than the default one, a missing bot and a bad id", async () => {
    mocks.bot.mockResolvedValueOnce({
      data: { is_default: false, briefs_enabled: false, briefs_revision: 0 },
      error: null,
    });
    expect((await GET(get(), params())).status).toBe(409);
    mocks.bot.mockResolvedValueOnce({ data: null, error: null });
    expect((await GET(get(), params())).status).toBe(404);
    expect((await GET(get(), params("nope"))).status).toBe(404);
  });

  it("requires a signed-in member", async () => {
    mocks.user.mockResolvedValueOnce(null);
    expect((await GET(get(), params())).status).toBe(401);
  });
});

describe("bot briefs route: PUT", () => {
  it("sets the switch with the expected revision", async () => {
    const response = await PUT(put({ enabled: true, expectedRevision: 2 }), params());
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("set_bot_briefs", {
      p_bot_id: botId,
      p_enabled: true,
      p_expected_revision: 2,
    });
    await expect(response.json()).resolves.toEqual({
      enabled: true,
      revision: 3,
      canceledTurns: 0,
    });
  });

  it("refuses malformed bodies before calling the database", async () => {
    for (const body of [
      "not json",
      { enabled: "yes", expectedRevision: 0 },
      { enabled: true },
      { enabled: true, expectedRevision: -1 },
      { enabled: true, expectedRevision: 0, extra: 1 },
    ]) {
      expect((await PUT(put(body), params())).status).toBe(400);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("maps database refusals", async () => {
    for (const [code, status, answer] of [
      ["42501", 404, "not_found"],
      ["PT403", 409, "not_default_bot"],
      ["PT409", 409, "stale"],
      ["P0010", 409, "workspace_deleting"],
      ["22023", 400, "invalid_request"],
      ["XX000", 500, "server"],
    ] as const) {
      mocks.rpc.mockResolvedValueOnce({ data: null, error: { code, message: "x" } });
      const response = await PUT(put({ enabled: true, expectedRevision: 0 }), params());
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({ code: answer });
    }
  });

  it("is rate limited per member", async () => {
    for (let index = 0; index < RATE_LIMITS.botSettings.max; index++) {
      await PUT(put({ enabled: true, expectedRevision: 0 }), params());
    }
    expect((await PUT(put({ enabled: true, expectedRevision: 0 }), params())).status).toBe(429);
  });
});

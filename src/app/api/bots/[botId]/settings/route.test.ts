import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { GET, PUT } from "./route";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn(), bot: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    rpc: mocks.rpc,
    from: (table: string) => {
      expect(table).toBe("bots");
      const builder = {
        select: (columns: string) => {
          expect(columns).toBe("id, instructions_md, instructions_revision");
          return builder;
        },
        eq: () => builder,
        maybeSingle: () => mocks.bot(),
      };
      return builder;
    },
  }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const botId = "b0750000-0000-4000-8000-000000000001";
const params = (id = botId) => ({ params: Promise.resolve({ botId: id }) });
const axis = (sum: number | null, recorded: number, notRecorded: number) => ({
  sum,
  recorded_turns: recorded,
  not_recorded_turns: notRecorded,
});
const usage = {
  as_of: "2026-12-20T10:00:00.000Z",
  windows: [
    {
      window: "24h",
      since: "2026-12-19T10:00:00.000Z",
      turns: { finished: 3, succeeded: 2, failed: 1, canceled: 0 },
      input_tokens: axis(30, 2, 1),
      output_tokens: axis(12, 2, 1),
      cost_usd: axis(0.0007104, 2, 1),
    },
  ],
  active_turns: 0,
  latest_answer: { at: "2026-12-20T09:00:00.000Z", model: "vendor/small-model" },
};

function put(body: unknown) {
  return new Request(`https://wallie.test/api/bots/${botId}/settings`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });
}
const get = () => new Request(`https://wallie.test/api/bots/${botId}/settings`);

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.bot.mockResolvedValue({
    data: { id: botId, instructions_md: "Be brief.", instructions_revision: 3 },
    error: null,
  });
  mocks.rpc.mockImplementation(async (name: string) =>
    name === "get_bot_usage"
      ? { data: usage, error: null }
      : { data: { instructions_md: "Be brief.", instructions_revision: 4 }, error: null },
  );
});

describe("bot settings route: GET", () => {
  it("returns the instructions, their revision and the usage through the RLS client", async () => {
    const response = await GET(get(), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("get_bot_usage", { p_bot_id: botId });
    await expect(response.json()).resolves.toEqual({
      instructions: "Be brief.",
      instructionsRevision: 3,
      usage: {
        asOf: usage.as_of,
        windows: [
          {
            window: "24h",
            since: "2026-12-19T10:00:00.000Z",
            turns: { finished: 3, succeeded: 2, failed: 1, canceled: 0 },
            inputTokens: { sum: 30, recordedTurns: 2, notRecordedTurns: 1 },
            outputTokens: { sum: 12, recordedTurns: 2, notRecordedTurns: 1 },
            costUsd: { sum: 0.0007104, recordedTurns: 2, notRecordedTurns: 1 },
          },
        ],
        activeTurns: 0,
        latestAnswer: { at: "2026-12-20T09:00:00.000Z", model: "vendor/small-model" },
      },
    });
  });

  it("keeps unrecorded sums null", async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        ...usage,
        windows: [{ ...usage.windows[0], cost_usd: axis(null, 0, 3) }],
        latest_answer: null,
      },
      error: null,
    });
    const body = await (await GET(get(), params())).json();
    expect(body.usage.windows[0].costUsd).toEqual({
      sum: null,
      recordedTurns: 0,
      notRecordedTurns: 3,
    });
    expect(body.usage.latestAnswer).toBeNull();
  });

  it("answers 404 for a bot the viewer cannot read", async () => {
    mocks.bot.mockResolvedValue({ data: null, error: null });
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "no" } });
    expect((await GET(get(), params())).status).toBe(404);
    expect((await GET(get(), params("not-a-uuid"))).status).toBe(404);
  });

  it("answers 500 for a usage shape it does not know, and 401 when signed out", async () => {
    mocks.rpc.mockResolvedValue({ data: { windows: "nope" }, error: null });
    expect((await GET(get(), params())).status).toBe(500);
    mocks.user.mockResolvedValue(null);
    expect((await GET(get(), params())).status).toBe(401);
  });
});

describe("bot settings route: PUT", () => {
  it("saves through set_bot_instructions with the expected revision", async () => {
    const response = await PUT(put({ instructions: " Be brief. ", expectedRevision: 3 }), params());
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("set_bot_instructions", {
      p_bot_id: botId,
      p_instructions_md: " Be brief. ",
      p_expected_revision: 3,
    });
    await expect(response.json()).resolves.toEqual({
      instructions: "Be brief.",
      instructionsRevision: 4,
    });
  });

  it.each([
    ["42501", 404, "not_found"],
    ["PT409", 409, "stale"],
    ["22023", 422, "invalid_instructions"],
    ["P0003", 409, "archived"],
    ["P0010", 409, "workspace_deleting"],
    ["XX000", 500, "server"],
  ])("maps SQLSTATE %s to %i %s", async (sqlstate, status, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: sqlstate, message: "fixture" } });
    const response = await PUT(put({ instructions: "x", expectedRevision: 0 }), params());
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ code });
  });

  it("refuses malformed input before touching the database", async () => {
    for (const body of [
      "{",
      { instructions: "x" },
      { instructions: "x", expectedRevision: -1 },
      { instructions: 1, expectedRevision: 0 },
      { instructions: "x", expectedRevision: 0, extra: true },
    ]) {
      const response = await PUT(put(body), params());
      expect(response.status).toBe(400);
    }
    const huge = await PUT(
      put({ instructions: "x".repeat(130_000), expectedRevision: 0 }),
      params(),
    );
    expect(huge.status).toBe(422);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("answers 401 when signed out", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await PUT(put({ instructions: "x", expectedRevision: 0 }), params())).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rate limits reads and saves together per user", async () => {
    for (let index = 0; index < RATE_LIMITS.botSettings.max; index++) {
      const response =
        index % 2
          ? await GET(get(), params())
          : await PUT(put({ instructions: "x", expectedRevision: 0 }), params());
      expect(response.status).toBe(200);
    }
    const limited = await PUT(put({ instructions: "x", expectedRevision: 0 }), params());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

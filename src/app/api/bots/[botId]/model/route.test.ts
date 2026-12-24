import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { GET, PUT } from "./route";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  user: vi.fn(),
  bot: vi.fn(),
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
        maybeSingle: () => mocks.bot(),
      };
      return builder;
    },
  }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const botId = "b0770000-0000-4000-8000-000000000701";
const workspaceId = "b0770000-0000-4000-8000-000000000702";
const params = (id = botId) => ({ params: Promise.resolve({ botId: id }) });
const get = () => new Request(`https://wallie.test/api/bots/${botId}/model`);
function put(body: unknown) {
  return new Request(`https://wallie.test/api/bots/${botId}/model`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });
}

function workspaceDefault(model: string | null) {
  return { model, revision: model === null ? 0 : 1, updated_at: null, can_manage: false };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.filters.length = 0;
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  mocks.bot.mockResolvedValue({
    data: { model: "openai/gpt-6.2-sol", model_revision: 2, workspace_id: workspaceId },
    error: null,
  });
  mocks.rpc.mockResolvedValue({
    data: { model: "anthropic/claude-opus-5.5", model_revision: 3 },
    error: null,
  });
});

describe("bot model route: GET", () => {
  it("returns the owner's choice, its revision and the workspace default through RLS", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: workspaceDefault("acme/team-model"), error: null });
    const response = await GET(get(), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      model: "openai/gpt-6.2-sol",
      revision: 2,
      workspaceDefault: "acme/team-model",
    });
    expect(mocks.filters).toEqual([
      ["bots", "select", "model, model_revision, workspace_id"],
      ["bots", "eq", "id", botId],
    ]);
    expect(mocks.rpc).toHaveBeenCalledWith("get_workspace_bot_model", {
      p_workspace_id: workspaceId,
    });
  });

  it("answers null for a bot that follows the default in a workspace without one", async () => {
    mocks.bot.mockResolvedValueOnce({
      data: { model: null, model_revision: 0, workspace_id: workspaceId },
      error: null,
    });
    mocks.rpc.mockResolvedValueOnce({ data: workspaceDefault(null), error: null });
    await expect((await GET(get(), params())).json()).resolves.toEqual({
      model: null,
      revision: 0,
      workspaceDefault: null,
    });
  });

  it.each([
    ["an error", { data: null, error: { code: "XX000" } }],
    ["a malformed answer", { data: { model: "Not A Model" }, error: null }],
  ])("answers no workspace default when reading it returns %s", async (_case, answer) => {
    mocks.rpc.mockResolvedValueOnce(answer);
    const response = await GET(get(), params());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      model: "openai/gpt-6.2-sol",
      revision: 2,
      workspaceDefault: null,
    });
  });

  it("reads a missing bot, another member's bot and a bad id as not found", async () => {
    mocks.bot.mockResolvedValueOnce({ data: null, error: null });
    expect((await GET(get(), params())).status).toBe(404);
    expect((await GET(get(), params("nope"))).status).toBe(404);
  });

  it("fails closed on a read error or a malformed row", async () => {
    mocks.bot.mockResolvedValueOnce({ data: null, error: { code: "XX000" } });
    expect((await GET(get(), params())).status).toBe(500);
    mocks.bot.mockResolvedValueOnce({
      data: { model: "Not A Model", model_revision: 1, workspace_id: workspaceId },
      error: null,
    });
    expect((await GET(get(), params())).status).toBe(500);
  });

  it("requires a signed-in member", async () => {
    mocks.user.mockResolvedValueOnce(null);
    expect((await GET(get(), params())).status).toBe(401);
  });
});

describe("bot model route: PUT", () => {
  it("sets the model with the expected revision", async () => {
    const response = await PUT(
      put({ model: "anthropic/claude-opus-5.5", expectedRevision: 2 }),
      params(),
    );
    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("set_bot_model", {
      p_bot_id: botId,
      p_model: "anthropic/claude-opus-5.5",
      p_expected_revision: 2,
    });
    await expect(response.json()).resolves.toEqual({
      model: "anthropic/claude-opus-5.5",
      revision: 3,
    });
  });

  it("clears the choice with null", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { model: null, model_revision: 4 }, error: null });
    const response = await PUT(put({ model: null, expectedRevision: 3 }), params());
    expect(mocks.rpc).toHaveBeenCalledWith("set_bot_model", {
      p_bot_id: botId,
      p_model: null,
      p_expected_revision: 3,
    });
    await expect(response.json()).resolves.toEqual({ model: null, revision: 4 });
  });

  it("refuses malformed bodies before calling the database", async () => {
    for (const body of [
      "not json",
      { model: 7, expectedRevision: 0 },
      { model: "openai/gpt-6.2-sol" },
      { expectedRevision: 0 },
      { model: "openai/gpt-6.2-sol", expectedRevision: -1 },
      { model: "openai/gpt-6.2-sol", expectedRevision: 0, extra: 1 },
    ]) {
      expect((await PUT(put(body), params())).status).toBe(400);
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuses an id that is not an exact OpenRouter model id before calling the database", async () => {
    for (const model of [
      "",
      "gpt-6.2-sol",
      "openrouter/openai/gpt-6.2-sol",
      "OpenAI/GPT-6.2-Sol",
      "openai/gpt-6.2-sol:free",
      "~openai/gpt-latest",
      `openai/${"a".repeat(160)}`,
    ]) {
      const response = await PUT(put({ model, expectedRevision: 0 }), params());
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({ code: "invalid_model" });
    }
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("maps database refusals", async () => {
    for (const [code, status, answer] of [
      ["42501", 404, "not_found"],
      ["PT409", 409, "stale"],
      ["22023", 422, "invalid_model"],
      ["P0003", 409, "archived"],
      ["P0010", 409, "workspace_deleting"],
      ["XX000", 500, "server"],
    ] as const) {
      mocks.rpc.mockResolvedValueOnce({ data: null, error: { code, message: "x" } });
      const response = await PUT(
        put({ model: "openai/gpt-6.2-sol", expectedRevision: 0 }),
        params(),
      );
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({ code: answer });
    }
  });

  it("is rate limited per member", async () => {
    for (let index = 0; index < RATE_LIMITS.botSettings.max; index++) {
      await PUT(put({ model: null, expectedRevision: 0 }), params());
    }
    expect((await PUT(put({ model: null, expectedRevision: 0 }), params())).status).toBe(429);
  });
});

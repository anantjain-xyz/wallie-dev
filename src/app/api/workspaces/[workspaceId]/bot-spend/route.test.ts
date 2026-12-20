import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearRateLimitsForTesting, RATE_LIMITS } from "@/lib/rate-limit";

import { GET, PUT } from "./route";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    rpc: mocks.rpc,
    from: () => {
      throw new Error("The route reads only through the spend RPCs.");
    },
  }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: mocks.user }));

const workspaceId = "b0760000-0000-4000-8000-000000000001";
const params = (id = workspaceId) => ({ params: Promise.resolve({ workspaceId: id }) });
const limitsRow = (canManage: boolean, limit: number | null = null) => ({
  daily_limit_usd: limit,
  daily_model_calls: 2000,
  default_daily_model_calls: 2000,
  bounds: { min_daily_limit_usd: 0.01, max_daily_limit_usd: 10000, max_daily_model_calls: 100000 },
  revision: 0,
  updated_at: null,
  can_manage: canManage,
});
const axis = (sum: number | null, recorded: number, notRecorded: number) => ({
  sum,
  recorded_calls: recorded,
  not_recorded_calls: notRecorded,
});
const window = (name: "24h" | "7d" | "30d") => ({
  window: name,
  since: "2026-12-19T10:00:00.000Z",
  totals: {
    members: 1,
    bots: 2,
    model_calls: 3,
    input_tokens: axis(30, 3, 0),
    output_tokens: axis(9, 3, 0),
    cost_usd: axis(0.01, 2, 1),
  },
  members: [
    {
      member_id: "b0760000-0000-4000-8000-000000000002",
      name: "Ada",
      active: true,
      bots: 2,
      model_calls: 3,
      input_tokens: axis(30, 3, 0),
      output_tokens: axis(9, 3, 0),
      cost_usd: axis(0.01, 2, 1),
    },
  ],
  members_has_more: false,
});
const viewRow = {
  as_of: "2026-12-20T10:00:00.000Z",
  windows: [window("24h"), window("7d"), window("30d")],
};

function reads(overrides: Record<string, { data: unknown; error: unknown }> = {}) {
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name in overrides) return overrides[name];
    if (name === "get_workspace_bot_spend_limits") return { data: limitsRow(true), error: null };
    if (name === "get_workspace_bot_spend") return { data: viewRow, error: null };
    if (name === "set_workspace_bot_spend_limits")
      return { data: { ...limitsRow(true, 5), revision: 1 }, error: null };
    throw new Error(`unexpected ${name}`);
  });
}

function put(body: unknown) {
  return new Request(`https://wallie.test/api/workspaces/${workspaceId}/bot-spend`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });
}
const get = () => new Request(`https://wallie.test/api/workspaces/${workspaceId}/bot-spend`);

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimitsForTesting();
  mocks.user.mockResolvedValue({ id: "user" });
  reads();
});

describe("workspace bot spend route: GET", () => {
  it("gives an owner or admin the limits and the spend view, privately", async () => {
    const response = await GET(get(), params());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("get_workspace_bot_spend_limits", {
      p_workspace_id: workspaceId,
    });
    expect(mocks.rpc).toHaveBeenCalledWith("get_workspace_bot_spend", {
      p_workspace_id: workspaceId,
    });
    const body = await response.json();
    expect(body.limits).toMatchObject({
      dailyLimitUsd: null,
      dailyModelCalls: 2000,
      canManage: true,
    });
    expect(body.spend.windows.map((entry: { window: string }) => entry.window)).toEqual([
      "24h",
      "7d",
      "30d",
    ]);
    expect(body.spend.windows[0].members[0]).toEqual({
      memberId: "b0760000-0000-4000-8000-000000000002",
      name: "Ada",
      active: true,
      bots: 2,
      modelCalls: 3,
      inputTokens: { sum: 30, recordedCalls: 3, notRecordedCalls: 0 },
      outputTokens: { sum: 9, recordedCalls: 3, notRecordedCalls: 0 },
      costUsd: { sum: 0.01, recordedCalls: 2, notRecordedCalls: 1 },
    });
  });

  it("gives a member the limits only, and never asks for the spend view", async () => {
    reads({ get_workspace_bot_spend_limits: { data: limitsRow(false, 5), error: null } });
    const body = await (await GET(get(), params())).json();
    expect(body).toMatchObject({ limits: { dailyLimitUsd: 5, canManage: false }, spend: null });
    expect(mocks.rpc).not.toHaveBeenCalledWith("get_workspace_bot_spend", expect.anything());
  });

  it("treats a role lost between the two reads as a member", async () => {
    reads({ get_workspace_bot_spend: { data: null, error: { code: "42501", message: "no" } } });
    const body = await (await GET(get(), params())).json();
    expect(body).toMatchObject({ limits: { canManage: false }, spend: null });
  });

  it("refuses a view with anything beyond amounts", async () => {
    const leaky = {
      ...viewRow,
      windows: [
        { ...window("24h"), members: [{ ...window("24h").members[0], bot_name: "Secret" }] },
      ],
    };
    reads({ get_workspace_bot_spend: { data: leaky, error: null } });
    expect((await GET(get(), params())).status).toBe(500);
  });

  it("answers 404 for a non-member or a bad id, and 401 when signed out", async () => {
    reads({
      get_workspace_bot_spend_limits: { data: null, error: { code: "42501", message: "no" } },
    });
    expect((await GET(get(), params())).status).toBe(404);
    expect((await GET(get(), params("nope"))).status).toBe(404);
    mocks.user.mockResolvedValue(null);
    expect((await GET(get(), params())).status).toBe(401);
  });

  it("is rate limited per user", async () => {
    for (let index = 0; index < RATE_LIMITS.workspaceBotSpend.max; index++)
      await GET(get(), params());
    const limited = await GET(get(), params());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

describe("workspace bot spend route: PUT", () => {
  it("saves through set_workspace_bot_spend_limits with the expected revision", async () => {
    const response = await PUT(
      put({ dailyLimitUsd: 5, dailyModelCalls: 2000, expectedRevision: 0 }),
      params(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("set_workspace_bot_spend_limits", {
      p_workspace_id: workspaceId,
      p_daily_limit_usd: 5,
      p_daily_model_calls: 2000,
      p_expected_revision: 0,
    });
    await expect(response.json()).resolves.toMatchObject({
      limits: { dailyLimitUsd: 5, revision: 1 },
    });
  });

  it("removes the dollar limit with null", async () => {
    await PUT(put({ dailyLimitUsd: null, dailyModelCalls: 50, expectedRevision: 2 }), params());
    expect(mocks.rpc).toHaveBeenCalledWith(
      "set_workspace_bot_spend_limits",
      expect.objectContaining({ p_daily_limit_usd: null, p_daily_model_calls: 50 }),
    );
  });

  it.each([
    ["42501", 403, "forbidden"],
    ["PT409", 409, "stale"],
    ["22023", 422, "invalid_limits"],
    ["P0010", 409, "workspace_deleting"],
    ["XX000", 500, "server"],
  ])("maps %s to %s %s", async (sqlState, status, code) => {
    reads({
      set_workspace_bot_spend_limits: { data: null, error: { code: sqlState, message: "x" } },
    });
    const response = await PUT(
      put({ dailyLimitUsd: 5, dailyModelCalls: 2000, expectedRevision: 0 }),
      params(),
    );
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ code });
  });

  it("refuses bodies that are not exactly the limits, before reading the user", async () => {
    for (const body of [
      "not json",
      { dailyLimitUsd: "5", dailyModelCalls: 2000, expectedRevision: 0 },
      { dailyLimitUsd: 5, dailyModelCalls: 1.5, expectedRevision: 0 },
      { dailyLimitUsd: 5, dailyModelCalls: 2000 },
      { dailyLimitUsd: 5, dailyModelCalls: 2000, expectedRevision: 0, workspaceId },
    ]) {
      expect((await PUT(put(body), params())).status).toBe(400);
    }
    expect(mocks.user).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

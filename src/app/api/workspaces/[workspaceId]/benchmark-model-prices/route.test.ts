import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  BENCHMARK_MODEL_PRICE_COLUMNS,
  benchmarkModelPriceResponseSchema,
  benchmarkModelPriceUpdateSchema,
} from "@/lib/benchmark-model-prices/contracts";

const mocked = vi.hoisted(() => ({
  createSupabaseAdminClient: vi.fn(),
  requireWorkspaceAccessById: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: mocked.createSupabaseAdminClient,
}));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { GET, PUT } from "./route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000003";
const revisionId = "00000000-0000-4000-8000-000000000004";
const modelKey = "openai/example-model";
const priceRow = {
  id: revisionId,
  model_key: modelKey,
  revision: 2,
  input_usd_per_million: "1.250000",
  cached_input_usd_per_million: null,
  output_usd_per_million: "10",
  source_note: "Provider price list, 3 Dec",
  created_by: userId,
  created_at: "2026-12-03T10:00:00+00:00",
};
const mappedPrice = {
  id: revisionId,
  modelKey,
  revision: 2,
  inputUsdPerMillion: "1.250000",
  cachedInputUsdPerMillion: null,
  outputUsdPerMillion: "10",
  sourceNote: "Provider price list, 3 Dec",
  createdBy: userId,
  createdAt: "2026-12-03T10:00:00+00:00",
};
const update = {
  modelKey,
  expectedRevision: 1,
  inputUsdPerMillion: "1.25",
  cachedInputUsdPerMillion: null,
  outputUsdPerMillion: "10",
  sourceNote: "Provider price list, 3 Dec",
};

function context() {
  return { params: Promise.resolve({ workspaceId }) };
}

function url(search = `?modelKey=${encodeURIComponent(modelKey)}`) {
  return `http://localhost/api/workspaces/${workspaceId}/benchmark-model-prices${search}`;
}

function putRequest(body: unknown = update) {
  return new Request(url(""), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function queryResult(data: unknown, error: unknown = null) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  return query;
}

function grantAccess(from = vi.fn(), role = "owner") {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: {
      workspace: { id: workspaceId },
      user: { id: userId },
      currentMember: { role },
      supabase: { from },
    },
  });
  return from;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("benchmark model price contract", () => {
  it("accepts exact decimal strings and an omitted cached price", () => {
    expect(benchmarkModelPriceUpdateSchema.parse(update)).toEqual(update);
    expect(
      benchmarkModelPriceUpdateSchema.parse({ ...update, cachedInputUsdPerMillion: "0.125000" })
        .cachedInputUsdPerMillion,
    ).toBe("0.125000");
  });

  it.each([
    { inputUsdPerMillion: 1.25 },
    { inputUsdPerMillion: "1.2345678" },
    { inputUsdPerMillion: "-1" },
    { inputUsdPerMillion: "1e3" },
    { outputUsdPerMillion: "100000.000001" },
    { outputUsdPerMillion: "" },
    { sourceNote: "   " },
    { modelKey: " openai/example-model" },
    { expectedRevision: -1 },
    { actorUserId: userId },
  ])("rejects an ambiguous or unsupported price: %j", (override) => {
    expect(benchmarkModelPriceUpdateSchema.safeParse({ ...update, ...override }).success).toBe(
      false,
    );
  });
});

describe("GET benchmark model price", () => {
  it("requires workspace access before reading", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({ ok: false, status: 404, error: "No." });
    const response = await GET(new Request(url()), context());
    expect(response.status).toBe(404);
    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith(workspaceId);
  });

  it("requires a model key", async () => {
    grantAccess();
    const response = await GET(new Request(url("")), context());
    expect(response.status).toBe(400);
  });

  it("returns no invented price for a model without one", async () => {
    const current = queryResult(null);
    grantAccess(vi.fn().mockReturnValue(current), "member");
    const response = await GET(new Request(url()), context());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ price: null, canManage: false });
    expect(current.eq).toHaveBeenCalledWith("model_key", modelKey);
  });

  it("reads the current revision as exact text through RLS", async () => {
    const current = queryResult({ current_revision_id: revisionId });
    const revision = queryResult(priceRow);
    const from = grantAccess(vi.fn().mockReturnValueOnce(current).mockReturnValueOnce(revision));
    const response = await GET(new Request(url()), context());
    expect(response.status).toBe(200);
    const body = benchmarkModelPriceResponseSchema.parse(await response.json());
    expect(body).toEqual({ price: mappedPrice, canManage: true });
    expect(from).toHaveBeenNthCalledWith(2, "benchmark_model_price_revisions");
    expect(revision.select).toHaveBeenCalledWith(BENCHMARK_MODEL_PRICE_COLUMNS);
    expect(revision.eq).toHaveBeenCalledWith("workspace_id", workspaceId);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });
});

describe("PUT benchmark model price", () => {
  it("requires manager access", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({ ok: false, status: 403, error: "No." });
    const response = await PUT(putRequest(), context());
    expect(response.status).toBe(403);
    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith(workspaceId, {
      requireManager: true,
    });
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("saves through the service RPC with exact strings and no cached price", async () => {
    const revision = queryResult(priceRow);
    grantAccess(vi.fn().mockReturnValue(revision));
    const rpc = vi.fn().mockResolvedValue({ data: { id: revisionId }, error: null });
    mocked.createSupabaseAdminClient.mockReturnValue({ rpc });
    const response = await PUT(putRequest(), context());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ price: mappedPrice, canManage: true });
    expect(rpc).toHaveBeenCalledWith("save_benchmark_model_price", {
      p_workspace_id: workspaceId,
      p_actor_user_id: userId,
      p_model_key: modelKey,
      p_expected_revision: 1,
      p_input_usd_per_million: "1.25",
      p_output_usd_per_million: "10",
      p_source_note: "Provider price list, 3 Dec",
    });
  });

  it("passes an entered cached price", async () => {
    grantAccess(vi.fn().mockReturnValue(queryResult(priceRow)));
    const rpc = vi.fn().mockResolvedValue({ data: { id: revisionId }, error: null });
    mocked.createSupabaseAdminClient.mockReturnValue({ rpc });
    await PUT(putRequest({ ...update, cachedInputUsdPerMillion: "0.125" }), context());
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_cached_input_usd_per_million: "0.125" });
  });

  it.each([
    ["PT409", 409],
    ["42501", 403],
    ["P0010", 409],
    ["22023", 400],
    ["XX000", 500],
  ])("maps database error %s to %i", async (code, status) => {
    grantAccess();
    mocked.createSupabaseAdminClient.mockReturnValue({
      rpc: vi.fn().mockResolvedValue({ data: null, error: { code } }),
    });
    const response = await PUT(putRequest(), context());
    expect(response.status).toBe(status);
  });

  it("rejects a float before calling the database", async () => {
    grantAccess();
    const response = await PUT(putRequest({ ...update, inputUsdPerMillion: 1.25 }), context());
    expect(response.status).toBe(400);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });
});

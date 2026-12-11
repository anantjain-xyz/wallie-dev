import { beforeEach, describe, expect, it, vi } from "vitest";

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
const pipelineId = "00000000-0000-4000-8000-000000000002";
const userId = "00000000-0000-4000-8000-000000000003";
const settingRow = {
  pipeline_id: pipelineId,
  hold_until_review_ready: true,
  settle_timeout_seconds: 900,
  auto_repair_ci: false,
  auto_repair_review_comments: false,
  revision: 3,
  updated_at: "2026-12-01T00:00:00Z",
};
const mappedSetting = {
  pipelineId,
  holdUntilReviewReady: true,
  settleTimeoutSeconds: 900,
  autoRepairCi: false,
  autoRepairReviewComments: false,
  revision: 3,
  updatedAt: "2026-12-01T00:00:00Z",
};
const update = {
  pipelineId,
  expectedRevision: 2,
  holdUntilReviewReady: true,
  settleTimeoutSeconds: 900,
};

function context() {
  return { params: Promise.resolve({ workspaceId }) };
}

function getRequest(query = `pipelineId=${pipelineId}`) {
  return new Request(`http://localhost/api/workspaces/${workspaceId}/review-ready-hold?${query}`);
}

function putRequest(body: unknown = update) {
  return new Request(`http://localhost/api/workspaces/${workspaceId}/review-ready-hold`, {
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

function grantAccess(from = vi.fn()) {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: {
      workspace: { id: workspaceId },
      user: { id: userId },
      supabase: { from },
    },
  });
  return from;
}

function adminClient(rpcResult: { data: unknown; error: unknown }, row: unknown = settingRow) {
  const read = queryResult(row);
  const admin = {
    rpc: vi.fn().mockResolvedValue(rpcResult),
    from: vi.fn().mockReturnValue(read),
  };
  mocked.createSupabaseAdminClient.mockReturnValue(admin);
  return { admin, read };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("GET review-ready hold", () => {
  it("requires workspace access", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: false,
      status: 401,
      error: "Sign in first.",
    });
    const response = await GET(getRequest(), context());
    expect(response.status).toBe(401);
    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith(workspaceId);
  });

  it("validates the pipeline id and hides other workspaces' pipelines", async () => {
    const from = grantAccess();
    expect((await GET(getRequest("pipelineId=x"), context())).status).toBe(400);
    expect(from).not.toHaveBeenCalled();

    const pipeline = queryResult(null);
    grantAccess(vi.fn().mockReturnValue(pipeline));
    expect((await GET(getRequest(), context())).status).toBe(404);
    expect(pipeline.eq).toHaveBeenCalledWith("workspace_id", workspaceId);
  });

  it("reports the default-off setting when none was saved", async () => {
    grantAccess(
      vi
        .fn()
        .mockReturnValueOnce(queryResult({ id: pipelineId }))
        .mockReturnValueOnce(queryResult(null)),
    );
    const response = await GET(getRequest(), context());
    await expect(response.json()).resolves.toEqual({
      setting: {
        pipelineId,
        holdUntilReviewReady: false,
        settleTimeoutSeconds: 1800,
        autoRepairCi: false,
        autoRepairReviewComments: false,
        revision: 0,
        updatedAt: null,
      },
    });
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("reads the saved setting through the scoped RLS client", async () => {
    const setting = queryResult(settingRow);
    const from = grantAccess(
      vi
        .fn()
        .mockReturnValueOnce(queryResult({ id: pipelineId }))
        .mockReturnValueOnce(setting),
    );
    const response = await GET(getRequest(), context());
    await expect(response.json()).resolves.toEqual({ setting: mappedSetting });
    expect(from).toHaveBeenCalledWith("pipeline_review_ready_settings");
    expect(setting.eq).toHaveBeenCalledWith("workspace_id", workspaceId);
    expect(setting.eq).toHaveBeenCalledWith("pipeline_id", pipelineId);
  });

  it("fails closed without leaking database detail", async () => {
    grantAccess(
      vi
        .fn()
        .mockReturnValueOnce(queryResult({ id: pipelineId }))
        .mockReturnValueOnce(queryResult(null, { message: "private detail" })),
    );
    const response = await GET(getRequest(), context());
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Could not load the review-ready hold.",
    });
  });
});

describe("PUT review-ready hold", () => {
  it("requires a manager before any privileged client exists", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({
      ok: false,
      status: 403,
      error: "Workspace admin access is required.",
    });
    const response = await PUT(putRequest(), context());
    expect(response.status).toBe(403);
    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith(workspaceId, {
      requireManager: true,
    });
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it.each([
    ["a settle window below the minimum", { ...update, settleTimeoutSeconds: 60 }],
    ["a settle window above the maximum", { ...update, settleTimeoutSeconds: 86_400 }],
    ["a fractional settle window", { ...update, settleTimeoutSeconds: 900.5 }],
    ["unknown fields", { ...update, repairRuns: 3 }],
    ["a missing toggle", { ...update, holdUntilReviewReady: undefined }],
  ])("rejects %s before writing", async (_label, body) => {
    grantAccess();
    const response = await PUT(putRequest(body), context());
    expect(response.status).toBe(400);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it("saves through the service RPC as the signed-in actor", async () => {
    grantAccess();
    const { admin, read } = adminClient({ data: 3, error: null });
    const response = await PUT(putRequest(), context());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ setting: mappedSetting });
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith("save_pipeline_review_ready_hold", {
      p_workspace_id: workspaceId,
      p_pipeline_id: pipelineId,
      p_actor_user_id: userId,
      p_expected_revision: 2,
      p_hold_until_review_ready: true,
      p_settle_timeout_seconds: 900,
    });
    expect(read.eq).toHaveBeenCalledWith("workspace_id", workspaceId);
  });

  it("saves both flags under one revision check when the client sends the repair flag", async () => {
    grantAccess();
    const { admin } = adminClient(
      { data: 3, error: null },
      { ...settingRow, auto_repair_ci: true },
    );
    const response = await PUT(putRequest({ ...update, autoRepairCi: true }), context());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      setting: { ...mappedSetting, autoRepairCi: true },
    });
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith("save_pipeline_review_ready_settings", {
      p_workspace_id: workspaceId,
      p_pipeline_id: pipelineId,
      p_actor_user_id: userId,
      p_expected_revision: 2,
      p_hold_until_review_ready: true,
      p_settle_timeout_seconds: 900,
      p_auto_repair_ci: true,
    });
  });

  it("saves every flag together when the client sends the review-comment flag", async () => {
    grantAccess();
    const { admin } = adminClient(
      { data: 3, error: null },
      { ...settingRow, auto_repair_review_comments: true },
    );
    const response = await PUT(
      putRequest({ ...update, autoRepairCi: false, autoRepairReviewComments: true }),
      context(),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      setting: { ...mappedSetting, autoRepairReviewComments: true },
    });
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith("save_pipeline_review_ready_settings", {
      p_workspace_id: workspaceId,
      p_pipeline_id: pipelineId,
      p_actor_user_id: userId,
      p_expected_revision: 2,
      p_hold_until_review_ready: true,
      p_settle_timeout_seconds: 900,
      p_auto_repair_ci: false,
      p_auto_repair_review_comments: true,
    });
  });

  it.each([
    [
      "without the hold",
      { holdUntilReviewReady: false, autoRepairCi: false, autoRepairReviewComments: true },
    ],
    ["without the CI flag beside it", { autoRepairReviewComments: true }],
  ])(
    "refuses review-comment repair %s before any privileged client exists",
    async (_label, body) => {
      grantAccess();
      const response = await PUT(putRequest({ ...update, ...body }), context());
      expect(response.status).toBe(400);
      expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
    },
  );

  it("refuses automatic repair without the hold before any privileged client exists", async () => {
    grantAccess();
    const response = await PUT(
      putRequest({ ...update, holdUntilReviewReady: false, autoRepairCi: true }),
      context(),
    );
    expect(response.status).toBe(400);
    expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
  });

  it.each([
    ["PT409", 409],
    ["42501", 403],
    ["22023", 400],
    ["XX000", 500],
  ])("maps RPC error %s to %i", async (code, status) => {
    grantAccess();
    adminClient({ data: null, error: { code, message: "private detail" } });
    const response = await PUT(putRequest(), context());
    expect(response.status).toBe(status);
    expect(JSON.stringify(await response.json())).not.toContain("private detail");
  });
});

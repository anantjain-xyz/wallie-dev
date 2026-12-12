import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  requireWorkspaceAccessById: vi.fn(),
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
  merge_on_approval: false,
  revision: 3,
  updated_at: "2026-12-01T00:00:00Z",
};
const mappedSetting = {
  pipelineId,
  mergeOnApproval: false,
  revision: 3,
  updatedAt: "2026-12-01T00:00:00Z",
};
const update = { pipelineId, expectedRevision: 2, mergeOnApproval: false };

function context() {
  return { params: Promise.resolve({ workspaceId }) };
}

function getRequest(query = `pipelineId=${pipelineId}`) {
  return new Request(`http://localhost/api/workspaces/${workspaceId}/merge-on-approval?${query}`);
}

function putRequest(body: unknown = update) {
  return new Request(`http://localhost/api/workspaces/${workspaceId}/merge-on-approval`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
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

function grantAccess(from = vi.fn(), rpc = vi.fn()) {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: {
      workspace: { id: workspaceId },
      user: { id: userId },
      supabase: { from, rpc },
    },
  });
  return { from, rpc };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("GET merge on approval", () => {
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
    const { from } = grantAccess();
    expect((await GET(getRequest("pipelineId=x"), context())).status).toBe(400);
    expect(from).not.toHaveBeenCalled();

    const pipeline = queryResult(null);
    grantAccess(vi.fn().mockReturnValue(pipeline));
    expect((await GET(getRequest(), context())).status).toBe(404);
    expect(pipeline.eq).toHaveBeenCalledWith("workspace_id", workspaceId);
  });

  it("reports merging as on when no setting was saved", async () => {
    grantAccess(
      vi
        .fn()
        .mockReturnValueOnce(queryResult({ id: pipelineId }))
        .mockReturnValueOnce(queryResult(null)),
    );
    const response = await GET(getRequest(), context());
    await expect(response.json()).resolves.toEqual({
      setting: { pipelineId, mergeOnApproval: true, revision: 0, updatedAt: null },
    });
  });

  it("reads the saved setting through the scoped RLS client", async () => {
    const setting = queryResult(settingRow);
    const { from } = grantAccess(
      vi
        .fn()
        .mockReturnValueOnce(queryResult({ id: pipelineId }))
        .mockReturnValueOnce(setting),
    );
    const response = await GET(getRequest(), context());
    await expect(response.json()).resolves.toEqual({ setting: mappedSetting });
    expect(from).toHaveBeenCalledWith("pipeline_merge_on_approval_settings");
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
      error: "Could not load the merge setting.",
    });
  });
});

describe("PUT merge on approval", () => {
  it("requires a manager", async () => {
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
  });

  it.each([
    ["malformed JSON", "{"],
    ["unknown fields", { ...update, actorId: userId }],
    ["a missing toggle", { pipelineId, expectedRevision: 2 }],
    ["a negative revision", { ...update, expectedRevision: -1 }],
    ["a non-uuid pipeline", { ...update, pipelineId: "x" }],
  ])("rejects %s before writing", async (_label, body) => {
    const { rpc } = grantAccess();
    const response = await PUT(putRequest(body), context());
    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("saves through the signed-in client and returns the stored row", async () => {
    const read = queryResult(settingRow);
    const { rpc } = grantAccess(
      vi.fn().mockReturnValue(read),
      vi.fn().mockResolvedValue({ data: 3, error: null }),
    );
    const response = await PUT(putRequest(), context());
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ setting: mappedSetting });
    expect(rpc).toHaveBeenCalledWith("save_pipeline_merge_on_approval", {
      p_workspace_id: workspaceId,
      p_pipeline_id: pipelineId,
      p_expected_revision: 2,
      p_merge_on_approval: false,
    });
    expect(read.eq).toHaveBeenCalledWith("workspace_id", workspaceId);
  });

  it.each([
    ["PT409", 409],
    ["42501", 403],
    ["22023", 400],
    ["XX000", 500],
  ])("maps database error %s to %i without leaking detail", async (code, status) => {
    const { from } = grantAccess(
      vi.fn(),
      vi.fn().mockResolvedValue({ data: null, error: { code, message: "private detail" } }),
    );
    const response = await PUT(putRequest(), context());
    expect(response.status).toBe(status);
    expect(JSON.stringify(await response.json())).not.toContain("private detail");
    expect(from).not.toHaveBeenCalled();
  });
});

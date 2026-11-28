import { beforeEach, describe, expect, it, vi } from "vitest";

import { PUT } from "./route";

const { access, rpc } = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: access }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc }) }));

const workspaceId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";
const expected = { transcriptDays: 30, evidenceDays: null, contextDays: 90 };
const update = {
  expected,
  retention: { transcriptDays: 40, evidenceDays: null, contextDays: 90 },
  confirmShortening: false,
};

function save(body: object) {
  return PUT(
    new Request(`http://localhost/api/workspaces/${workspaceId}/run-retention`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ workspaceId }) },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  access.mockResolvedValue({
    ok: true,
    context: { workspace: { id: workspaceId }, user: { id: userId } },
  });
});

describe("workspace retention saves", () => {
  it("requires an expected policy including indefinite limits and an explicit confirmation flag", async () => {
    expect((await save(update.retention)).status).toBe(400);
    expect((await save({ ...update, expected: { transcriptDays: 30 } })).status).toBe(400);
    expect((await save({ expected, retention: update.retention })).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes the exact policy and actor to the guarded write, and returns its saved values", async () => {
    rpc.mockResolvedValue({
      data: { transcript_days: 40, evidence_days: null, context_days: 90 },
      error: null,
    });
    const response = await save(update);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(access).toHaveBeenCalledWith(workspaceId, { requireManager: true });
    expect(rpc).toHaveBeenCalledWith("save_workspace_run_retention", {
      p_workspace_id: workspaceId,
      p_actor_user_id: userId,
      p_expected_limits: expected,
      p_confirm_shortening: false,
      p_transcript_days: 40,
      p_evidence_days: undefined,
      p_context_days: 90,
    });
    await expect(response.json()).resolves.toEqual({ retention: update.retention });
  });

  it("distinguishes a stale confirmation from unconfirmed shortening", async () => {
    rpc.mockResolvedValueOnce({ error: { code: "PT409", message: "private detail" } });
    rpc.mockResolvedValueOnce({ error: { code: "PT422", message: "private detail" } });
    const shorter = { ...update, retention: { ...update.retention, transcriptDays: 15 } };
    const stale = await save({ ...shorter, confirmShortening: true });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ code: "retention_changed" });
    const unconfirmed = await save(shorter);
    expect(unconfirmed.status).toBe(422);
    await expect(unconfirmed.json()).resolves.toEqual({
      error: "Review and confirm the shorter retention limits before saving.",
    });
  });

  it("rejects unauthorized callers before writing and a role change at the write", async () => {
    access.mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: "Workspace admin access is required.",
    });
    expect((await save(update)).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValue({ error: { code: "42501" } });
    expect((await save(update)).status).toBe(403);
  });
});

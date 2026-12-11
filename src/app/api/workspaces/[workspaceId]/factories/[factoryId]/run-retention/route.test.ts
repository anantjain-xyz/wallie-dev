import { beforeEach, describe, expect, it, vi } from "vitest";

const { access, rpc } = vi.hoisted(() => ({ access: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => ({ requireWorkspaceAccessById: access }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc }) }));

import { GET, PUT } from "./route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-000000000002";
const factoryId = "00000000-0000-4000-8000-000000000003";
const otherFactoryId = "00000000-0000-4000-8000-000000000004";
const expected = { transcriptDays: 30, evidenceDays: null, contextDays: 90 };
const update = {
  expected,
  retention: { transcriptDays: 40, evidenceDays: null, contextDays: 90 },
  confirmShortening: false,
};

type Filters = Record<string, unknown>;
type Rows = Record<string, (filters: Filters) => unknown>;

/** A user-session client that answers `from(table).select().eq()….maybeSingle()`. */
function rlsClient(rows: Rows) {
  const reads: { table: string; filters: Filters }[] = [];
  return {
    reads,
    client: {
      from(table: string) {
        const filters: Filters = {};
        const builder = {
          select: () => builder,
          eq(column: string, value: unknown) {
            filters[column] = value;
            return builder;
          },
          maybeSingle: async () => {
            reads.push({ table, filters });
            return { data: rows[table]?.(filters) ?? null, error: null };
          },
        };
        return builder;
      },
    },
  };
}

let supabase: ReturnType<typeof rlsClient>;

function grantAccess(rows: Rows) {
  supabase = rlsClient(rows);
  access.mockResolvedValue({
    ok: true,
    context: { supabase: supabase.client, workspace: { id: workspaceId }, user: { id: userId } },
  });
}

const factoryRows: Rows = {
  factories: (filters) =>
    filters.workspace_id === workspaceId && filters.id === factoryId ? { id: factoryId } : null,
};

function call(method: "GET" | "PUT", body?: object, factory = factoryId) {
  const request = new Request(
    `http://localhost/api/workspaces/${workspaceId}/factories/${factory}/run-retention`,
    { method, body: body ? JSON.stringify(body) : undefined },
  );
  const context = { params: Promise.resolve({ workspaceId, factoryId: factory }) };
  return method === "GET" ? GET(request, context) : PUT(request, context);
}

beforeEach(() => {
  vi.resetAllMocks();
  grantAccess(factoryRows);
});

describe("factory retention reads", () => {
  it("returns the selected factory's saved limits to a workspace manager", async () => {
    grantAccess({
      ...factoryRows,
      factory_run_retention: (filters) =>
        filters.factory_id === factoryId
          ? { transcript_days: 7, evidence_days: null, context_days: 30 }
          : { transcript_days: 1, evidence_days: 1, context_days: 1 },
    });
    const response = await call("GET");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(access).toHaveBeenCalledWith(workspaceId, { requireManager: true });
    await expect(response.json()).resolves.toEqual({
      retention: { transcriptDays: 7, evidenceDays: null, contextDays: 30 },
    });
    expect(supabase.reads.at(-1)).toEqual({
      table: "factory_run_retention",
      filters: { workspace_id: workspaceId, factory_id: factoryId },
    });
  });

  it("reports keep-indefinitely limits for a factory with no saved row", async () => {
    const response = await call("GET");
    await expect(response.json()).resolves.toEqual({
      retention: { transcriptDays: null, evidenceDays: null, contextDays: null },
    });
  });

  it("rejects a factory outside the workspace and non-managers before reading limits", async () => {
    expect((await call("GET", undefined, otherFactoryId)).status).toBe(404);
    expect(supabase.reads.map(({ table }) => table)).toEqual(["factories"]);

    access.mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: "Workspace admin access is required.",
    });
    expect((await call("GET")).status).toBe(403);
    expect((await call("GET", undefined, "not-a-uuid")).status).toBe(400);
  });
});

describe("factory retention saves", () => {
  it("requires an expected policy including indefinite limits and an explicit confirmation flag", async () => {
    expect((await call("PUT", update.retention)).status).toBe(400);
    expect((await call("PUT", { ...update, expected: { transcriptDays: 30 } })).status).toBe(400);
    expect((await call("PUT", { expected, retention: update.retention })).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes the exact factory, policy and actor to the guarded write", async () => {
    rpc.mockResolvedValue({
      data: { transcript_days: 40, evidence_days: null, context_days: 90 },
      error: null,
    });
    const response = await call("PUT", update);
    expect(response.status).toBe(200);
    expect(access).toHaveBeenCalledWith(workspaceId, { requireManager: true });
    expect(rpc).toHaveBeenCalledWith("save_factory_run_retention", {
      p_workspace_id: workspaceId,
      p_factory_id: factoryId,
      p_actor_user_id: userId,
      p_expected_limits: expected,
      p_confirm_shortening: false,
      p_transcript_days: 40,
      p_evidence_days: undefined,
      p_context_days: 90,
    });
    await expect(response.json()).resolves.toEqual({ retention: update.retention });
  });

  it("never writes another workspace's factory", async () => {
    expect((await call("PUT", update, otherFactoryId)).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("distinguishes a stale confirmation from unconfirmed shortening", async () => {
    rpc.mockResolvedValueOnce({ error: { code: "PT409", message: "private detail" } });
    rpc.mockResolvedValueOnce({ error: { code: "PT422", message: "private detail" } });
    const shorter = { ...update, retention: { ...update.retention, transcriptDays: 15 } };
    const stale = await call("PUT", { ...shorter, confirmShortening: true });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ code: "retention_changed" });
    const unconfirmed = await call("PUT", shorter);
    expect(unconfirmed.status).toBe(422);
    await expect(unconfirmed.json()).resolves.toEqual({
      error: "Review and confirm the shorter retention limits before saving.",
    });
  });

  it("rejects unauthorized callers before writing, and a role change or archive at the write", async () => {
    access.mockResolvedValueOnce({
      ok: false,
      status: 403,
      error: "Workspace admin access is required.",
    });
    expect((await call("PUT", update)).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ error: { code: "42501" } });
    expect((await call("PUT", update)).status).toBe(403);
    rpc.mockResolvedValueOnce({ error: { code: "P0002", message: "Factory is unavailable." } });
    const archived = await call("PUT", update);
    expect(archived.status).toBe(404);
    await expect(archived.json()).resolves.toEqual({
      error: "Choose an active factory to change its retention limits.",
    });
  });
});

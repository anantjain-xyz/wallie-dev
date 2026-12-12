import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ requireWorkspaceAccessById: vi.fn() }));
vi.mock("@/lib/workspaces/access", () => ({
  requireWorkspaceAccessById: mocked.requireWorkspaceAccessById,
}));

import { GET, PUT } from "./route";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const context = () => ({ params: Promise.resolve({ workspaceId }) });

type Result = { data?: unknown; error: { code?: string } | null };

/** A chainable stub whose terminal calls resolve to the queued results. */
function client(results: Result[]) {
  const calls: { op: string; args: unknown[] }[] = [];
  const next = () => Promise.resolve(results.shift() ?? { data: null, error: null });
  const chain: Record<string, unknown> = {};
  for (const op of ["select", "update", "delete", "eq"]) {
    chain[op] = (...args: unknown[]) => {
      calls.push({ op, args });
      return chain;
    };
  }
  chain.maybeSingle = next;
  chain.insert = (...args: unknown[]) => {
    calls.push({ op: "insert", args });
    return next();
  };
  chain.then = (resolve: (value: Result) => unknown, reject: (error: unknown) => unknown) =>
    next().then(resolve, reject);
  return { calls, supabase: { from: () => chain } };
}

function allow(supabase: unknown) {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    ok: true,
    context: { supabase, workspace: { id: workspaceId } },
  });
}

function put(body: unknown) {
  return new Request(`http://localhost/api/workspaces/${workspaceId}/concurrency-limit`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => mocked.requireWorkspaceAccessById.mockReset());

describe("workspace concurrency limit route", () => {
  it("reads the workspace row, or the default when unset", async () => {
    allow(client([{ data: { value_json: 4 }, error: null }]).supabase);
    const saved = await GET(new Request("http://localhost"), context());
    expect(await saved.json()).toEqual({ concurrencyLimit: 4, defaultConcurrencyLimit: 2 });

    allow(client([{ data: null, error: null }]).supabase);
    const unset = await GET(new Request("http://localhost"), context());
    expect(await unset.json()).toEqual({ concurrencyLimit: null, defaultConcurrencyLimit: 2 });
  });

  it("requires a workspace manager to save", async () => {
    mocked.requireWorkspaceAccessById.mockResolvedValue({ ok: false, error: "No", status: 403 });
    const response = await PUT(put({ concurrencyLimit: 3 }), context());
    expect(response.status).toBe(403);
    expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith(workspaceId, {
      requireManager: true,
    });
  });

  it("rejects limits outside 1 to 20", async () => {
    allow(client([]).supabase);
    expect((await PUT(put({ concurrencyLimit: 21 }), context())).status).toBe(400);
    expect((await PUT(put({ concurrencyLimit: 1.5 }), context())).status).toBe(400);
  });

  it("updates an existing row immediately", async () => {
    const stub = client([{ data: [{ value_json: 5 }], error: null }]);
    allow(stub.supabase);
    const response = await PUT(put({ concurrencyLimit: 5 }), context());
    expect(await response.json()).toEqual({ concurrencyLimit: 5, defaultConcurrencyLimit: 2 });
    expect(stub.calls.find(({ op }) => op === "update")?.args).toEqual([{ value_json: 5 }]);
    expect(stub.calls.some(({ op }) => op === "insert")).toBe(false);
  });

  it("inserts the row when the workspace has none", async () => {
    const stub = client([{ data: [], error: null }, { error: null }]);
    allow(stub.supabase);
    const response = await PUT(put({ concurrencyLimit: 3 }), context());
    expect(response.status).toBe(200);
    expect(stub.calls.find(({ op }) => op === "insert")?.args).toEqual([
      { workspace_id: workspaceId, key: "concurrency_limit", value_json: 3 },
    ]);
  });

  it("clears the row so the default applies", async () => {
    const stub = client([{ error: null }]);
    allow(stub.supabase);
    const response = await PUT(put({ concurrencyLimit: null }), context());
    expect(await response.json()).toEqual({ concurrencyLimit: null, defaultConcurrencyLimit: 2 });
    expect(stub.calls.some(({ op }) => op === "delete")).toBe(true);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  from: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
  serverFrom: vi.fn(),
  wakeWorker: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({ from: mocked.from }),
}));
vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: mocked.getSupabaseUserOrNull,
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ from: mocked.serverFrom }),
}));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: mocked.wakeWorker }));

import { DELETE, GET, POST } from "./route";

const owner = "11111111-1111-4111-8111-111111111111";
const generation = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.resetAllMocks();
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: owner });
});

describe("GET /api/cursor/connection", () => {
  it.each([
    ["the saved connection", "", "Couldn’t load the Cursor connection. Try again."],
    [
      "a sign-in",
      "?flowId=33333333-3333-4333-8333-333333333333",
      "Couldn’t check the Cursor sign-in. Try again.",
    ],
  ])("answers a failed read of %s without the database's message", async (_, search, error) => {
    const query = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: null,
        error: { code: "57014", message: "canceling statement due to statement timeout" },
      }),
      select: vi.fn().mockReturnThis(),
    };
    mocked.from.mockReturnValue(query);

    const response = await GET(new Request(`http://localhost/api/cursor/connection${search}`));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error });
  });
});

describe("DELETE /api/cursor/connection", () => {
  it.each([
    [null, 412],
    [{ user_id: owner }, 204],
  ])("does not cancel a separate sign-in when the stored result is %s", async (data, status) => {
    const query = {
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data, error: null }),
    };
    mocked.from.mockReturnValue({ delete: () => query });

    const response = await DELETE(
      new Request("http://localhost/api/cursor/connection", {
        headers: { "If-Match": `"${generation}"` },
        method: "DELETE",
      }),
    );

    expect(response.status).toBe(status);
    expect(mocked.from).toHaveBeenCalledExactlyOnceWith("user_cursor_credentials");
    expect(query.eq.mock.calls).toEqual([
      ["user_id", owner],
      ["credential_generation", generation],
    ]);
  });

  it("explicitly cancels only the authenticated owner's named flow", async () => {
    const flowId = "33333333-3333-4333-8333-333333333333";
    const query = {
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockResolvedValue({ error: null }),
    };
    const update = vi.fn(() => query);
    mocked.from.mockReturnValue({ update });

    const response = await DELETE(
      new Request(`http://localhost/api/cursor/connection?flowId=${flowId}`, { method: "DELETE" }),
    );

    expect(response.status).toBe(204);
    expect(mocked.from).toHaveBeenCalledExactlyOnceWith("cursor_auth_flows");
    expect(update).toHaveBeenCalledExactlyOnceWith({
      canceled_at: expect.any(String),
      status: "canceled",
    });
    expect(query.eq.mock.calls).toEqual([
      ["id", flowId],
      ["user_id", owner],
    ]);
    expect(query.in).toHaveBeenCalledExactlyOnceWith("status", [
      "starting",
      "processing",
      "prompted",
    ]);
  });
});

describe("POST /api/cursor/connection", () => {
  const workspaceId = "44444444-4444-4444-8444-444444444444";

  function post(body: unknown = {}) {
    return POST(
      new Request("http://localhost/api/cursor/connection", {
        body: JSON.stringify(body),
        method: "POST",
      }),
    );
  }

  function flowsTable(cancelError: { message: string } | null) {
    const cancel = { eq: vi.fn().mockReturnThis(), in: vi.fn() };
    cancel.in.mockResolvedValue({ error: cancelError });
    const insert = vi.fn(() => ({
      select: () => ({
        single: async () => ({
          data: { expires_at: "2026-12-09T00:10:00.000Z", id: "flow-1", status: "starting" },
          error: null,
        }),
      }),
    }));
    return { insert, update: vi.fn(() => cancel) };
  }

  it("cancels earlier flows before starting a new one", async () => {
    const flows = flowsTable(null);
    mocked.from.mockReturnValue(flows);

    const response = await post();

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      expiresAt: "2026-12-09T00:10:00.000Z",
      flowId: "flow-1",
      status: "starting",
    });
    expect(flows.update).toHaveBeenCalledOnce();
    expect(flows.insert).toHaveBeenCalledOnce();
    expect(mocked.wakeWorker).toHaveBeenCalledOnce();
  });

  it("does not start a new flow when canceling the earlier flows fails", async () => {
    const flows = flowsTable({ message: "cancel failed" });
    mocked.from.mockReturnValue(flows);

    const response = await post();

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "cancel failed" });
    expect(flows.insert).not.toHaveBeenCalled();
    expect(mocked.wakeWorker).not.toHaveBeenCalled();
  });

  it("reports a failed membership lookup instead of a missing workspace", async () => {
    const membership = {
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: { message: "db down" } }),
      select: vi.fn().mockReturnThis(),
    };
    mocked.serverFrom.mockReturnValue(membership);

    const response = await post({ workspaceId });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "db down" });
    expect(mocked.serverFrom).toHaveBeenCalledExactlyOnceWith("workspace_members");
    expect(mocked.from).not.toHaveBeenCalled();
  });
});

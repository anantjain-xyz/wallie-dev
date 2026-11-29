import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({
  from: vi.fn(),
  getSupabaseUserOrNull: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({ from: mocked.from }),
}));
vi.mock("@/lib/supabase/auth", () => ({
  getSupabaseUserOrNull: mocked.getSupabaseUserOrNull,
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({}),
}));
vi.mock("@/lib/worker/wake", () => ({ wakeWorker: vi.fn() }));

import { DELETE } from "./route";

const owner = "11111111-1111-4111-8111-111111111111";
const generation = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.resetAllMocks();
  mocked.getSupabaseUserOrNull.mockResolvedValue({ id: owner });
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

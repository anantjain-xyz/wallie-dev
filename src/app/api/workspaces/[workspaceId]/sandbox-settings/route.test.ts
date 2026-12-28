import { expect, it, vi } from "vitest";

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

import { PATCH } from "./route";

it("refuses a caller who does not manage the workspace before using the service role", async () => {
  mocked.requireWorkspaceAccessById.mockResolvedValue({
    error: "Forbidden",
    ok: false,
    status: 403,
  });

  const response = await PATCH(
    new Request("http://localhost", {
      body: JSON.stringify({ activeProvider: "e2b", expectedRevision: 1 }),
      method: "PATCH",
    }),
    { params: Promise.resolve({ workspaceId: "workspace-1" }) },
  );

  expect(response.status).toBe(403);
  expect(mocked.requireWorkspaceAccessById).toHaveBeenCalledWith("workspace-1", {
    requireManager: true,
  });
  expect(mocked.createSupabaseAdminClient).not.toHaveBeenCalled();
});

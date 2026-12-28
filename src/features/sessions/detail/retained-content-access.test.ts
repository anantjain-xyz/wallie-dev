import { describe, expect, it, vi } from "vitest";

import { postgrestClient } from "../../../../test/support/postgrest";
import { canManageSessionRetainedContent } from "./retained-content-access";

function supabaseWithFactoryMember(result: { data: unknown; error: unknown }) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    is: vi.fn(() => query),
    maybeSingle: vi.fn(async () => result),
  };
  return { from: vi.fn(() => query) };
}

const scope = { workspaceId: "workspace-1", factoryId: "factory-1" };
const member = { id: "member-1", role: "member" as const };

describe("canManageSessionRetainedContent", () => {
  it("lets workspace owners and admins manage without a factory read", async () => {
    const supabase = supabaseWithFactoryMember({ data: null, error: null });
    for (const role of ["owner", "admin"] as const) {
      await expect(
        canManageSessionRetainedContent(supabase as never, scope, { ...member, role }),
      ).resolves.toBe(true);
    }
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("lets a member manage only as a current manager of this factory", async () => {
    const grant = {
      factory_id: "factory-1",
      member_id: "member-1",
      revoked_at: null as string | null,
      role: "manager",
      workspace_id: "workspace-1",
    };
    const manages = (row: typeof grant) =>
      canManageSessionRetainedContent(
        postgrestClient({ factory_members: [row] }) as never,
        scope,
        member,
      );

    await expect(manages(grant)).resolves.toBe(true);
    for (const change of [
      { revoked_at: "2026-12-01T00:00:00.000Z" },
      { role: "member" },
      { member_id: "member-2" },
      { factory_id: "factory-2" },
      { workspace_id: "workspace-2" },
    ])
      await expect(manages({ ...grant, ...change }), JSON.stringify(change)).resolves.toBe(false);
  });
});

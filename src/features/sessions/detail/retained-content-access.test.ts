import { describe, expect, it, vi } from "vitest";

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
});

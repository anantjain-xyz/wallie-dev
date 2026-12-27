import { vi } from "vitest";

/** What requireWorkspaceAccessById answers to an active member, by default the owner. */
export function workspaceAccess(
  workspaceId: string,
  member: { id?: string; role?: "admin" | "member" | "owner" } = {},
) {
  return {
    context: {
      currentMember: { id: "member-1", is_active: true, kind: "human", role: "owner", ...member },
      supabase: {},
      user: { id: "user-1" },
      workspace: { id: workspaceId, name: "Wallie", slug: "wallie" },
    },
    ok: true,
  };
}

/** A read of one row whose filters a test can check on `eq`. */
export function queryResult(data: unknown, error: unknown = null) {
  return {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
    single: vi.fn().mockResolvedValue({ data, error }),
  };
}

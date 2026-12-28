import type { SidebarSession } from "./session-sidebar-order";

export function sidebarSession(
  n: number,
  updatedAt: string,
  patch: Partial<SidebarSession> = {},
): SidebarSession {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    number: n,
    phaseStatus: "awaiting_review",
    pinnedAt: null,
    title: `Session ${n}`,
    updatedAt,
    ...patch,
  };
}

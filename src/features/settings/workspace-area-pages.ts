import type { WorkspaceAreaPage } from "@/lib/routes";

/*
 * Page names for the Workspace area, in sidebar order (`/w/<slug>/workspace/...`), which holds
 * the workspace-scoped sections that used to be on Settings. Plain module so the shell
 * navigation can import it; it ships with every page, so keep it to labels. Each page's
 * data scope and role gates live in `workspace-area-page.tsx`.
 */
export const WORKSPACE_AREA_PAGE_LABELS = {
  general: "General",
  members: "Members",
  factories: "Factories",
  integrations: "Integrations",
  access: "OAuth clients",
  usage: "Usage & retention",
} as const satisfies Record<WorkspaceAreaPage, string>;

/** The one page only workspace owners and admins can open (Settings hides its sections from others). */
export const WORKSPACE_AREA_MANAGERS_ONLY_PAGE = "access" satisfies WorkspaceAreaPage;

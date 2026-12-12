import type { SettingsCategory } from "@/features/settings/settings-categories";
import type { WorkspaceAreaPage } from "@/lib/routes";

/*
 * The Workspace area (`/w/<slug>/workspace/...`) shows the workspace-scoped
 * Settings sections on their own pages. Each page loads the data of the
 * Settings category that shows the same sections today, so both paths read
 * through one loader and keep the same per-section role gates. Plain module so
 * the shell navigation can import it; keep it small, it ships with every page.
 */

export type WorkspaceAreaPageDetails = {
  /** The Settings category whose loader (and sections) this page reuses. */
  category: SettingsCategory;
  label: string;
  /** Only workspace owners and admins can open the page (the Settings sections are hidden for others). */
  managersOnly?: true;
};

export const WORKSPACE_AREA_PAGE_DETAILS = {
  general: {
    category: "workspace",
    label: "General",
  },
  members: {
    category: "workspace",
    label: "Members",
  },
  factories: {
    category: "workspace",
    label: "Factories",
  },
  integrations: {
    category: "integrations",
    label: "Integrations",
  },
  access: {
    category: "workspace",
    label: "OAuth clients",
    managersOnly: true,
  },
  usage: {
    category: "advanced",
    label: "Usage & retention",
  },
} as const satisfies Record<WorkspaceAreaPage, WorkspaceAreaPageDetails>;

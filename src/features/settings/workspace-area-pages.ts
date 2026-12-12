import type { SettingsCategory } from "@/features/settings/settings-categories";
import type { WorkspaceAreaPage } from "@/lib/routes";

/*
 * The Workspace area (`/w/<slug>/workspace/...`) shows the workspace-scoped
 * Settings sections on their own pages. Each page loads the data of the
 * Settings category that shows the same sections today, so both paths read
 * through one loader and keep the same per-section role gates. Plain module so
 * the shell navigation can import it.
 */

export type WorkspaceAreaPageDetails = {
  /** The Settings category whose loader (and sections) this page reuses. */
  category: SettingsCategory;
  label: string;
  /** Only workspace owners and admins can open the page (the Settings sections are hidden for others). */
  managersOnly?: true;
  tagline: string;
};

export const WORKSPACE_AREA_PAGE_DETAILS = {
  general: {
    category: "workspace",
    label: "General",
    tagline: "This workspace’s name and avatar, and leaving or deleting it.",
  },
  members: {
    category: "workspace",
    label: "Members",
    tagline: "People in this workspace and pending invitations.",
  },
  factories: {
    category: "workspace",
    label: "Factories",
    tagline: "The factories in this workspace. Create, rename, archive and restore them here.",
  },
  integrations: {
    category: "integrations",
    label: "Integrations",
    tagline:
      "Connections every factory in this workspace shares: GitHub, Linear, sandboxes, run concurrency and workspace secrets.",
  },
  access: {
    category: "workspace",
    label: "OAuth clients",
    managersOnly: true,
    tagline: "Apps registered to act in this workspace, and the connections members have made.",
  },
  usage: {
    category: "advanced",
    label: "Usage & retention",
    tagline: "Workspace usage, run retention and exports, and maintenance.",
  },
} as const satisfies Record<WorkspaceAreaPage, WorkspaceAreaPageDetails>;

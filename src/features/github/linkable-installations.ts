import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";

export type LinkableGitHubInstallation = {
  installationId: number;
  targetName: string;
  targetType: string;
  /** Names of the caller's other workspaces that already use this installation. */
  workspaceNames: string[];
};

const MAX_ROWS = 100;

/**
 * Installations the signed-in user already sees in Wallie: linked to another
 * workspace they belong to, and not suspended. It reads through the user's RLS
 * client, so it never lists an installation from a workspace they are not in.
 *
 * Being on this list is not permission to link. The link flow still proves,
 * through the user's own GitHub OAuth, that they own the account or administer
 * the organization that installed the App.
 */
export async function loadLinkableGitHubInstallations(
  workspaceId: string,
): Promise<LinkableGitHubInstallation[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("github_installations")
    .select("installation_id, target_name, target_type, workspace:workspaces(name)")
    .neq("workspace_id", workspaceId)
    .eq("suspended", false)
    .order("target_name", { ascending: true })
    .limit(MAX_ROWS);
  if (error) throw error;

  const byInstallation = new Map<number, LinkableGitHubInstallation>();
  for (const row of data ?? []) {
    const linkable = byInstallation.get(row.installation_id) ?? {
      installationId: row.installation_id,
      targetName: row.target_name,
      targetType: row.target_type,
      workspaceNames: [],
    };
    const workspaceName = row.workspace?.name;
    if (workspaceName && !linkable.workspaceNames.includes(workspaceName)) {
      linkable.workspaceNames.push(workspaceName);
    }
    byInstallation.set(row.installation_id, linkable);
  }
  return [...byInstallation.values()];
}

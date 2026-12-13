import "server-only";

import { cookies } from "next/headers";

import { githubInstallCookieName, loadGitHubChooseFlowChoices } from "@/features/github/state";
import { getSupabaseUserOrNull } from "@/lib/supabase/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type LinkableGitHubInstallation = {
  installationId: number;
  targetName: string;
  targetType: string;
  /** Names of the caller's other workspaces that already use this installation. */
  workspaceNames: string[];
};

/** At most this many distinct installations are offered. */
const MAX_INSTALLATIONS = 100;
const PAGE_SIZE = 100;
/**
 * Each row is one workspace (a workspace links at most one installation), so
 * the caller's own memberships bound the scan. This cap only stops a runaway
 * read; past it the list is shorter, never wrong.
 */
const MAX_PAGES = 20;

/**
 * Installations the signed-in user already sees in Wallie: linked to another
 * workspace they belong to, and not suspended. It reads through the user's RLS
 * client, so it never lists an installation from a workspace they are not in.
 *
 * Several workspaces can share one installation, so rows are grouped by
 * installation before the limit applies: the list holds up to 100 distinct
 * installations, each with every one of its workspaces. Rows are read in
 * installation id order, which keeps each installation's rows together even
 * when their copies of the account name differ, and the result is then sorted
 * by account name.
 *
 * Being on this list is not permission to link. The link flow still proves,
 * through the user's own GitHub OAuth, that they own the account or administer
 * the organization that installed the App.
 */
export async function loadLinkableGitHubInstallations(
  workspaceId: string,
): Promise<LinkableGitHubInstallation[]> {
  const supabase = await createSupabaseServerClient();
  const byInstallation = new Map<number, LinkableGitHubInstallation>();

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * PAGE_SIZE;
    const { data, error } = await supabase
      .from("github_installations")
      .select("installation_id, target_name, target_type, workspace:workspaces(name)")
      .neq("workspace_id", workspaceId)
      .eq("suspended", false)
      .order("installation_id", { ascending: true })
      .order("workspace_id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;

    const rows = data ?? [];
    for (const row of rows) {
      let linkable = byInstallation.get(row.installation_id);
      if (!linkable) {
        // Every row of the installations already listed came before this one.
        if (byInstallation.size === MAX_INSTALLATIONS) return sortByName(byInstallation);
        linkable = {
          installationId: row.installation_id,
          targetName: row.target_name,
          targetType: row.target_type,
          workspaceNames: [],
        };
        byInstallation.set(row.installation_id, linkable);
      }
      const workspaceName = row.workspace?.name;
      if (workspaceName && !linkable.workspaceNames.includes(workspaceName)) {
        linkable.workspaceNames.push(workspaceName);
      }
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return sortByName(byInstallation);
}

function sortByName(byInstallation: Map<number, LinkableGitHubInstallation>) {
  return [...byInstallation.values()].sort(
    (a, b) => a.targetName.localeCompare(b.targetName, "en") || a.installationId - b.installationId,
  );
}

/**
 * Installations GitHub listed for this browser's pending pick in this workspace
 * (the unexpired `choose` flow its state cookie names): ones the user proved
 * they own or administer, whether or not any workspace uses them. Choosing one
 * still needs that same cookie and a fresh ownership proof.
 */
export async function loadPendingGitHubInstallationChoices(
  workspaceId: string,
): Promise<LinkableGitHubInstallation[]> {
  const user = await getSupabaseUserOrNull(await createSupabaseServerClient());
  if (!user) return [];
  const state = (await cookies()).get(githubInstallCookieName)?.value;
  const choices = await loadGitHubChooseFlowChoices(state, user.id, workspaceId);
  return choices.map((choice) => ({ ...choice, workspaceNames: [] }));
}

/**
 * One list for the picker: GitHub's pending choices and the installations the
 * user's other workspaces use, once each, sorted by account name.
 */
export function mergeLinkableGitHubInstallations(
  ...lists: LinkableGitHubInstallation[][]
): LinkableGitHubInstallation[] {
  const byInstallation = new Map<number, LinkableGitHubInstallation>();
  for (const installation of lists.flat()) {
    const listed = byInstallation.get(installation.installationId);
    if (!listed || listed.workspaceNames.length < installation.workspaceNames.length) {
      byInstallation.set(installation.installationId, installation);
    }
  }
  return sortByName(byInstallation);
}

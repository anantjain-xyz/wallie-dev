import {
  workspaceAgentsPath,
  workspaceAnalyticsPath,
  workspaceBasePath,
  workspaceBenchmarksPath,
  workspaceFailureGroupsPath,
  workspaceImprovementsPath,
  workspaceInboxPath,
  workspaceRunsPath,
  workspaceScorersPath,
  workspaceSessionsPath,
  workspaceSettingsPath,
} from "@/lib/routes";
import { workspaceListReturnPath } from "@/lib/workspace-list-return-path";

export function workspaceFailureDestination(
  workspaceSlug: string,
  pathname: string,
  returnTo: string | null,
) {
  const base = workspaceBasePath(workspaceSlug);
  const sessions = { href: workspaceSessionsPath(workspaceSlug), label: "Back to sessions" };
  const current = pathname.replace(/\/$/, "");
  if (current === sessions.href) return { href: base, label: "Back to sessions board" };

  const parent = current.startsWith(`${base}/`)
    ? `${base}/${current.slice(base.length + 1).split("/")[0]}`
    : base;
  if (parent === current || parent === base) return sessions;

  switch (parent) {
    case sessions.href: {
      const href = workspaceListReturnPath(returnTo, workspaceSlug);
      if (!href) return sessions;
      return {
        href,
        label: href.split("?")[0] === sessions.href ? sessions.label : "Back to inbox",
      };
    }
    case workspaceInboxPath(workspaceSlug):
      return { href: parent, label: "Back to inbox" };
    case workspaceRunsPath(workspaceSlug):
      return { href: parent, label: "Back to runs" };
    case workspaceAnalyticsPath(workspaceSlug):
      return { href: parent, label: "Back to analytics" };
    case workspaceBenchmarksPath(workspaceSlug):
      return { href: parent, label: "Back to benchmarks" };
    case workspaceFailureGroupsPath(workspaceSlug):
      return { href: parent, label: "Back to failure groups" };
    case workspaceImprovementsPath(workspaceSlug):
      return { href: parent, label: "Back to improvements" };
    case workspaceAgentsPath(workspaceSlug):
      return { href: parent, label: "Back to agents" };
    case workspaceScorersPath(workspaceSlug):
      return { href: parent, label: "Back to scorers" };
    case workspaceSettingsPath(workspaceSlug):
      return { href: parent, label: "Back to settings" };
    default:
      return sessions;
  }
}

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
  factory?: string | null,
) {
  const base = workspaceBasePath(workspaceSlug);
  const sessions = { href: workspaceSessionsPath(workspaceSlug), label: "Back to sessions" };
  const current = pathname.replace(/\/$/, "");
  if (current === sessions.href) return { href: base, label: "Back to sessions board" };

  const parent = current.startsWith(`${base}/`)
    ? `${base}/${current.slice(base.length + 1).split("/")[0]}`
    : base;
  if (parent === current || parent === base) return sessions;

  if (parent === sessions.href) {
    const href = workspaceListReturnPath(returnTo, workspaceSlug);
    if (!href) return sessions;
    return {
      href,
      label: href.split("?")[0] === sessions.href ? sessions.label : "Back to inbox",
    };
  }

  const sectionNames: Record<string, string> = {
    [workspaceInboxPath(workspaceSlug)]: "inbox",
    [workspaceRunsPath(workspaceSlug)]: "runs",
    [workspaceAnalyticsPath(workspaceSlug)]: "analytics",
    [workspaceBenchmarksPath(workspaceSlug)]: "benchmarks",
    [workspaceFailureGroupsPath(workspaceSlug)]: "failure groups",
    [workspaceImprovementsPath(workspaceSlug)]: "improvements",
    [workspaceAgentsPath(workspaceSlug)]: "agents",
    [workspaceScorersPath(workspaceSlug)]: "scorers",
    [workspaceSettingsPath(workspaceSlug)]: "settings",
  };
  const name = sectionNames[parent];
  if (!name) return sessions;
  const inFactory = factory && parent !== workspaceSettingsPath(workspaceSlug);
  return {
    href: inFactory ? `${parent}?${new URLSearchParams({ factory })}` : parent,
    label: `Back to ${name}`,
  };
}

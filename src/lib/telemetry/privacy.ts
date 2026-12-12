import { WORKSPACE_AREA_PAGES, type WorkspaceAreaPage } from "@/lib/routes";

export type SafeRouteTemplate =
  | "/"
  | "/_not-found"
  | "/login"
  | "/onboarding/workspace"
  | "/redacted"
  | "/w/[workspaceSlug]"
  | "/w/[workspaceSlug]/onboarding"
  | "/w/[workspaceSlug]/sessions"
  | "/w/[workspaceSlug]/sessions/[sessionNumber]"
  | "/w/[workspaceSlug]/settings"
  | "/w/[workspaceSlug]/workspace"
  | `/w/[workspaceSlug]/workspace/${Exclude<WorkspaceAreaPage, "general">}`;

export function routeTemplateForPath(pathname: string): SafeRouteTemplate {
  if (pathname === "/") return "/";
  if (["/_not-found", "/login", "/onboarding/workspace"].includes(pathname)) {
    return pathname as SafeRouteTemplate;
  }

  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] !== "w" || segments.length < 2) return "/redacted";
  if (segments.length === 2) return "/w/[workspaceSlug]";
  if (
    segments.length === 3 &&
    ["onboarding", "sessions", "settings", "workspace"].includes(segments[2]!)
  ) {
    return `/w/[workspaceSlug]/${segments[2]}` as SafeRouteTemplate;
  }
  if (
    segments.length === 4 &&
    segments[2] === "workspace" &&
    segments[3] !== "general" &&
    (WORKSPACE_AREA_PAGES as readonly string[]).includes(segments[3]!)
  ) {
    return `/w/[workspaceSlug]/workspace/${segments[3]}` as SafeRouteTemplate;
  }
  if (segments.length === 4 && segments[2] === "sessions") {
    return "/w/[workspaceSlug]/sessions/[sessionNumber]";
  }
  return "/redacted";
}

export function sanitizeTelemetryUrl(value: string) {
  try {
    const url = new URL(value, "https://wallie.invalid");
    return `${url.origin}${routeTemplateForPath(url.pathname)}`;
  } catch {
    return "https://wallie.invalid/redacted";
  }
}

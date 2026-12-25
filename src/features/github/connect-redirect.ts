import "server-only";

import { NextResponse } from "next/server";

import {
  parseGitHubConnectedReason,
  parseGitHubConnectFailureReason,
  type GitHubConnectedReason,
  type GitHubConnectFailureReason,
} from "@/features/github/connect-errors";
import { githubInstallCookieName, githubInstallCookieOptions } from "@/features/github/state";
import {
  loginPath,
  workspaceGitHubCallbackReturnPath,
  workspaceOnboardingPath,
} from "@/lib/routes";

export type GitHubConnectDestination = { source: string; workspaceSlug: string };
/**
 * `link_failed` is `failed` for a flow that links an installation already on
 * GitHub, so the page words the retry as Link rather than Install GitHub App.
 * `choose` means GitHub confirmed the user and their installations wait in the
 * picker.
 */
export type GitHubConnectResult =
  | { status: "choose" | "config_missing" | "invalid_state" }
  | { status: "connected"; reason?: GitHubConnectedReason }
  | { status: "failed" | "link_failed"; reason: GitHubConnectFailureReason | null };

/** Only allowlisted codes reach the URL; anything else is dropped rather than reflected. */
function allowlistedReason(result: GitHubConnectResult) {
  if (result.status === "connected") return parseGitHubConnectedReason(result.reason) ?? undefined;
  if (result.status === "failed" || result.status === "link_failed")
    return parseGitHubConnectFailureReason(result.reason) ?? undefined;
  return undefined;
}

/**
 * Ends a GitHub connect or link flow: a 303 back to the page that started it with
 * `?github=<status>&reason=<allowlisted code>`, clearing the flow cookie.
 */
export function redirectGitHubConnectResult(
  appUrl: string,
  destination: GitHubConnectDestination | null,
  result: GitHubConnectResult,
) {
  const { status } = result;
  const reason = allowlistedReason(result);
  const query = new URLSearchParams({ github: status });
  if (reason) query.set("reason", reason);
  let path = `/?${query}`;
  if (destination?.source === "onboarding") {
    query.set("step", "github");
    path = `${workspaceOnboardingPath(destination.workspaceSlug)}?${query}`;
  } else if (destination) {
    path = workspaceGitHubCallbackReturnPath(destination.workspaceSlug, status, reason);
  }
  const response = NextResponse.redirect(new URL(path, appUrl), {
    status: 303,
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
  response.cookies.set(githubInstallCookieName, "", {
    ...githubInstallCookieOptions(appUrl),
    maxAge: 0,
  });
  return response;
}

/**
 * Answers a native form post that was refused before any flow started. The
 * browser navigates to the response, so it returns to the page that posted the
 * form, or to login, instead of showing raw JSON.
 */
export function redirectRefusedGitHubForm(request: Request, appOrigin: string, status: number) {
  const referer = URL.parse(request.headers.get("referer") ?? "");
  // Without access to the workspace, its pages would only show "not found".
  const known = referer?.origin === appOrigin && status !== 404;
  const page = known ? referer : new URL("/", appOrigin);
  if (status !== 401) {
    page.searchParams.delete("reason");
    page.searchParams.set("github", status === 403 ? "not_allowed" : "invalid_state");
  }
  return NextResponse.redirect(
    status === 401 ? new URL(loginPath(`${page.pathname}${page.search}`), appOrigin) : page,
    { status: 303, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * Logs a connect failure with fixed codes and IDs only. Error messages can carry
 * OAuth codes, tokens, or upstream diagnostics, so an error contributes its class
 * name only.
 */
export function logGitHubConnectFailure(
  scope: "github-callback" | "github-link",
  message: string,
  details: {
    error?: unknown;
    installationId: number | null;
    reason: GitHubConnectFailureReason | GitHubConnectedReason | "unknown";
    workspaceId: string | null;
  },
) {
  const { error, ...fields } = details;
  console.error(`[${scope}] ${message}`, {
    ...fields,
    ...(error === undefined
      ? {}
      : { errorName: error instanceof Error ? error.name : typeof error }),
  });
}

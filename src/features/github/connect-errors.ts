/**
 * Why connecting a GitHub App installation to a workspace failed.
 *
 * The callback redirects with one of these fixed codes (`?github=failed&reason=…`)
 * and logs it. A code never carries upstream text: GitHub diagnostics, OAuth
 * codes and tokens must not reach a URL or a log line.
 */
export const GITHUB_CONNECT_FAILURE_REASONS = [
  "denied",
  "authorization_failed",
  "installation_not_visible",
  "installation_suspended",
  "wrong_app",
  "unsupported_account",
  "not_account_owner",
  "not_org_admin",
  "github_unavailable",
  "workspace_has_other_installation",
  "installation_linked_elsewhere",
] as const;

export type GitHubConnectFailureReason = (typeof GITHUB_CONNECT_FAILURE_REASONS)[number];

/** The installation is connected, but something after it needs attention. */
const GITHUB_CONNECTED_REASONS = ["repositories_unsynced"] as const;

export type GitHubConnectedReason = (typeof GITHUB_CONNECTED_REASONS)[number];

export class GitHubConnectError extends Error {
  readonly reason: GitHubConnectFailureReason;

  constructor(reason: GitHubConnectFailureReason, message = "GitHub connection failed.") {
    super(message);
    this.name = "GitHubConnectError";
    this.reason = reason;
  }
}

/** The typed reason of `error`, or `fallback` for anything else. */
export function githubConnectFailureReason<Fallback extends GitHubConnectFailureReason | null>(
  error: unknown,
  fallback: Fallback,
): GitHubConnectFailureReason | Fallback {
  return error instanceof GitHubConnectError ? error.reason : fallback;
}

function firstValue(value: string | string[] | null | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

/** Reads a failure reason from a query value; anything off the allowlist is dropped. */
export function parseGitHubConnectFailureReason(
  value: string | string[] | null | undefined,
): GitHubConnectFailureReason | null {
  const reason = firstValue(value);
  return GITHUB_CONNECT_FAILURE_REASONS.find((known) => known === reason) ?? null;
}

/** Reads a connected-with-caveat reason from a query value; anything else is dropped. */
export function parseGitHubConnectedReason(
  value: string | string[] | null | undefined,
): GitHubConnectedReason | null {
  const reason = firstValue(value);
  return GITHUB_CONNECTED_REASONS.find((known) => known === reason) ?? null;
}

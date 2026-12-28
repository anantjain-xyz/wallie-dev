import "server-only";

import { z } from "zod";

import { parseServerEnv } from "@/env/server";
import { errorCodeFromStatus } from "@/features/github/ci-failure-evidence";
import {
  GitHubConnectError,
  githubConnectFailureReason,
  type GitHubConnectFailureReason,
} from "@/features/github/connect-errors";
import { buildAppUrl } from "@/lib/app-url";

type EnvInput = Record<string, string | undefined>;

const REQUEST_TIMEOUT_MS = 10_000;
const OWNERSHIP_TIMEOUT_MS = 30_000;
const INSTALLATIONS_PER_PAGE = 100;
const MAX_INSTALLATION_PAGES = 100;
const AUTHORIZATION_ERROR = "GitHub authorization could not be completed. Start connecting again.";
const OWNERSHIP_ERROR = "GitHub installation ownership could not be verified.";
const CONFIGURATION_ERROR = "GitHub OAuth is not configured.";
const githubIdSchema = z.number().int().positive().safe();
const tokenSchema = z
  .string()
  .min(1)
  .max(8192)
  .regex(/^[\x21-\x7e]+$/);
const githubLoginSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]*$/);
const userSchema = z.object({ id: githubIdSchema, type: z.literal("User") });
const installationSchema = z.object({
  id: githubIdSchema,
  app_id: githubIdSchema,
  account: z.object({
    id: githubIdSchema,
    login: githubLoginSchema,
    type: z.string(),
  }),
  suspended_at: z.string().nullable(),
  target_type: z.string(),
});
const installationPageSchema = z.object({
  total_count: z.number().int().nonnegative().safe(),
  installations: z.array(installationSchema).max(INSTALLATIONS_PER_PAGE),
});
const membershipSchema = z.object({
  role: z.literal("admin"),
  state: z.literal("active"),
  organization: z.object({ id: githubIdSchema }),
  user: z.object({ id: githubIdSchema }),
});

export function buildGitHubAuthorizationUrl(
  request: { state: string; codeChallenge: string },
  input: EnvInput = process.env,
): string {
  const { clientId, callbackUrl } = resolveOAuthConfiguration(input);
  if (
    !request.state ||
    request.state.length > 4096 ||
    !/^[A-Za-z0-9_-]{43}$/.test(request.codeChallenge)
  ) {
    throw new GitHubConnectError("authorization_failed", AUTHORIZATION_ERROR);
  }

  const url = new URL("https://github.com/login/oauth/authorize");
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackUrl,
    state: request.state,
    code_challenge: request.codeChallenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

export async function exchangeGitHubAuthorizationCode(
  request: { code: string; codeVerifier: string },
  input: EnvInput = process.env,
): Promise<string> {
  const { clientId, clientSecret, callbackUrl } = resolveOAuthConfiguration(input);
  if (
    !request.code.trim() ||
    request.code.length > 4096 ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(request.codeVerifier)
  ) {
    throw new GitHubConnectError("authorization_failed", AUTHORIZATION_ERROR);
  }

  try {
    const body = await fetchGitHubJson("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: callbackUrl,
        code: request.code,
        code_verifier: request.codeVerifier,
      }),
    });
    const result = z
      .object({
        access_token: tokenSchema,
        token_type: z.string().refine((value) => value.toLowerCase() === "bearer"),
        error: z.undefined(),
      })
      .safeParse(body);
    if (!result.success) throw new GitHubConnectError("authorization_failed", AUTHORIZATION_ERROR);
    // Refresh tokens are intentionally discarded. The user token lives only
    // long enough to prove ownership during this callback.
    return result.data.access_token;
  } catch (error) {
    // Provider bodies, request details, and thrown fetch errors may contain
    // the client secret, authorization code, or token. Never propagate them;
    // keep only the fixed reason code.
    throw new GitHubConnectError(failureReason(error, "authorization_failed"), AUTHORIZATION_ERROR);
  }
}

export async function verifyGitHubInstallationOwnership(
  request: { installationId: number; token: string },
  input: EnvInput = process.env,
): Promise<void> {
  const { appId } = resolveOAuthConfiguration(input);
  if (
    !githubIdSchema.safeParse(request.installationId).success ||
    !tokenSchema.safeParse(request.token).success
  ) {
    throw new GitHubConnectError("authorization_failed", OWNERSHIP_ERROR);
  }

  const signal = AbortSignal.timeout(OWNERSHIP_TIMEOUT_MS);
  try {
    const user = userSchema.parse(await githubUserGet("/user", request.token, signal));
    let seen = 0;
    for (let page = 1; page <= MAX_INSTALLATION_PAGES; page += 1) {
      const result = await userInstallationsPage(page, request.token, signal);
      const installation = result.installations.find((item) => item.id === request.installationId);
      if (installation) {
        const failure = await installationOwnershipFailure(
          installation,
          { appId, user },
          request.token,
          signal,
        );
        if (failure) throw ownershipError(failure);
        return;
      }
      seen += result.installations.length;
      if (seen >= result.total_count || result.installations.length < INSTALLATIONS_PER_PAGE) {
        break;
      }
    }
    throw ownershipError("installation_not_visible");
  } catch (error) {
    // Rebuild the error so no upstream message or token-bearing detail survives.
    throw ownershipError(failureReason(error, "authorization_failed"));
  }
}

/** An installation of this deployment's App that the OAuth user may link. */
export type GitHubOwnedInstallation = {
  installationId: number;
  targetName: string;
  targetType: "Organization" | "User";
};

/** The most installations a picker offers; the flow row stores at most this many. */
const MAX_OWNED_INSTALLATIONS = 100;

/**
 * Every installation of this deployment's App that the OAuth user could link:
 * the same per-installation rules as {@link verifyGitHubInstallationOwnership}
 * (this App, not suspended, a personal account the user is, or an organization
 * they actively own), applied to each installation `/user/installations`
 * returns. Installations that fail a rule are left out; a GitHub outage fails
 * the whole list rather than return a partial one. At most
 * {@link MAX_OWNED_INSTALLATIONS}, in GitHub's order.
 *
 * The list only offers choices. Linking one still runs the full ownership
 * check, with a fresh OAuth token, before anything is written.
 */
export async function listGitHubInstallationsUserCanLink(
  request: { token: string },
  input: EnvInput = process.env,
): Promise<GitHubOwnedInstallation[]> {
  const { appId } = resolveOAuthConfiguration(input);
  if (!tokenSchema.safeParse(request.token).success) {
    throw new GitHubConnectError("authorization_failed", OWNERSHIP_ERROR);
  }

  const signal = AbortSignal.timeout(OWNERSHIP_TIMEOUT_MS);
  try {
    const user = userSchema.parse(await githubUserGet("/user", request.token, signal));
    const owned: GitHubOwnedInstallation[] = [];
    let seen = 0;
    for (let page = 1; page <= MAX_INSTALLATION_PAGES; page += 1) {
      const result = await userInstallationsPage(page, request.token, signal);
      for (const installation of result.installations) {
        const failure = await installationOwnershipFailure(
          installation,
          { appId, user },
          request.token,
          signal,
        );
        if (failure === "github_unavailable") throw ownershipError(failure);
        if (failure) continue;
        owned.push({
          installationId: installation.id,
          targetName: installation.account.login,
          targetType: installation.account.type as GitHubOwnedInstallation["targetType"],
        });
        if (owned.length === MAX_OWNED_INSTALLATIONS) return owned;
      }
      seen += result.installations.length;
      if (seen >= result.total_count || result.installations.length < INSTALLATIONS_PER_PAGE) {
        break;
      }
    }
    return owned;
  } catch (error) {
    // Rebuild the error so no upstream message or token-bearing detail survives.
    throw ownershipError(failureReason(error, "authorization_failed"));
  }
}

async function userInstallationsPage(page: number, token: string, signal: AbortSignal) {
  // Construct every page on the fixed API origin. Never forward the user token
  // to a URL from a Link header or an installation response.
  return installationPageSchema.parse(
    await githubUserGet(
      `/user/installations?per_page=${INSTALLATIONS_PER_PAGE}&page=${page}`,
      token,
      signal,
    ),
  );
}

/**
 * Why the OAuth user may not link this installation, or null when they may:
 * it belongs to this App, is not suspended, and is either the user's own
 * personal account or an organization they actively own.
 */
async function installationOwnershipFailure(
  installation: z.infer<typeof installationSchema>,
  context: { appId: number; user: z.infer<typeof userSchema> },
  token: string,
  signal: AbortSignal,
): Promise<GitHubConnectFailureReason | null> {
  if (installation.app_id !== context.appId) return "wrong_app";
  if (installation.suspended_at !== null) return "installation_suspended";
  if (installation.target_type !== installation.account.type) return "unsupported_account";
  const account = installation.account;
  if (account.type === "User") {
    return account.id === context.user.id ? null : "not_account_owner";
  }
  if (account.type !== "Organization") return "unsupported_account";
  // GET /user/installations also includes installations accessible to
  // repository readers. Only an active organization owner may delegate
  // installation-wide access to a Wallie workspace.
  let membership: z.infer<typeof membershipSchema>;
  try {
    membership = membershipSchema.parse(
      await githubUserGet(
        `/user/memberships/orgs/${encodeURIComponent(account.login)}`,
        token,
        signal,
      ),
    );
  } catch (error) {
    // GitHub answers non-members with 403/404 and members with a
    // non-admin role or pending state, which the schema rejects.
    return failureReason(error, "not_org_admin");
  }
  if (membership.organization.id !== account.id || membership.user.id !== context.user.id) {
    return "not_org_admin";
  }
  return null;
}

function ownershipError(reason: GitHubConnectFailureReason) {
  return new GitHubConnectError(reason, OWNERSHIP_ERROR);
}

/** GitHub returned a non-success status. Carries only whether a later try may succeed. */
class GitHubResponseError extends Error {
  constructor(readonly unavailable: boolean) {
    super("GitHub request failed.");
  }
}

function failureReason(
  error: unknown,
  fallback: GitHubConnectFailureReason,
): GitHubConnectFailureReason {
  if (error instanceof GitHubResponseError) {
    return error.unavailable ? "github_unavailable" : fallback;
  }
  return githubConnectFailureReason(error, fallback);
}

function resolveOAuthConfiguration(input: EnvInput) {
  try {
    const env = parseServerEnv(input);
    const appId = Number(env.GITHUB_APP_ID);
    const clientId = env.GITHUB_APP_CLIENT_ID?.trim();
    const clientSecret = env.GITHUB_APP_CLIENT_SECRET?.trim();
    if (!githubIdSchema.safeParse(appId).success || !clientId || !clientSecret) {
      throw new Error(CONFIGURATION_ERROR);
    }
    return {
      appId,
      callbackUrl: buildAppUrl("/api/github/callback", input).toString(),
      clientId,
      clientSecret,
    };
  } catch {
    throw new Error(CONFIGURATION_ERROR);
  }
}

async function githubUserGet(path: string, token: string, signal: AbortSignal): Promise<unknown> {
  return fetchGitHubJson(`https://api.github.com${path}`, {
    method: "GET",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "Wallie",
      "X-GitHub-Api-Version": "2026-03-10",
    },
    signal,
  });
}

async function fetchGitHubJson(url: string, init: RequestInit): Promise<unknown> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store", redirect: "error", signal });
  } catch {
    // Timeouts and network failures. The thrown error may echo request details.
    throw new GitHubConnectError("github_unavailable");
  }
  if (!response.ok) {
    throw new GitHubResponseError(
      response.status >= 500 || errorCodeFromStatus(response) === "github_rate_limited",
    );
  }
  return response.json();
}

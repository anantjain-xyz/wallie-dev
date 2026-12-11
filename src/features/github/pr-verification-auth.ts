import "server-only";

import { z } from "zod";

import { resolveGitHubAppConfig } from "./config";

const installationSchema = z.object({
  id: z.number().int().positive().safe(),
  suspended_at: z.string().nullable(),
  permissions: z.record(z.string()),
  app_slug: z.string().min(1).max(200).nullish(),
});

const READ_PERMISSIONS = [
  "contents",
  "pull_requests",
  "checks",
  "statuses",
  "administration",
  "actions",
  "metadata",
] as const;

export class PrVerificationAuthError extends Error {
  constructor(
    readonly code:
      | "github_app_config_unavailable"
      | "github_installation_unavailable"
      | "github_permission_missing"
      | "github_rate_limited"
      | "github_auth_unavailable",
  ) {
    super("GitHub verification access could not be confirmed.");
  }
}

type MintInput = {
  installationId: number;
  repositoryNumericId: number;
  signal: AbortSignal;
  environment?: Record<string, string | undefined>;
};

/**
 * Mint a read-only credential for exactly the pinned numeric repository. The
 * App's slug comes back with it so collectors can tell Wallie's own comments
 * from a reviewer's.
 */
export async function mintPrVerificationToken(input: MintInput) {
  return mintRepositoryToken(input, "read");
}

/**
 * Mint the credential for replying to and resolving review threads: pull
 * requests write and contents read, for exactly the pinned repository. An
 * installation without pull-request write fails with
 * `github_permission_missing` before any token is minted.
 */
export async function mintReviewThreadWriteToken(input: MintInput) {
  return mintRepositoryToken(input, "review_thread_write");
}

/**
 * Mint the credential for reading deployments and comparing the commits they
 * shipped: Contents and Deployments read (and Metadata), each only when the
 * installation grants it, for exactly the pinned repository. Fails with
 * `github_permission_missing` when the installation grants neither.
 */
export async function mintDeploymentReadToken(input: MintInput) {
  return mintRepositoryToken(input, "deployment_read");
}

export type RepositoryCredential = {
  token: string;
  installationPermissions: Record<string, string>;
  /** The App's slug; absent when GitHub did not report it. */
  appSlug?: string | null;
};

async function mintRepositoryToken(
  input: MintInput,
  purpose: "read" | "review_thread_write" | "deployment_read",
): Promise<RepositoryCredential> {
  if (
    !Number.isSafeInteger(input.installationId) ||
    input.installationId <= 0 ||
    !Number.isSafeInteger(input.repositoryNumericId) ||
    input.repositoryNumericId <= 0
  )
    throw new Error("Invalid GitHub verification identity.");
  input.signal.throwIfAborted();
  const { App } = await import("@octokit/app");
  let config: ReturnType<typeof resolveGitHubAppConfig>;
  try {
    config = resolveGitHubAppConfig(input.environment);
  } catch {
    throw new PrVerificationAuthError("github_app_config_unavailable");
  }
  const app = new App(config);
  const request = { signal: input.signal, timeout: 10_000, redirect: "manual" as const };
  const safeRequest = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      const failure = error as {
        status?: number;
        response?: { headers?: Record<string, string | number | undefined> };
      };
      const status = failure.status;
      const headers = failure.response?.headers;
      throw new PrVerificationAuthError(
        status === 429 ||
          (status === 403 &&
            (String(headers?.["x-ratelimit-remaining"]) === "0" ||
              headers?.["retry-after"] !== undefined))
          ? "github_rate_limited"
          : status === 401 || status === 404
            ? "github_installation_unavailable"
            : status === 403
              ? "github_permission_missing"
              : "github_auth_unavailable",
      );
    }
  };
  const { data } = await safeRequest(() =>
    app.octokit.request("GET /app/installations/{installation_id}", {
      installation_id: input.installationId,
      request,
    }),
  );
  const installation = installationSchema.parse(data);
  if (installation.id !== input.installationId || installation.suspended_at !== null)
    throw new PrVerificationAuthError("github_installation_unavailable");
  const permissions: Partial<
    Record<(typeof READ_PERMISSIONS)[number] | "deployments", "read" | "write">
  > = {};
  const readable = (name: string) =>
    ["read", "write", "admin"].includes(installation.permissions[name] ?? "");
  if (purpose === "deployment_read") {
    for (const name of ["contents", "deployments", "metadata"] as const) {
      if (readable(name)) permissions[name] = "read";
    }
    if (!permissions.contents && !permissions.deployments)
      throw new PrVerificationAuthError("github_permission_missing");
  } else if (purpose === "review_thread_write") {
    if (!["write", "admin"].includes(installation.permissions.pull_requests ?? ""))
      throw new PrVerificationAuthError("github_permission_missing");
    permissions.pull_requests = "write";
    if (["read", "write", "admin"].includes(installation.permissions.contents ?? ""))
      permissions.contents = "read";
  } else {
    for (const name of READ_PERMISSIONS) {
      if (["read", "write", "admin"].includes(installation.permissions[name]))
        permissions[name] = "read";
    }
  }
  // Missing permissions remain absent and are reported by the collector. Never
  // request a larger grant or fall back to an installation-wide credential.
  const response = await safeRequest(() =>
    app.octokit.request("POST /app/installations/{installation_id}/access_tokens", {
      installation_id: input.installationId,
      repository_ids: [input.repositoryNumericId],
      permissions,
      request,
    }),
  );
  input.signal.throwIfAborted();
  const token = z.string().min(1).parse(response.data.token);
  return {
    token,
    installationPermissions: installation.permissions,
    appSlug: installation.app_slug ?? null,
  };
}

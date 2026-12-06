import "server-only";

import { resolveGitHubAppConfig } from "./config";

export async function mintSandboxRepositoryToken(input: {
  installationId: number;
  repositoryFullName: string;
  repositoryId?: number;
  signal?: AbortSignal;
  /** Execution is reserved for trusted publication. */
  purpose:
    | "checkout"
    | "execution"
    | "capability-check"
    | "read-context"
    | "benchmark-checkout"
    | "pull-request-read";
}): Promise<string> {
  const [owner, repository, extra] = input.repositoryFullName.split("/");
  if (!owner || !repository || extra !== undefined || /\s/.test(input.repositoryFullName)) {
    throw new Error("A sandbox token requires one owner/repository name.");
  }
  if (
    (["read-context", "benchmark-checkout", "pull-request-read"].includes(input.purpose) &&
      input.repositoryId === undefined) ||
    (input.repositoryId !== undefined &&
      (!Number.isSafeInteger(input.repositoryId) || input.repositoryId <= 0))
  )
    throw new Error("A sandbox token requires a valid numeric repository identity.");

  // The worker runs through tsx's CommonJS loader; Octokit only exports an ESM entry.
  const { App } = await import("@octokit/app");
  input.signal?.throwIfAborted();
  const app = new App(resolveGitHubAppConfig());
  const { data, status } = await app.octokit.request(
    "POST /app/installations/{installation_id}/access_tokens",
    {
      installation_id: input.installationId,
      ...(input.repositoryId === undefined
        ? { repositories: [repository] }
        : { repository_ids: [input.repositoryId] }),
      permissions:
        input.purpose === "execution"
          ? { contents: "write", pull_requests: "write" }
          : input.purpose === "pull-request-read"
            ? { contents: "read", pull_requests: "read" }
            : { contents: "read" },
      // workerd throws on `redirect: "error"` before sending anything. Take the
      // redirect response unfollowed instead and refuse it below.
      ...(input.signal ? { request: { signal: input.signal, redirect: "manual" } } : {}),
    },
  );
  // Octokit treats an unfollowed redirect as success and parses its body, so
  // a 3xx must never supply the token.
  if (status >= 300 || typeof data.token !== "string" || !data.token)
    throw new Error("GitHub did not issue a sandbox repository token.");
  return data.token;
}

import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
vi.mock("@octokit/app", () => ({
  App: vi.fn(function MockApp() {
    return { octokit: { request } };
  }),
}));
vi.mock("./config", () => ({ resolveGitHubAppConfig: () => ({}) }));

import { mintSandboxRepositoryToken } from "./sandbox-token";

beforeEach(() => {
  request.mockReset().mockResolvedValue({ data: { token: "repository-scoped-token" } });
});

describe("sandbox repository tokens", () => {
  it("limits execution to the chosen repository's code and pull requests", async () => {
    const token = await mintSandboxRepositoryToken({
      installationId: 123,
      repositoryFullName: "acme/selected-repo",
      purpose: "execution",
    });

    expect(token).toBe("repository-scoped-token");
    expect(request).toHaveBeenCalledWith(
      "POST /app/installations/{installation_id}/access_tokens",
      {
        installation_id: 123,
        repositories: ["selected-repo"],
        permissions: { contents: "write", pull_requests: "write" },
      },
    );
  });

  it("gives capability checks read-only repository access", async () => {
    await mintSandboxRepositoryToken({
      installationId: 123,
      repositoryFullName: "acme/probe-repo",
      purpose: "capability-check",
    });

    expect(request).toHaveBeenCalledWith(
      "POST /app/installations/{installation_id}/access_tokens",
      {
        installation_id: 123,
        repositories: ["probe-repo"],
        permissions: { contents: "read" },
      },
    );
  });

  it("reauthorizes a frozen numeric repository for read-only pull request recovery", async () => {
    const input = {
      installationId: 123,
      repositoryFullName: "acme/definitions",
      purpose: "pull-request-read" as const,
    };
    await expect(mintSandboxRepositoryToken(input)).rejects.toThrow("numeric repository identity");
    await mintSandboxRepositoryToken({ ...input, repositoryId: 777 });
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "POST /app/installations/{installation_id}/access_tokens",
      {
        installation_id: 123,
        repository_ids: [777],
        permissions: { contents: "read", pull_requests: "read" },
      },
    );
  });

  it.each(["read-context", "benchmark-checkout"] as const)(
    "limits %s to a numeric repository and contents read permission",
    async (purpose) => {
      await mintSandboxRepositoryToken({
        installationId: 123,
        repositoryFullName: "acme/docs",
        repositoryId: 777,
        purpose,
      });
      expect(request).toHaveBeenCalledExactlyOnceWith(
        "POST /app/installations/{installation_id}/access_tokens",
        { installation_id: 123, repository_ids: [777], permissions: { contents: "read" } },
      );
      request.mockClear();
      await expect(
        mintSandboxRepositoryToken({
          installationId: 123,
          repositoryFullName: "acme/docs",
          purpose,
        }),
      ).rejects.toThrow("numeric repository identity");
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, 777])(
    "gives agent checkout read-only access without pull-request permissions (repository id: %j)",
    async (repositoryId) => {
      const token = await mintSandboxRepositoryToken({
        installationId: 123,
        repositoryFullName: "acme/selected-repo",
        ...(repositoryId !== undefined ? { repositoryId } : {}),
        purpose: "checkout",
      });

      expect(token).toBe("repository-scoped-token");
      expect(request).toHaveBeenCalledExactlyOnceWith(
        "POST /app/installations/{installation_id}/access_tokens",
        {
          installation_id: 123,
          ...(repositoryId !== undefined
            ? { repository_ids: [repositoryId] }
            : { repositories: ["selected-repo"] }),
          permissions: { contents: "read" },
        },
      );
    },
  );

  it("pins delivery access to the numeric repository identity across renames", async () => {
    await mintSandboxRepositoryToken({
      installationId: 123,
      repositoryFullName: "acme/renamed",
      repositoryId: 777,
      purpose: "execution",
    });
    expect(request).toHaveBeenCalledWith(
      "POST /app/installations/{installation_id}/access_tokens",
      {
        installation_id: 123,
        repository_ids: [777],
        permissions: { contents: "write", pull_requests: "write" },
      },
    );
  });

  it("asks for redirects unfollowed, in the only refusal mode workerd accepts", async () => {
    const { signal } = new AbortController();
    await mintSandboxRepositoryToken({
      installationId: 123,
      repositoryFullName: "acme/app",
      repositoryId: 777,
      purpose: "execution",
      signal,
    });
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "POST /app/installations/{installation_id}/access_tokens",
      {
        installation_id: 123,
        repository_ids: [777],
        permissions: { contents: "write", pull_requests: "write" },
        request: { signal, redirect: "manual" },
      },
    );
  });

  it.each([
    ["an unfollowed redirect", { status: 302, data: { token: "redirected-token" } }],
    ["a response without a token", { status: 201, data: {} }],
    ["an empty token", { status: 201, data: { token: "" } }],
  ])("refuses %s instead of returning a token", async (_, response) => {
    request.mockResolvedValue(response);
    await expect(
      mintSandboxRepositoryToken({
        installationId: 123,
        repositoryFullName: "acme/app",
        purpose: "execution",
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("GitHub did not issue a sandbox repository token.");
  });

  it.each([0, -1, NaN, Infinity, 1.5])(
    "rejects numeric repository identity %j without issuing a token",
    async (repositoryId) => {
      await expect(
        mintSandboxRepositoryToken({
          installationId: 123,
          repositoryFullName: "acme/app",
          repositoryId,
          purpose: "execution",
        }),
      ).rejects.toThrow("numeric repository identity");
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each(["", "acme", "acme/", "/repo", "acme/repo/other", "acme/re po"])(
    "rejects invalid repository identity %j without minting a broader token",
    async (repositoryFullName) => {
      await expect(
        mintSandboxRepositoryToken({
          installationId: 123,
          repositoryFullName,
          purpose: "execution",
        }),
      ).rejects.toThrow("requires one owner/repository");
      expect(request).not.toHaveBeenCalled();
    },
  );
});

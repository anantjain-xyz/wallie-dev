import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mintSandboxRepositoryToken } from "@/features/github/sandbox-token";
import { createGitHubResourceReader } from "@/lib/factory-context/github-source";
import { pinPendingFactoryWorkflowRepositoryBases } from "@/lib/factory-workflows/branch-repository-bases";
import { materializeFactoryRepositoryContext } from "@/lib/pipeline/repository-context";

const requests: Request[] = [];

/**
 * Build a real Request, as the runtime's fetch does, so workerd validates its
 * options. workerd adds no User-Agent, and GitHub refuses a request without one.
 */
function stubGitHub(respond: (request: Request) => Response | Promise<Response>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init);
      requests.push(request);
      return request.headers.get("User-Agent")
        ? respond(request)
        : new Response("Request forbidden by administrative rules.", { status: 403 });
    }),
  );
}

beforeEach(() => {
  requests.length = 0;
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  for (const [key, value] of Object.entries({
    GITHUB_APP_ID: "123",
    GITHUB_APP_PRIVATE_KEY: pem,
    NEXT_PUBLIC_APP_URL: "https://example.test",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic",
    SUPABASE_SECRET_KEY: "synthetic-service-key",
    WALLIE_ENCRYPTION_KEY: "a".repeat(64),
    WALLIE_DEPLOY_ENV: "development",
  }))
    vi.stubEnv(key, value);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("signs a GitHub App JWT with GitHub's PKCS#1 key format and mints a repository-scoped token in workerd", async () => {
  stubGitHub(async (request) => {
    expect(new URL(request.url).pathname).toBe("/app/installations/456/access_tokens");
    expect(request.headers.get("Authorization")).toMatch(/^bearer [^.]+\.[^.]+\.[^.]+$/i);
    expect(await request.json()).toEqual({
      repository_ids: [789],
      permissions: { contents: "write", pull_requests: "write" },
    });
    return Response.json(
      { token: "synthetic-repository-token", expires_at: "2099-01-01T00:00:00Z" },
      { status: 201 },
    );
  });
  expect(
    await mintSandboxRepositoryToken({
      installationId: 456,
      repositoryId: 789,
      repositoryFullName: "example/repo",
      purpose: "execution",
    }),
  ).toBe("synthetic-repository-token");
  expect(requests).toHaveLength(1);
});

// Checkpoint publication always mints under a deadline signal. workerd rejects
// `redirect: "error"` while building the request, which failed every code
// publication before any GitHub call was made.
it("mints a publication token under an abort signal with a redirect mode workerd accepts", async () => {
  stubGitHub(() =>
    Response.json(
      { token: "synthetic-repository-token", expires_at: "2099-01-01T00:00:00Z" },
      { status: 201 },
    ),
  );
  expect(
    await mintSandboxRepositoryToken({
      installationId: 456,
      repositoryId: 789,
      repositoryFullName: "example/repo",
      purpose: "execution",
      signal: new AbortController().signal,
    }),
  ).toBe("synthetic-repository-token");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.redirect).toBe("manual");
});

it("refuses a redirected token response in workerd without following it", async () => {
  stubGitHub(
    () =>
      new Response(JSON.stringify({ token: "redirected-token" }), {
        status: 302,
        headers: {
          "Content-Type": "application/json",
          Location: "https://example.test/app/installations/456/access_tokens",
        },
      }),
  );
  await expect(
    mintSandboxRepositoryToken({
      installationId: 456,
      repositoryId: 789,
      repositoryFullName: "example/repo",
      purpose: "execution",
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("GitHub did not issue a sandbox repository token.");
  expect(requests).toHaveLength(1);
});

// The callers below mint a token and then read GitHub directly. Each read used
// `redirect: "error"`, so under workerd it threw before reaching GitHub.
const sha = "a".repeat(40);
const isTokenRequest = (request: Request) =>
  new URL(request.url).pathname === "/app/installations/456/access_tokens";
const issuedToken = () =>
  Response.json(
    { token: "synthetic-repository-token", expires_at: "2099-01-01T00:00:00Z" },
    { status: 201 },
  );
const redirected = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 302,
    headers: { "Content-Type": "application/json", Location: "https://example.test/elsewhere" },
  });
const reads = () => requests.filter((request) => !isTokenRequest(request));

function readContext(commit: () => Response) {
  stubGitHub((request) => (isTokenRequest(request) ? issuedToken() : commit()));
  const query = {
    select: () => query,
    eq: () => query,
    abortSignal: () => query,
    maybeSingle: async () => ({
      data: {
        repo_id: 789,
        full_name: "example/docs",
        github_installations: { installation_id: 456 },
      },
      error: null,
    }),
  };
  const exec = vi.fn(async () => ({
    output: async () => ({ stdout: "/tmp/wallie-read-context.abcd1234/files\n", stderr: "" }),
    exitCode: Promise.resolve(0),
  }));
  const snapshots = materializeFactoryRepositoryContext({
    admin: { from: () => query } as never,
    factoryId: "factory-1",
    repositoryIds: ["context-1"],
    sandbox: { exec } as never,
    signal: new AbortController().signal,
    workspaceId: "workspace-1",
  });
  return { exec, snapshots };
}

it("resolves a factory read-context commit in workerd", async () => {
  const { exec, snapshots } = readContext(() => Response.json({ sha }));
  expect(await snapshots).toEqual([
    {
      repositoryId: "context-1",
      upstreamRepositoryId: 789,
      fullName: "example/docs",
      commitSha: sha,
      snapshotPath: "/tmp/wallie-read-context.abcd1234/files",
    },
  ]);
  expect(reads().map(({ url, redirect }) => ({ url, redirect }))).toEqual([
    { url: "https://api.github.com/repositories/789/commits/HEAD", redirect: "manual" },
  ]);
  expect(reads()[0]?.headers.get("Authorization")).toBe("Bearer synthetic-repository-token");
  expect(exec).toHaveBeenCalledOnce();
});

it("refuses a redirected read-context commit in workerd before fetching the repository", async () => {
  const { exec, snapshots } = readContext(() => redirected({ sha }));
  await expect(snapshots).rejects.toThrow("A factory read-context repository is unavailable.");
  expect(reads()).toHaveLength(1);
  expect(exec).not.toHaveBeenCalled();
});

function pinBranchBase(repository: () => Response) {
  stubGitHub((request) => {
    if (isTokenRequest(request)) return issuedToken();
    return new URL(request.url).pathname === "/repos/example/repo"
      ? repository()
      : Response.json({ name: "main", commit: { sha } });
  });
  const pinned: unknown[] = [];
  const admin = {
    rpc: (name: string, args?: unknown) => ({
      abortSignal: async () => {
        if (name === "pin_factory_workflow_branch_repository_base") {
          pinned.push(args);
          return { error: null };
        }
        return {
          data: [
            {
              base_branch: "main",
              factory_id: "factory-1",
              generation: 3,
              group_id: "group-1",
              installation_id: "installation-1",
              installation_numeric_id: 456,
              repository_full_name: "example/repo",
              repository_id: "repository-1",
              repository_numeric_id: 789,
              requires_observation: true,
              root_session_id: "session-1",
              workspace_id: "workspace-1",
            },
          ],
          error: null,
        };
      },
    }),
  };
  return { pinned, run: pinPendingFactoryWorkflowRepositoryBases(admin as never) };
}

it("observes and pins a workflow branch base in workerd", async () => {
  const { pinned, run } = pinBranchBase(() =>
    Response.json({ id: 789, full_name: "example/repo", default_branch: "main" }),
  );
  await run;
  expect(reads().map(({ url, redirect }) => ({ url, redirect }))).toEqual([
    { url: "https://api.github.com/repos/example/repo", redirect: "manual" },
    { url: "https://api.github.com/repos/example/repo/branches/main", redirect: "manual" },
  ]);
  expect(pinned).toEqual([expect.objectContaining({ p_observed_sha: sha })]);
});

it("does not pin a workflow branch base from a redirected repository in workerd", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { pinned, run } = pinBranchBase(() =>
    redirected({ id: 789, full_name: "example/repo", default_branch: "main" }),
  );
  await run;
  expect(reads()).toHaveLength(1);
  expect(pinned).toEqual([]);
  expect(warn).toHaveBeenCalledOnce();
  warn.mockRestore();
});

const readHead = async (signal = new AbortController().signal) => {
  const read = await createGitHubResourceReader(
    { installationId: 456, repositoryId: 789, repositoryFullName: "example/repo" },
    signal,
  );
  return new TextDecoder().decode(await read("commits/HEAD", 64, "application/vnd.github.sha"));
};

it("reads a bounded GitHub context resource in workerd", async () => {
  stubGitHub((request) => (isTokenRequest(request) ? issuedToken() : new Response(sha)));
  expect(await readHead()).toBe(sha);
  expect(reads().map(({ url, redirect }) => ({ url, redirect }))).toEqual([
    { url: "https://api.github.com/repositories/789/commits/HEAD", redirect: "manual" },
  ]);
});

it("refuses a redirected GitHub context resource in workerd without reading it", async () => {
  stubGitHub((request) => (isTokenRequest(request) ? issuedToken() : redirected(sha)));
  await expect(readHead()).rejects.toThrow("The request was redirected.");
  expect(reads()).toHaveLength(1);
});

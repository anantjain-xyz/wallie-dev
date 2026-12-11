import { describe, expect, it, vi } from "vitest";

import {
  githubCompareCommits,
  githubDeploymentOutcome,
  ingestGitHubDeploymentStatus,
  normalizeGitHubEnvironment,
  type GitHubDeploymentStatus,
} from "./github-ingest";

const head = "b".repeat(40);
const previous = "a".repeat(40);
const ids = {
  workspaceId: "6a6f0f2e-1e7b-4d4e-9d8e-000000000001",
  factoryId: "6a6f0f2e-1e7b-4d4e-9d8e-000000000002",
  repositoryId: "6a6f0f2e-1e7b-4d4e-9d8e-000000000003",
  sourceId: "6a6f0f2e-1e7b-4d4e-9d8e-000000000004",
  deploymentId: "6a6f0f2e-1e7b-4d4e-9d8e-000000000005",
  observationId: "6a6f0f2e-1e7b-4d4e-9d8e-000000000006",
};
const status: GitHubDeploymentStatus = {
  installationId: 11,
  githubRepositoryId: 22,
  repositoryFullName: "acme/app",
  deploymentId: 33,
  statusId: 44,
  environment: "production",
  outcome: "succeeded",
  sha: head,
  occurredAt: "2026-12-01T10:00:00Z",
};

function receipt(overrides: Record<string, unknown> = {}) {
  return {
    ...ids,
    disposition: "recorded",
    outcome: "succeeded",
    previousSourceSha: previous,
    ...overrides,
  };
}

function fakeAdmin(results: unknown[], recordError: unknown = null) {
  const calls: { name: string; args: unknown }[] = [];
  const rpc = vi.fn((name: string, args: unknown) => {
    calls.push({ name, args });
    return {
      abortSignal: async () =>
        name === "ingest_factory_github_deployment_status"
          ? { data: results, error: null }
          : { data: 1, error: recordError },
    };
  });
  return { admin: { rpc } as never, calls };
}

describe("GitHub deployment status mapping", () => {
  it.each([
    ["success", "succeeded"],
    ["failure", "failed"],
    ["error", "failed"],
    ["pending", "pending"],
    ["queued", "pending"],
    ["in_progress", "pending"],
    ["inactive", null],
    ["something-new", null],
  ])("maps %s to %s", (state, outcome) => {
    expect(githubDeploymentOutcome(state)).toBe(outcome);
  });

  it.each([
    ["Production", "production"],
    ["  production ", "production"],
    ["Preview – wallie-dev", "preview-wallie-dev"],
    ["staging.eu/1", "staging.eu-1"],
    ["--Prod", "prod"],
    ["–", null],
    ["x".repeat(80), "x".repeat(64)],
  ])("normalizes environment %j to %j", (name, slug) => {
    expect(normalizeGitHubEnvironment(name)).toBe(slug);
  });
});

describe("ingestGitHubDeploymentStatus", () => {
  it("records the status and credits the merges between the previous deployment and this one", async () => {
    const { admin, calls } = fakeAdmin([receipt()]);
    const compareCommits = vi.fn().mockResolvedValue(["c".repeat(40), head, "c".repeat(40)]);
    const [result] = await ingestGitHubDeploymentStatus(status, { admin, compareCommits });

    expect(calls[0]).toEqual({
      name: "ingest_factory_github_deployment_status",
      args: {
        p_installation_id: 11,
        p_github_repository_id: 22,
        p_deployment_id: 33,
        p_status_id: 44,
        p_environment: "production",
        p_outcome: "succeeded",
        p_source_sha: head,
        p_occurred_at: "2026-12-01T10:00:00Z",
      },
    });
    expect(compareCommits).toHaveBeenCalledExactlyOnceWith(
      { base: previous, head },
      expect.any(AbortSignal),
    );
    expect(calls[1]).toEqual({
      name: "record_factory_deployment_included_commits",
      args: { p_observation_id: ids.observationId, p_shas: ["c".repeat(40), head] },
    });
    expect(result).toMatchObject({ disposition: "recorded", includedCommits: 2 });
  });

  it.each([
    ["the compare fails", vi.fn().mockRejectedValue(new Error("GitHub unavailable"))],
    ["the range is not forward", vi.fn().mockResolvedValue(null)],
  ])("falls back to exact-commit linking when %s", async (_, compareCommits) => {
    const { admin, calls } = fakeAdmin([receipt()]);
    const [result] = await ingestGitHubDeploymentStatus(status, { admin, compareCommits });
    expect(calls.map((call) => call.name)).toEqual(["ingest_factory_github_deployment_status"]);
    expect(result).toMatchObject({ disposition: "recorded", includedCommits: null });
  });

  it("does not compare without a previous deployment, for the same commit, or for a failure", async () => {
    const compareCommits = vi.fn();
    for (const overrides of [
      { previousSourceSha: null },
      { previousSourceSha: head },
      { outcome: "failed", previousSourceSha: null },
      { disposition: "stale", observationId: null, outcome: null, previousSourceSha: null },
    ]) {
      const { admin, calls } = fakeAdmin([receipt(overrides)]);
      await ingestGitHubDeploymentStatus(status, { admin, compareCommits });
      expect(calls).toHaveLength(1);
    }
    expect(compareCommits).not.toHaveBeenCalled();
  });

  it("compares once for several factories that share the repository", async () => {
    const other = { ...receipt(), observationId: "6a6f0f2e-1e7b-4d4e-9d8e-000000000007" };
    const { admin, calls } = fakeAdmin([receipt(), other]);
    const compareCommits = vi.fn().mockResolvedValue(["c".repeat(40)]);
    const results = await ingestGitHubDeploymentStatus(status, { admin, compareCommits });
    expect(compareCommits).toHaveBeenCalledTimes(1);
    expect(
      calls.filter((call) => call.name === "record_factory_deployment_included_commits"),
    ).toHaveLength(2);
    expect(results.map((result) => result.includedCommits)).toEqual([1, 1]);
  });

  it("shares one deadline across comparisons for factories with different previous deployments", async () => {
    const other = {
      ...receipt(),
      observationId: "6a6f0f2e-1e7b-4d4e-9d8e-000000000007",
      previousSourceSha: "d".repeat(40),
    };
    const { admin } = fakeAdmin([receipt(), other]);
    const compareCommits = vi.fn().mockResolvedValue(["c".repeat(40)]);
    await ingestGitHubDeploymentStatus(status, { admin, compareCommits });
    expect(compareCommits).toHaveBeenCalledTimes(2);
    const [[, first], [, second]] = compareCommits.mock.calls;
    expect(first).toBeInstanceOf(AbortSignal);
    expect(first).toBe(second);
  });

  it("stops enriching without failing once the delivery runs out of time", async () => {
    const other = {
      ...receipt(),
      observationId: "6a6f0f2e-1e7b-4d4e-9d8e-000000000007",
      previousSourceSha: "d".repeat(40),
    };
    const { admin, calls } = fakeAdmin([receipt(), other]);
    const delivery = new AbortController();
    // The first comparison uses up the delivery's time.
    const compareCommits = vi.fn().mockImplementation(async () => {
      delivery.abort();
      return ["c".repeat(40)];
    });
    const results = await ingestGitHubDeploymentStatus(status, {
      admin,
      compareCommits,
      signal: delivery.signal,
    });
    expect(compareCommits).toHaveBeenCalledTimes(1);
    expect(calls.map((call) => call.name)).toEqual(["ingest_factory_github_deployment_status"]);
    expect(results.map((result) => result.includedCommits)).toEqual([null, null]);
  });

  it("treats a write cut off by the delivery deadline as unenriched, not a failure", async () => {
    const delivery = new AbortController();
    const rpc = vi.fn((name: string) => ({
      abortSignal: async () => {
        if (name === "ingest_factory_github_deployment_status")
          return { data: [receipt()], error: null };
        delivery.abort();
        return { data: null, error: { message: "AbortError: The operation was aborted." } };
      },
    }));
    const [result] = await ingestGitHubDeploymentStatus(status, {
      admin: { rpc } as never,
      compareCommits: vi.fn().mockResolvedValue(["c".repeat(40)]),
      signal: delivery.signal,
    });
    expect(result).toMatchObject({ disposition: "recorded", includedCommits: null });
  });

  it("ignores untracked environments without a database call", async () => {
    const { admin, calls } = fakeAdmin([]);
    expect(
      await ingestGitHubDeploymentStatus({ ...status, environment: "preview" }, { admin }),
    ).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("fails loudly when the receipt cannot be recorded", async () => {
    const { admin } = fakeAdmin([receipt()], { code: "P0002" });
    await expect(
      ingestGitHubDeploymentStatus(status, {
        admin,
        compareCommits: vi.fn().mockResolvedValue(["c".repeat(40)]),
      }),
    ).rejects.toThrow("Could not record the commits a GitHub deployment shipped.");
  });
});

describe("githubCompareCommits", () => {
  function page(status: string, shas: string[], total = shas.length) {
    return Response.json({
      status,
      total_commits: total,
      commits: shas.map((sha) => ({ sha })),
    });
  }

  it("lists a forward range across pages with a repository-scoped token", async () => {
    const first = Array.from({ length: 100 }, (_, i) => i.toString(16).padStart(40, "0"));
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(page("ahead", first, 101))
      .mockResolvedValueOnce(page("ahead", [head], 101));
    const compare = githubCompareCommits({ token: "t", repositoryFullName: "acme/app", fetch });
    expect(await compare({ base: previous, head })).toEqual([...first, head]);
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(
      `https://api.github.com/repos/acme/app/compare/${previous}...${head}?per_page=100&page=1`,
    );
    expect(init?.headers).toMatchObject({ authorization: "Bearer t" });
  });

  it.each(["behind", "diverged"])("refuses a %s range", async (state) => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(page(state, [head]));
    const compare = githubCompareCommits({ token: "t", repositoryFullName: "acme/app", fetch });
    expect(await compare({ base: previous, head })).toBeNull();
  });

  it("returns null when GitHub refuses and never requests an invalid range", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response("{}", { status: 404 }));
    const compare = githubCompareCommits({ token: "t", repositoryFullName: "acme/app", fetch });
    expect(await compare({ base: previous, head })).toBeNull();
    expect(await compare({ base: "main", head })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

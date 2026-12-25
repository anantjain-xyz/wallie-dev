import { describe, expect, it, vi } from "vitest";

import {
  markRepositoryOnboardingReady,
  startRepositoryOnboarding,
} from "@/lib/repo-onboarding/server";
import {
  DEFAULT_WALLIE_SKILLS,
  RETIRED_WALLIE_SKILL_FILES,
  WALLIE_AGENTS_INSTRUCTIONS,
  WALLIE_AGENTS_INSTRUCTIONS_PATH,
  WALLIE_SKILL_VERSION,
  wallieSkillManifestHash,
} from "@/lib/repo-onboarding/skills";
import { WorkspaceDeletingError } from "@/lib/workspaces/resource-operations";

function buildAdmin(input: {
  onboardingRow: Record<string, unknown> | null;
  repository?: Record<string, unknown>;
  writeError?: { code: string; message: string };
}) {
  /** Saved setup results, without the branch reservations that precede them. */
  const upserts: unknown[] = [];
  const reservations: unknown[] = [];
  const record = (values: Record<string, unknown>) =>
    (values.setup_branch_name && !values.setup_pr_number ? reservations : upserts).push(values);
  const state = {
    onboardingRow: input.onboardingRow,
    deleting: false,
    writeError: input.writeError ?? null,
  };
  const repository = input.repository ?? {
    default_branch: "main",
    full_name: "acme/app",
    github_installation_id: "installation-row-1",
    id: "repo-1",
    is_archived: false,
    name: "app",
    repo_id: 555,
    workspace_id: "ws-1",
  };

  const admin = {
    rpc: vi.fn(async (name: string, snapshot: Record<string, unknown>) => {
      const row = state.onboardingRow;
      if (!row || row.setup_pr_number !== snapshot.source_pull_request_number)
        return { data: false, error: null };
      if (name === "begin_github_pull_request_observation") {
        if (
          row.setup_pr_state !== "merged" &&
          row.setup_pr_updated_at === snapshot.source_updated_at &&
          (row.setup_pr_state !== snapshot.source_pull_request_state ||
            row.setup_pr_observation_token)
        ) {
          row.setup_pr_observation_token = "setup-observation";
          return { data: "setup-observation", error: null };
        }
        return { data: null, error: null };
      }
      const observed = name === "finish_github_pull_request_observation";
      if (observed && row.setup_pr_observation_token !== snapshot.observation_token)
        return { data: false, error: null };
      if (
        !row.setup_pr_updated_at ||
        String(snapshot.source_updated_at) > String(row.setup_pr_updated_at) ||
        (observed && snapshot.source_updated_at === row.setup_pr_updated_at)
      ) {
        row.setup_pr_observation_token = null;
        row.setup_pr_state = snapshot.source_pull_request_state;
        row.setup_pr_updated_at = snapshot.source_updated_at;
        row.status =
          snapshot.source_pull_request_state === "closed"
            ? "error"
            : row.status === "conflict"
              ? "conflict"
              : snapshot.source_pull_request_state === "merged"
                ? "ready"
                : "pr_open";
      }
      return { data: true, error: null };
    }),
    from(table: string) {
      return {
        select() {
          const chain = {
            eq() {
              return chain;
            },
            maybeSingle: async () => {
              if (table === "github_repositories") {
                return { data: repository, error: null };
              }
              if (table === "github_installations") {
                return { data: { installation_id: 123 }, error: null };
              }
              if (table === "repository_onboarding_status") {
                return { data: state.onboardingRow, error: null };
              }
              if (table === "workspaces") {
                return {
                  data: { deletion_requested_at: state.deleting ? "2026-10-11T00:00:00Z" : null },
                  error: null,
                };
              }
              throw new Error(`unexpected select from ${table}`);
            },
          };
          return chain;
        },
        upsert(values: Record<string, unknown>, options?: { ignoreDuplicates?: boolean }) {
          const ignored = Boolean(options?.ignoreDuplicates && state.onboardingRow);
          if (!ignored) record(values);
          if (!state.writeError && !ignored) state.onboardingRow = { ...values };
          const result = async () => ({
            data: ignored ? null : values,
            error: state.writeError,
          });
          return { select: () => ({ maybeSingle: result, single: result }) };
        },
        update(values: Record<string, unknown>) {
          const filters: Record<string, unknown> = {};
          const chain = {
            eq(key: string, value: unknown) {
              filters[key] = value;
              return chain;
            },
            is(key: string, value: null) {
              filters[key] = value;
              return chain;
            },
            select: () => ({
              maybeSingle: async () => {
                if (state.writeError) return { data: null, error: state.writeError };
                const row = state.onboardingRow;
                if (
                  !row ||
                  ["setup_branch_name", "setup_pr_number"].some(
                    (key) => key in filters && (row[key] ?? null) !== filters[key],
                  )
                )
                  return { data: null, error: null };
                record(values);
                state.onboardingRow = { ...row, ...values };
                return { data: state.onboardingRow, error: null };
              },
            }),
          };
          return chain;
        },
      };
    },
  };

  return { admin, reservations, state, upserts };
}

const openSnapshot = {
  base: { repo: { id: 555 } },
  draft: false,
  html_url: "https://github.com/acme/app/pull/12",
  merged: false,
  number: 12,
  state: "open",
  updated_at: "2026-10-11T00:00:01Z",
};

function setupGitHub(
  input: {
    snapshot?: () => unknown;
    afterMutation?: (route: string) => void;
    afterBaseRead?: () => void;
    createdRefSha?: string;
    cleanupError?: Error;
    afterCleanupMutation?: (route: string) => void;
  } = {},
) {
  let createdBranch = "";
  return {
    request: vi.fn(async (route: string, params?: Record<string, unknown>) => {
      if (route === "GET /repos/{owner}/{repo}/contents/{path}") throw { status: 404 };
      if (route === "GET /repos/{owner}/{repo}/git/ref/{ref}")
        return {
          data: {
            object: {
              sha: params?.ref === "heads/main" ? "base" : (input.createdRefSha ?? "created"),
            },
          },
        };
      if (route === "DELETE /repos/{owner}/{repo}/git/refs/{ref}") {
        if (input.cleanupError) throw input.cleanupError;
        input.afterCleanupMutation?.(route);
        return { data: null };
      }
      if (route === "PATCH /repos/{owner}/{repo}/pulls/{pull_number}") {
        if (input.cleanupError) throw input.cleanupError;
        input.afterCleanupMutation?.(route);
        return { data: null };
      }
      if (route === "GET /repos/{owner}/{repo}/git/commits/{commit_sha}") {
        input.afterBaseRead?.();
        return { data: { tree: { sha: "base-tree" } } };
      }
      if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}")
        return {
          data: input.snapshot?.() ?? {
            ...openSnapshot,
            head: { ref: createdBranch, sha: "created" },
          },
        };
      if (route.startsWith("POST ")) {
        if (route.endsWith("/git/refs"))
          createdBranch = String(params?.ref).replace(/^refs\/heads\//, "");
        input.afterMutation?.(route);
        return { data: route.endsWith("/pulls") ? openSnapshot : { sha: "created" } };
      }
      throw new Error(`Unexpected GitHub request ${route}`);
    }),
  };
}

function start(fixture: ReturnType<typeof buildAdmin>, octokit: ReturnType<typeof setupGitHub>) {
  return startRepositoryOnboarding({
    admin: fixture.admin as never,
    githubAppFactory: () => ({
      getInstallationOctokit: async () => octokit as never,
    }),
    repositoryId: "repo-1",
    workspaceId: "ws-1",
  });
}

describe("startRepositoryOnboarding", () => {
  it("reuses an in-flight setup PR instead of opening duplicates", async () => {
    const { admin, upserts } = buildAdmin({
      onboardingRow: {
        conflict_report: [{ path: ".agents/skills/symphony-push/SKILL.md" }],
        github_repository_id: "repo-1",
        installed_skill_hash: null,
        installed_skill_version: null,
        last_error: null,
        setup_branch_name: "wallie/setup-app-existing",
        setup_pr_number: 12,
        setup_pr_url: "https://github.com/acme/app/pull/12",
        status: "conflict",
        updated_at: "2026-05-15T00:00:00.000Z",
      },
    });
    const requests: string[] = [];
    const octokit = {
      request: vi.fn(async (route: string) => {
        requests.push(route);
        if (route === "GET /repos/{owner}/{repo}/contents/{path}") {
          throw { status: 404 };
        }
        if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}")
          return { data: openSnapshot };
        throw new Error(`unexpected GitHub request: ${route}`);
      }),
    };

    const result = await startRepositoryOnboarding({
      admin: admin as never,
      githubAppFactory: () => ({
        getInstallationOctokit: async () => octokit as never,
      }),
      repositoryId: "repo-1",
      workspaceId: "ws-1",
    });

    expect(result.onboarding).toMatchObject({
      setupBranchName: "wallie/setup-app-existing",
      setupPrNumber: 12,
      setupPrUrl: "https://github.com/acme/app/pull/12",
      status: "conflict",
    });
    expect(result.pullRequestResult).toBe("existing");
    expect(
      requests.every(
        (route) =>
          route === "GET /repos/{owner}/{repo}/contents/{path}" ||
          route === "GET /repos/{owner}/{repo}/pulls/{pull_number}",
      ),
    ).toBe(true);
    expect(octokit.request).not.toHaveBeenCalledWith(
      "POST /repos/{owner}/{repo}/pulls",
      expect.anything(),
    );
    expect(upserts).toHaveLength(0);
  });

  it.each([
    { label: "a repository without a setup row", onboardingRow: null },
    {
      label: "a repository whose previous setup PR was closed",
      onboardingRow: {
        setup_branch_name: "wallie/setup-app-closed",
        setup_pr_number: 9,
        setup_pr_state: "closed",
        setup_pr_url: "https://github.com/acme/app/pull/9",
        status: "error",
      },
    },
    {
      label: "a setup row without a PR",
      onboardingRow: { setup_pr_number: null, status: "conflict" },
    },
    {
      label: "a setup that merged with conflicts",
      onboardingRow: {
        setup_branch_name: "wallie/setup-app-merged",
        setup_pr_number: 11,
        setup_pr_state: "merged",
        setup_pr_url: "https://github.com/acme/app/pull/11",
        status: "conflict",
      },
    },
  ])("leaves one tracked setup PR when two requests race on $label", async ({ onboardingRow }) => {
    const f = buildAdmin({ onboardingRow });
    const github = setupGitHub();
    const pulls = new Map<number, { branch: string; open: boolean }>();
    const octokit = {
      request: vi.fn(async (route: string, params?: Record<string, unknown>) => {
        const number = Number(params?.pull_number);
        if (route === "POST /repos/{owner}/{repo}/pulls") {
          const opened = 12 + pulls.size;
          pulls.set(opened, { branch: String(params?.head), open: true });
          return { data: { ...openSnapshot, number: opened } };
        }
        if (route === "GET /repos/{owner}/{repo}/pulls/{pull_number}") {
          const pull = pulls.get(number)!;
          return {
            data: {
              ...openSnapshot,
              number,
              state: pull.open ? "open" : "closed",
              head: { ref: pull.branch, sha: "created" },
            },
          };
        }
        // GitHub is unavailable for clean-up, so a second PR would stay open.
        if (/^(PATCH|DELETE) /.test(route)) throw new Error("GitHub timed out");
        return github.request(route, params);
      }),
    };
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValueOnce(1_000_000)
      .mockReturnValueOnce(2_000_000);

    const results = await Promise.all([start(f, octokit as never), start(f, octokit as never)]);

    clock.mockRestore();
    const tracked = f.state.onboardingRow?.setup_pr_number;
    expect([...pulls.keys()]).toEqual([tracked]);
    expect(results.map((result) => result.pullRequestResult)).toContain("created");
    expect(f.state.onboardingRow).toMatchObject({ status: "pr_open" });
  });

  it("reserves the branch before creating it on GitHub", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const reservedAt: Record<string, number> = {};
    const octokit = setupGitHub({
      afterMutation: (route) => {
        reservedAt[route.split("/").at(-1)!] = f.reservations.length;
      },
    });
    await start(f, octokit);
    expect(reservedAt).toEqual({ commits: 0, pulls: 1, refs: 1, trees: 0 });
  });

  it.each([
    { created: true, label: "after the PR was opened" },
    { created: false, label: "after the branch was created" },
  ])("continues on the reserved branch when a request stopped $label", async ({ created }) => {
    const branch = "wallie/setup-app-reserved";
    const f = buildAdmin({
      onboardingRow: {
        github_repository_id: "repo-1",
        setup_branch_name: branch,
        setup_pr_number: null,
        setup_pr_url: null,
        status: "not_set_up",
      },
    });
    const github = setupGitHub();
    const existing = { ...openSnapshot, head: { ref: branch, sha: "created" } };
    let open = created;
    const octokit = {
      request: vi.fn(async (route: string, params?: Record<string, unknown>) => {
        if (route === "GET /repos/{owner}/{repo}/pulls") {
          expect(params).toMatchObject({ head: `acme:${branch}`, state: "all" });
          return { data: open ? [existing] : [] };
        }
        if (route === "POST /repos/{owner}/{repo}/git/refs")
          throw Object.assign(new Error("Reference already exists"), { status: 422 });
        if (route === "POST /repos/{owner}/{repo}/pulls") {
          expect(params).toMatchObject({ head: branch });
          open = true;
          // Another request opened the PR for this branch a moment earlier.
          throw Object.assign(new Error("A pull request already exists"), { status: 422 });
        }
        return github.request(route, params);
      }),
    };

    const result = await start(f, octokit as never);

    expect(result.pullRequestResult).toBe("existing");
    expect(f.state.onboardingRow).toMatchObject({
      setup_branch_name: branch,
      setup_pr_number: 12,
      status: "pr_open",
    });
    expect(octokit.request.mock.calls.some(([route]) => /^(PATCH|DELETE) /.test(route))).toBe(
      false,
    );
  });

  it("opens a setup PR that only removes exact retired Wallie skills", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const github = setupGitHub();
    const land = RETIRED_WALLIE_SKILL_FILES.find((file) => file.path.includes("/land/"))!;
    const push = RETIRED_WALLIE_SKILL_FILES.find((file) => file.path.includes("/push/"))!;
    const files = new Map<string, string>([
      ...DEFAULT_WALLIE_SKILLS.map((skill) => [skill.path, skill.content] as const),
      [WALLIE_AGENTS_INSTRUCTIONS_PATH, WALLIE_AGENTS_INSTRUCTIONS],
      [land.path, land.content],
      [push.path, `${push.content}- Edited by the repository owner.\n`],
    ]);
    const octokit = {
      request: vi.fn(async (route: string, params?: Record<string, unknown>) => {
        if (route !== "GET /repos/{owner}/{repo}/contents/{path}")
          return github.request(route, params);
        const content = files.get(String(params?.path));
        if (content === undefined) throw { status: 404 };
        return {
          data: {
            content: Buffer.from(content).toString("base64"),
            encoding: "base64",
            type: "file",
          },
        };
      }),
    };

    const result = await start(f, octokit as never);

    expect(result.pullRequestResult).toBe("created");
    const treeRequest = octokit.request.mock.calls.find(
      ([route]) => route === "POST /repos/{owner}/{repo}/git/trees",
    );
    expect(treeRequest?.[1]).toMatchObject({
      base_tree: "base-tree",
      tree: [{ mode: "100644", path: land.path, sha: null, type: "blob" }],
    });
    expect(f.upserts[0]).toMatchObject({
      conflict_report: [],
      installed_skill_hash: wallieSkillManifestHash(),
      installed_skill_version: WALLIE_SKILL_VERSION,
      status: "pr_open",
    });
  });

  it.each([
    { merged: true, state: "closed", expected: "ready" },
    { merged: false, state: "closed", expected: "error" },
  ])(
    "recovers $expected state when the webhook arrived before the setup identity",
    async (outcome) => {
      const f = buildAdmin({ onboardingRow: null });
      let identityAbsentAtDelivery = false;
      const octokit = setupGitHub({
        afterMutation: (route) => {
          if (route.endsWith("/pulls"))
            identityAbsentAtDelivery = !f.state.onboardingRow?.setup_pr_number;
        },
        snapshot: () => ({ ...openSnapshot, ...outcome, updated_at: "2026-10-11T00:00:02Z" }),
      });
      const result = await start(f, octokit);
      expect(result.pullRequestResult).toBe("created");
      expect(identityAbsentAtDelivery).toBe(true);
      expect(f.upserts).toHaveLength(1);
      expect(f.upserts[0]).toMatchObject({ setup_pr_number: 12, status: "pr_open" });
      expect(f.admin.rpc).toHaveBeenCalledWith(
        "apply_github_pull_request_event",
        expect.objectContaining({
          target_workspace_id: "ws-1",
          target_repository_id: "repo-1",
          source_pull_request_number: 12,
          source_pull_request_state: outcome.merged ? "merged" : "closed",
          source_updated_at: "2026-10-11T00:00:02Z",
        }),
      );
      expect(result.onboarding).toMatchObject({ setupPrNumber: 12, status: outcome.expected });
    },
  );

  it("opens a new setup PR after one that reported conflicts was merged", async () => {
    const f = buildAdmin({
      onboardingRow: {
        conflict_report: [{ path: ".agents/skills/workpad/SKILL.md", reason: "customized" }],
        github_repository_id: "repo-1",
        setup_branch_name: "wallie/setup-app-merged",
        setup_pr_number: 11,
        setup_pr_state: "merged",
        setup_pr_updated_at: "2026-10-10T00:00:00Z",
        setup_pr_url: "https://github.com/acme/app/pull/11",
        status: "conflict",
      },
    });

    const result = await start(f, setupGitHub());

    expect(result.pullRequestResult).toBe("created");
    expect(f.reservations).toHaveLength(1);
    expect(f.upserts).toEqual([
      expect.objectContaining({ conflict_report: [], setup_pr_number: 12, status: "pr_open" }),
    ]);
  });

  it("returns newer webhook state when the authoritative read was already stale", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const octokit = setupGitHub({
      snapshot: () => {
        Object.assign(f.state.onboardingRow!, {
          status: "ready",
          setup_pr_state: "merged",
          setup_pr_updated_at: "2026-10-11T00:00:03Z",
        });
        return openSnapshot;
      },
    });
    expect((await start(f, octokit)).onboarding).toMatchObject({
      setupPrNumber: 12,
      status: "ready",
    });
    expect(f.upserts).toHaveLength(1);
    expect(f.admin.rpc).toHaveBeenCalledWith(
      "apply_github_pull_request_event",
      expect.objectContaining({ source_pull_request_state: "open" }),
    );
  });

  it("reserves before re-reading a same-second setup reopen", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const operations: string[] = [];
    let reads = 0;
    const originalRpc = f.admin.rpc.getMockImplementation()!;
    f.admin.rpc.mockImplementation(async (name, snapshot) => {
      operations.push(name);
      return originalRpc(name, snapshot);
    });
    const octokit = setupGitHub({
      snapshot: () => {
        operations.push("GET PR");
        if (++reads === 1)
          Object.assign(f.state.onboardingRow!, {
            status: "error",
            setup_pr_state: "closed",
            setup_pr_updated_at: openSnapshot.updated_at,
          });
        return openSnapshot;
      },
    });
    expect((await start(f, octokit)).onboarding.status).toBe("pr_open");
    expect(operations).toEqual([
      "GET PR",
      "apply_github_pull_request_event",
      "begin_github_pull_request_observation",
      "GET PR",
      "finish_github_pull_request_observation",
    ]);
    expect(f.admin.rpc).toHaveBeenCalledWith(
      "finish_github_pull_request_observation",
      expect.objectContaining({
        observation_token: "setup-observation",
        source_pull_request_state: "open",
        source_updated_at: openSnapshot.updated_at,
      }),
    );
  });

  it("preserves a newer webhook while the setup observation is in flight", async () => {
    const f = buildAdmin({ onboardingRow: null });
    let reads = 0;
    const octokit = setupGitHub({
      snapshot: () => {
        Object.assign(
          f.state.onboardingRow!,
          ++reads === 1
            ? {
                status: "error",
                setup_pr_state: "closed",
                setup_pr_updated_at: openSnapshot.updated_at,
              }
            : {
                status: "ready",
                setup_pr_state: "merged",
                setup_pr_updated_at: "2026-10-11T00:00:02Z",
                setup_pr_observation_token: null,
              },
        );
        return openSnapshot;
      },
    });
    expect((await start(f, octokit)).onboarding.status).toBe("ready");
    expect(reads).toBe(2);
  });

  it.each([1, 2])("validates numeric repository identity on setup read %s", async (invalidRead) => {
    const f = buildAdmin({ onboardingRow: null });
    let reads = 0;
    const octokit = setupGitHub({
      snapshot: () => {
        Object.assign(f.state.onboardingRow!, {
          status: "error",
          setup_pr_state: "closed",
          setup_pr_updated_at: openSnapshot.updated_at,
        });
        return { ...openSnapshot, base: { repo: { id: ++reads === invalidRead ? 556 : 555 } } };
      },
    });
    await expect(start(f, octokit)).rejects.toThrow(
      "GitHub returned a different setup repository.",
    );
    expect(
      f.admin.rpc.mock.calls.some(([name]) => name === "finish_github_pull_request_observation"),
    ).toBe(false);
    if (invalidRead === 1) expect(f.admin.rpc).not.toHaveBeenCalled();
    expect(f.state.onboardingRow!.setup_pr_number).toBe(12);
  });

  it("retains a saved identity when refresh fails and reconciles it on retry", async () => {
    const f = buildAdmin({ onboardingRow: null });
    await expect(
      start(
        f,
        setupGitHub({
          snapshot: () => {
            throw new Error("GitHub unavailable");
          },
        }),
      ),
    ).rejects.toThrow("GitHub unavailable");
    expect(f.state.onboardingRow).toMatchObject({ setup_pr_number: 12, status: "pr_open" });
    expect(f.upserts).toHaveLength(1);
    const retry = setupGitHub({
      snapshot: () => ({
        ...openSnapshot,
        merged: true,
        state: "closed",
        updated_at: "2026-10-11T00:00:02Z",
      }),
    });
    expect((await start(f, retry)).onboarding.status).toBe("ready");
    expect(retry.request.mock.calls.some(([route]) => route.startsWith("POST "))).toBe(false);
    expect(f.upserts).toHaveLength(1);
  });

  it("keeps a tracked setup PR when GitHub cannot answer the file reads, and finds it again", async () => {
    const tracked = {
      setup_branch_name: "wallie/setup-app",
      setup_pr_number: 12,
      setup_pr_url: "https://github.com/acme/app/pull/12",
      status: "pr_open",
    };
    const f = buildAdmin({ onboardingRow: tracked });
    const octokit = setupGitHub();
    const answer = octokit.request.getMockImplementation()!;
    let down = true;
    octokit.request.mockImplementation(async (route, params) => {
      if (down && route.includes("/contents/"))
        throw Object.assign(new Error("Bad Gateway"), { status: 502 });
      return answer(route, params);
    });
    await expect(start(f, octokit)).rejects.toThrow("Bad Gateway");
    expect(f.state.onboardingRow).toMatchObject(tracked);

    down = false;
    expect((await start(f, octokit)).pullRequestResult).toBe("existing");
    expect(octokit.request).not.toHaveBeenCalledWith(
      "POST /repos/{owner}/{repo}/pulls",
      expect.anything(),
    );
  });

  it("surfaces a failed setup request without persisting a generic error", async () => {
    const f = buildAdmin({ onboardingRow: null });
    await expect(
      start(
        f,
        setupGitHub({
          afterMutation: () => {
            throw new Error("GitHub unavailable");
          },
        }),
      ),
    ).rejects.toThrow("GitHub unavailable");
    expect(f.state.onboardingRow).toBeNull();
    expect(f.upserts).toEqual([]);
  });

  it("preserves a concurrent setup identity when this request fails", async () => {
    const f = buildAdmin({ onboardingRow: null });
    await expect(
      start(
        f,
        setupGitHub({
          afterMutation: () => {
            f.state.onboardingRow = {
              setup_branch_name: "wallie/setup-concurrent",
              setup_pr_number: 24,
              setup_pr_state: "merged",
              status: "ready",
            };
            throw new Error("GitHub unavailable");
          },
        }),
      ),
    ).rejects.toThrow("GitHub unavailable");
    expect(f.state.onboardingRow).toEqual({
      setup_branch_name: "wallie/setup-concurrent",
      setup_pr_number: 24,
      setup_pr_state: "merged",
      status: "ready",
    });
    expect(f.upserts).toEqual([]);
    expect(f.admin.rpc).not.toHaveBeenCalled();
  });

  it("refuses malformed provider state without erasing its saved PR identity", async () => {
    const f = buildAdmin({ onboardingRow: null });
    await expect(
      start(f, setupGitHub({ snapshot: () => ({ ...openSnapshot, updated_at: null }) })),
    ).rejects.toThrow();
    expect(f.state.onboardingRow).toMatchObject({ setup_pr_number: 12, status: "pr_open" });
    expect(f.admin.rpc).not.toHaveBeenCalled();
    expect(f.upserts).toHaveLength(1);
  });

  it("stops before GitHub mutations when deletion begins during setup reads", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const octokit = setupGitHub({
      afterBaseRead: () => {
        f.state.deleting = true;
      },
    });
    await expect(start(f, octokit)).rejects.toThrow("Workspace deletion is in progress.");
    expect(octokit.request.mock.calls.some(([route]) => route.startsWith("POST "))).toBe(false);
    expect(f.upserts).toEqual([]);
  });

  it("rechecks deletion between GitHub mutations", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const octokit = setupGitHub({
      afterMutation: () => {
        f.state.deleting = true;
      },
    });
    await expect(start(f, octokit)).rejects.toThrow("Workspace deletion is in progress.");
    expect(
      octokit.request.mock.calls
        .filter(([route]) => route.startsWith("POST "))
        .map(([route]) => route),
    ).toEqual(["POST /repos/{owner}/{repo}/git/trees"]);
    expect(f.upserts).toEqual([]);
  });

  it("removes its exact created ref when deletion starts before PR creation", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const octokit = setupGitHub({
      afterMutation: (route) => {
        if (route.endsWith("/git/refs")) f.state.deleting = true;
      },
    });
    await expect(start(f, octokit)).rejects.toThrow("Workspace deletion is in progress.");
    const created = octokit.request.mock.calls.find(([route]) => route.endsWith("/git/refs"))![1]!;
    expect(octokit.request).toHaveBeenCalledWith("DELETE /repos/{owner}/{repo}/git/refs/{ref}", {
      owner: "acme",
      repo: "app",
      ref: String(created.ref).replace(/^refs\//, ""),
      request: { signal: expect.any(AbortSignal) },
    });
    expect(octokit.request).not.toHaveBeenCalledWith(
      "POST /repos/{owner}/{repo}/pulls",
      expect.anything(),
    );
    expect(f.upserts).toEqual([]);
  });

  it("never deletes a ref when creation failed because it already existed", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const failure = Object.assign(new Error("Reference already exists"), { status: 422 });
    const octokit = setupGitHub({
      afterMutation: (route) => {
        if (route.endsWith("/git/refs")) throw failure;
      },
    });
    await expect(start(f, octokit)).rejects.toBe(failure);
    expect(octokit.request.mock.calls.some(([route]) => route.startsWith("DELETE "))).toBe(false);
  });

  it("preserves a moved ref and reports that cleanup requires attention", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const octokit = setupGitHub({
        createdRefSha: "someone-elses-commit",
        afterMutation: (route) => {
          if (route.endsWith("/git/refs")) f.state.deleting = true;
        },
      });
      await expect(start(f, octokit)).rejects.toThrow("Workspace deletion is in progress.");
      expect(octokit.request.mock.calls.some(([route]) => route.startsWith("DELETE "))).toBe(false);
      expect(log).toHaveBeenCalledWith(
        "Setup branch cleanup failed; the branch may require manual removal.",
        expect.objectContaining({
          repository: "acme/app",
          branch: expect.stringMatching(/^wallie\/setup-app-/),
        }),
      );
    } finally {
      log.mockRestore();
    }
  });

  it("preserves the admission error and reports failed cleanup without provider diagnostics", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const octokit = setupGitHub({
        cleanupError: new Error("sensitive provider diagnostic"),
        afterMutation: (route) => {
          if (route.endsWith("/git/refs")) f.state.deleting = true;
        },
      });
      await expect(start(f, octokit)).rejects.toThrow("Workspace deletion is in progress.");
      expect(log).toHaveBeenCalledOnce();
      expect(JSON.stringify(log.mock.calls)).not.toContain("sensitive provider diagnostic");
      expect(f.upserts).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  it("does not save a late setup response after workspace deletion starts", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const octokit = setupGitHub({
      afterMutation: (route) => {
        if (route.endsWith("/pulls")) f.state.deleting = true;
      },
    });
    await expect(start(f, octokit)).rejects.toThrow("Workspace deletion is in progress.");
    expect(f.upserts).toEqual([]);
    expect(f.admin.rpc).not.toHaveBeenCalled();
    expect(octokit.request).toHaveBeenCalledWith(
      "PATCH /repos/{owner}/{repo}/pulls/{pull_number}",
      {
        owner: "acme",
        repo: "app",
        pull_number: 12,
        state: "closed",
        request: { signal: expect.any(AbortSignal) },
      },
    );
    const created = octokit.request.mock.calls.find(([route]) => route.endsWith("/git/refs"))![1]!;
    expect(octokit.request).toHaveBeenCalledWith("DELETE /repos/{owner}/{repo}/git/refs/{ref}", {
      owner: "acme",
      repo: "app",
      ref: String(created.ref).replace(/^refs\//, ""),
      request: { signal: expect.any(AbortSignal) },
    });
  });

  it.each([
    { code: "P0010", message: "Workspace deletion is in progress." },
    { code: "23503", message: "Workspace not found." },
  ])(
    "cleans its new PR when database admission rejects the later write with $code",
    async (writeError) => {
      const f = buildAdmin({ onboardingRow: null });
      const octokit = setupGitHub({
        afterMutation: (route) => {
          if (route.endsWith("/pulls")) f.state.writeError = writeError;
        },
      });
      await expect(start(f, octokit)).rejects.toBeInstanceOf(WorkspaceDeletingError);
      expect(f.upserts).toEqual([]);
      expect(octokit.request).toHaveBeenCalledWith(
        "PATCH /repos/{owner}/{repo}/pulls/{pull_number}",
        expect.objectContaining({
          pull_number: 12,
          state: "closed",
        }),
      );
      expect(octokit.request.mock.calls.some(([route]) => route.startsWith("DELETE "))).toBe(true);
    },
  );

  it("maps a reconciliation admission failure to the typed deletion error", async () => {
    const f = buildAdmin({ onboardingRow: null });
    f.admin.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0010", message: "Workspace deletion is in progress." },
    } as never);
    await expect(start(f, setupGitHub())).rejects.toBeInstanceOf(WorkspaceDeletingError);
    expect(f.state.onboardingRow).toMatchObject({ setup_pr_number: 12 });
  });

  it("preserves a moved ref and its PR after a late response", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const octokit = setupGitHub({
        createdRefSha: "someone-elses-commit",
        afterMutation: (route) => {
          if (route.endsWith("/pulls")) f.state.deleting = true;
        },
      });
      await expect(start(f, octokit)).rejects.toThrow("Workspace deletion is in progress.");
      expect(octokit.request.mock.calls.some(([route]) => /^(PATCH|DELETE) /.test(route))).toBe(
        false,
      );
      expect(log).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ repository: "acme/app", pullRequestNumber: 12 }),
      );
    } finally {
      log.mockRestore();
    }
  });

  it("refuses to close a different PR identity during late cleanup", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const octokit = setupGitHub({
        snapshot: () => ({
          ...openSnapshot,
          base: { repo: { id: 556 } },
          head: { ref: "wallie/setup-other", sha: "created" },
        }),
        afterMutation: (route) => {
          if (route.endsWith("/pulls")) f.state.deleting = true;
        },
      });
      await expect(start(f, octokit)).rejects.toThrow("Workspace deletion is in progress.");
      expect(octokit.request.mock.calls.some(([route]) => /^(PATCH|DELETE) /.test(route))).toBe(
        false,
      );
      expect(log).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });

  it("keeps the deletion error and records exact recovery identities if PR cleanup fails", async () => {
    const f = buildAdmin({ onboardingRow: null });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const octokit = setupGitHub({
        cleanupError: new Error("sensitive diagnostic"),
        afterMutation: (route) => {
          if (route.endsWith("/pulls")) f.state.deleting = true;
        },
      });
      await expect(start(f, octokit)).rejects.toThrow("Workspace deletion is in progress.");
      expect(log).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          repository: "acme/app",
          branch: expect.stringMatching(/^wallie\/setup-app-/),
          pullRequestNumber: 12,
        }),
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain("sensitive diagnostic");
      expect(octokit.request.mock.calls.some(([route]) => route.startsWith("DELETE "))).toBe(false);
    } finally {
      log.mockRestore();
    }
  });
});

describe("markRepositoryOnboardingReady", () => {
  it.each([
    { code: "P0010", message: "Workspace deletion is in progress." },
    { code: "23503", message: "Workspace not found." },
  ])(
    "maps a deletion race after the initial workspace read to a typed conflict: $code",
    async (writeError) => {
      const { admin, state } = buildAdmin({ onboardingRow: null, writeError });
      await expect(
        markRepositoryOnboardingReady({
          admin: admin as never,
          repositoryId: "repo-1",
          workspaceId: "ws-1",
        }),
      ).rejects.toBeInstanceOf(WorkspaceDeletingError);
      expect(state.onboardingRow).toBeNull();
    },
  );

  it("preserves unrelated foreign key errors", async () => {
    const writeError = { code: "23503", message: "Repository foreign key constraint violated." };
    const { admin } = buildAdmin({ onboardingRow: null, writeError });
    await expect(
      markRepositoryOnboardingReady({
        admin: admin as never,
        repositoryId: "repo-1",
        workspaceId: "ws-1",
      }),
    ).rejects.toBe(writeError);
  });

  it("records a manual ready state for a valid repository", async () => {
    const { admin, upserts } = buildAdmin({
      onboardingRow: null,
    });

    const result = await markRepositoryOnboardingReady({
      admin: admin as never,
      repositoryId: "repo-1",
      workspaceId: "ws-1",
    });

    expect(result.onboarding).toMatchObject({
      conflictReport: [],
      githubRepositoryId: "repo-1",
      installedSkillHash: wallieSkillManifestHash(),
      installedSkillVersion: WALLIE_SKILL_VERSION,
      lastError: null,
      setupBranchName: null,
      setupPrNumber: null,
      setupPrUrl: null,
      status: "ready",
    });
    expect(upserts).toMatchObject([
      {
        conflict_report: [],
        github_repository_id: "repo-1",
        installed_skill_hash: wallieSkillManifestHash(),
        installed_skill_version: WALLIE_SKILL_VERSION,
        last_error: null,
        setup_branch_name: null,
        setup_pr_number: null,
        setup_pr_url: null,
        status: "ready",
        workspace_id: "ws-1",
      },
    ]);
  });
});

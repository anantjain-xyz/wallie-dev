import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REPOSITORY_ONBOARDING_STATUSES } from "@/lib/repo-onboarding/contracts";
import { startRepositoryOnboarding } from "@/lib/repo-onboarding/server";
import {
  DEFAULT_WALLIE_SKILLS,
  RETIRED_WALLIE_SKILL_FILES,
  WALLIE_AGENTS_INSTRUCTIONS,
} from "@/lib/repo-onboarding/skills";

type Row = Record<string, unknown>;
type Identity = {
  setup_branch_name: string | null;
  setup_pr_number: number | null;
  setup_pr_url: string | null;
};

const outage = new Error("service unavailable");
const fileRead = "GET /repos/{owner}/{repo}/contents/{path}";
const createdPr = 12;
const prUrl = (number: number) => `https://github.com/acme/app/pull/${number}`;
const identity = (branch: string, number: number): Identity => ({
  setup_branch_name: branch,
  setup_pr_number: number,
  setup_pr_url: prUrl(number),
});
/** Setup branches that an earlier request reserved and created, without and with a pull request. */
const reservedBranch = "wallie/setup-reserved";
const openedBranch = "wallie/setup-opened";

/** Which step fails, and what another request saves just before it does. */
type Failure = { at: number; concurrentRow: Row | null };

/** One repository on GitHub and its onboarding row, with one step that fails once. */
function world(input: { files?: Map<string, string>; row?: Row | null; failure?: Failure }) {
  const files = input.files ?? new Map<string, string>();
  const state = {
    row: input.row ?? null,
    trees: [] as Row[][],
    /** Every request, read and write from the file reads on, up to the one that failed. */
    steps: [] as string[],
    failed: false,
  };
  const step = (name: string) => {
    if (state.steps.length === 0 && name !== fileRead) return;
    if (state.failed) return;
    state.steps.push(name);
    if (state.steps.length - 1 !== input.failure?.at) return;
    state.failed = true;
    if (input.failure.concurrentRow) state.row = input.failure.concurrentRow;
    throw outage;
  };
  const respond = (route: string, params: Row) => {
    switch (route) {
      case "GET /repos/{owner}/{repo}/git/ref/{ref}":
        return { object: { sha: "base" } };
      case "GET /repos/{owner}/{repo}/git/commits/{commit_sha}":
        return { tree: { sha: "base-tree" } };
      case "POST /repos/{owner}/{repo}/git/trees":
        state.trees.push(params.tree as Row[]);
        return { sha: "tree" };
      case "POST /repos/{owner}/{repo}/git/refs":
        if (params.ref === `refs/heads/${reservedBranch}`)
          throw Object.assign(new Error("Reference already exists"), { status: 422 });
        return {};
      case "POST /repos/{owner}/{repo}/git/commits":
        return { sha: "commit" };
      case "GET /repos/{owner}/{repo}/pulls":
        return params.head === `acme:${openedBranch}`
          ? [
              {
                base: { repo: { id: 555 } },
                head: { ref: openedBranch, sha: "commit" },
                html_url: prUrl(createdPr),
                number: createdPr,
              },
            ]
          : [];
      case "POST /repos/{owner}/{repo}/pulls":
        return { html_url: prUrl(createdPr), number: createdPr };
      case "GET /repos/{owner}/{repo}/pulls/{pull_number}":
        return {
          base: { repo: { id: 555 } },
          draft: false,
          html_url: prUrl(params.pull_number as number),
          merged: false,
          number: params.pull_number,
          state: "open",
          updated_at: "2026-10-11T00:00:01Z",
        };
      default:
        throw new Error(`Unexpected GitHub request ${route}`);
    }
  };
  const octokit = {
    request: async (route: string, params: Row) => {
      step(route);
      if (route === fileRead) {
        const content = files.get(params.path as string);
        if (content === undefined) throw Object.assign(new Error("Not Found"), { status: 404 });
        const encoded = Buffer.from(content).toString("base64");
        return { data: { type: "file", encoding: "base64", content: encoded } };
      }
      return { data: respond(route, params) };
    },
  };
  const tables: Record<string, () => Row | null> = {
    github_repositories: () => ({
      default_branch: "main",
      full_name: "acme/app",
      github_installation_id: "installation-row-1",
      id: "repo-1",
      is_archived: false,
      name: "app",
      repo_id: 555,
      workspace_id: "ws-1",
    }),
    github_installations: () => ({ installation_id: 123 }),
    repository_onboarding_status: () => state.row,
    workspaces: () => ({ deletion_requested_at: null }),
  };
  const attempt = (name: string, write: () => unknown) => {
    try {
      step(name);
      return { data: write(), error: null };
    } catch (error) {
      return { data: null, error };
    }
  };
  const admin = {
    // Beginning an observation answers with the token that authorizes a second read.
    rpc: async (name: string) =>
      attempt(name, () => (name.startsWith("begin_") ? "observation-token" : null)),
    from: (table: string) => {
      const chain = {
        eq: () => chain,
        maybeSingle: async () => attempt(`read ${table}`, tables[table]!),
      };
      return {
        select: () => chain,
        upsert: (values: Row) => ({
          select: () => ({
            // The reservation ignores duplicates: it inserts a row or answers with none.
            maybeSingle: async () =>
              attempt("reserve", () => (state.row ? null : (state.row = values))),
            single: async () => attempt("save", () => (state.row = { ...state.row, ...values })),
          }),
        }),
        update: (values: Row) => {
          const filters: [string, unknown][] = [];
          const query = {
            eq: (column: string, value: unknown) => (filters.push([column, value]), query),
            is: (column: string, value: null) => (filters.push([column, value]), query),
            select: () => ({
              maybeSingle: async () =>
                attempt(values.setup_pr_number === null ? "reserve" : "save", () => {
                  const row: Row = {
                    github_repository_id: "repo-1",
                    workspace_id: "ws-1",
                    ...state.row,
                  };
                  if (!state.row || filters.some(([column, value]) => row[column] !== value))
                    return null;
                  return (state.row = { ...state.row, ...values });
                }),
            }),
          };
          return query;
        },
      };
    },
  };
  const start = () =>
    startRepositoryOnboarding({
      admin: admin as never,
      githubAppFactory: () => ({ getInstallationOctokit: async () => octokit as never }),
      repositoryId: "repo-1",
      workspaceId: "ws-1",
    });
  return { start, state };
}

const noIdentity: Identity = {
  setup_branch_name: null,
  setup_pr_number: null,
  setup_pr_url: null,
};
const priorRows: (Row | null)[] = [
  null,
  ...REPOSITORY_ONBOARDING_STATUSES.flatMap((status) => [
    { ...noIdentity, status },
    { ...identity("wallie/setup-old", 7), status },
    { ...noIdentity, setup_branch_name: reservedBranch, status },
    { ...noIdentity, setup_branch_name: openedBranch, status },
  ]),
];
const concurrentRow = { ...identity("wallie/setup-concurrent", 24), status: "pr_open" };

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("startRepositoryOnboarding invariants", () => {
  // Fix: 6ad52846 (#561)
  it("keeps the last saved setup branch and pull request, or the branch reserved for the next one, when reading the repository's files or any step after it fails", async () => {
    const failedSteps = new Set<string>();
    for (const prior of priorRows)
      for (const concurrent of [null, concurrentRow])
        for (let at = 0; ; at++) {
          const { start, state } = world({
            row: prior,
            failure: { at, concurrentRow: concurrent },
          });
          const outcome = await start().then(
            () => "resolved",
            () => "rejected",
          );
          if (!state.failed) break;

          const name = state.steps.at(-1)!;
          failedSteps.add(name);
          const label = `${name} (step ${at}), stored ${JSON.stringify(prior)}, concurrent ${concurrent !== null}`;
          const done = state.steps.slice(0, -1);
          if (concurrent === null && (done.includes("reserve") || done.includes("save"))) {
            expect(state.row, label).toMatchObject({
              ...noIdentity,
              setup_branch_name: done.includes("reserve")
                ? expect.stringMatching(/^wallie\/setup-app-/)
                : prior!.setup_branch_name,
              ...(done.includes("save")
                ? { setup_pr_number: createdPr, setup_pr_url: prUrl(createdPr) }
                : { status: prior?.status ?? "not_set_up" }),
            });
          } else {
            expect(state.row, label).toEqual(concurrent ?? prior);
          }
          expect(outcome, label).toBe("rejected");
        }
    // The paths that reserve a branch, continue on one and refresh a pull request were walked.
    expect([...failedSteps]).toEqual(
      expect.arrayContaining([
        fileRead,
        "read repository_onboarding_status",
        "read workspaces",
        "reserve",
        "GET /repos/{owner}/{repo}/pulls",
        "POST /repos/{owner}/{repo}/pulls",
        "save",
        "GET /repos/{owner}/{repo}/pulls/{pull_number}",
        "finish_github_pull_request_observation",
      ]),
    );
  });

  // Fix: 104a374d (#1153)
  it("opens a setup pull request that removes exactly the retired skill files Wallie wrote and adds none", async () => {
    const retired = [...new Set(RETIRED_WALLIE_SKILL_FILES.map((file) => file.path))];
    const retiredFile = (path: string) =>
      fc.record({
        path: fc.constant(path),
        body: fc.constantFrom(
          ...RETIRED_WALLIE_SKILL_FILES.filter((file) => file.path === path).map((f) => f.content),
        ),
        state: fc.constantFrom("absent", "untouched", "edited"),
      });

    await fc.assert(
      fc.asyncProperty(
        fc.tuple(...retired.map(retiredFile)),
        fc.subarray([
          ...DEFAULT_WALLIE_SKILLS,
          { path: "AGENTS.md", content: WALLIE_AGENTS_INSTRUCTIONS },
        ]),
        async (retiredFiles, installed) => {
          const files = new Map(installed.map((file) => [file.path, file.content]));
          for (const { path, body, state } of retiredFiles)
            if (state !== "absent") files.set(path, state === "edited" ? `${body}\nours` : body);
          const { start, state } = world({ files });
          await start();

          const tree = state.trees.flat();
          const removed = tree.filter((entry) => entry.sha === null).map((entry) => entry.path);
          const written = tree.filter((entry) => entry.sha !== null).map((entry) => entry.path);
          expect(removed.sort()).toEqual(
            retiredFiles
              .filter((file) => file.state === "untouched")
              .map((file) => file.path)
              .sort(),
          );
          expect(written.filter((path) => retired.includes(String(path)))).toEqual([]);
        },
      ),
    );
  });
});

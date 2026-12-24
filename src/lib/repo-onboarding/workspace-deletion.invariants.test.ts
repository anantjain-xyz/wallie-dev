import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { startRepositoryOnboarding } from "@/lib/repo-onboarding/server";
import {
  DEFAULT_WALLIE_SKILLS,
  RETIRED_WALLIE_SKILL_FILES,
  WALLIE_AGENTS_INSTRUCTIONS,
  WALLIE_AGENTS_INSTRUCTIONS_PATH,
} from "@/lib/repo-onboarding/skills";
import { WorkspaceDeletingError } from "@/lib/workspaces/resource-operations";

const currentFiles = [
  ...DEFAULT_WALLIE_SKILLS.map(({ content, path }) => ({ content, path })),
  { content: WALLIE_AGENTS_INSTRUCTIONS, path: WALLIE_AGENTS_INSTRUCTIONS_PATH },
];
type FileState = "current" | "edited" | "missing";
type Scenario = {
  files: FileState[];
  /** A setup pull request saved by an earlier request. */
  openPullRequest: boolean;
  retired: boolean[];
  /** GitHub reports two states with one timestamp, which needs a second read. */
  tiedSnapshot: boolean;
};
const scenario: fc.Arbitrary<Scenario> = fc.record({
  files: fc.oneof(
    fc.constant(currentFiles.map((): FileState => "current")),
    fc.array(fc.constantFrom<FileState>("current", "edited", "missing"), {
      minLength: currentFiles.length,
      maxLength: currentFiles.length,
    }),
  ),
  openPullRequest: fc.boolean(),
  retired: fc.array(fc.boolean(), {
    minLength: RETIRED_WALLIE_SKILL_FILES.length,
    maxLength: RETIRED_WALLIE_SKILL_FILES.length,
  }),
  tiedSnapshot: fc.boolean(),
});

/** A GitHub repository and a database where deletion is requested before step `deleteAt`. */
class World {
  readonly branches = new Map<string, string>();
  readonly pulls = new Map<number, { head: string; sha: string; state: string }>();
  readonly files = new Map<string, string>();
  readonly writes: { kind: string; step: number }[] = [];
  row: Record<string, unknown> | null = null;
  savedAt = Infinity;
  steps = 0;

  constructor(
    private readonly input: Scenario,
    private readonly deleteAt: number,
  ) {
    currentFiles.forEach(({ content, path }, index) => {
      if (input.files[index] === "current") this.files.set(path, content);
      if (input.files[index] === "edited") this.files.set(path, "Written by a person.\n");
    });
    RETIRED_WALLIE_SKILL_FILES.forEach(({ content, path }, index) => {
      if (input.retired[index]) this.files.set(path, content);
    });
    if (input.openPullRequest) {
      this.pulls.set(7, { head: "wallie/setup-earlier", sha: "earlier", state: "open" });
      this.row = {
        setup_branch_name: "wallie/setup-earlier",
        setup_pr_number: 7,
        setup_pr_url: "https://github.com/acme/app/pull/7",
        status: "pr_open",
      };
    }
  }

  private step() {
    const step = this.steps++;
    return { deleted: step >= this.deleteAt, step };
  }

  private writeRow(kind: string, change: () => void) {
    const { deleted, step } = this.step();
    this.writes.push({ kind, step });
    // The admission trigger refuses every onboarding write once deletion is requested.
    if (deleted) return { code: "P0010", message: "Workspace deletion is in progress." };
    change();
    return null;
  }

  readonly admin = {
    from: (table: string) => ({
      select: () => {
        const query = {
          eq: () => query,
          maybeSingle: async () => {
            const { deleted } = this.step();
            const tables: Record<string, unknown> = {
              github_installations: { installation_id: 123 },
              github_repositories: {
                default_branch: "main",
                full_name: "acme/app",
                github_installation_id: "installation-1",
                id: "repo-1",
                is_archived: false,
                name: "app",
                repo_id: 555,
                workspace_id: "ws-1",
              },
              repository_onboarding_status: this.row,
              workspaces: { deletion_requested_at: deleted ? "2026-10-11T00:00:00Z" : null },
            };
            const data = tables[table];
            if (data === undefined) throw new Error(`Unexpected table ${table}`);
            return { data, error: null };
          },
        };
        return query;
      },
      upsert: (values: Record<string, unknown>) => ({
        select: () => ({
          single: async () => {
            const error = this.writeRow("row", () => {
              this.row = values;
              this.savedAt = this.steps - 1;
            });
            return { data: error ? null : values, error };
          },
        }),
      }),
    }),
    rpc: async (name: string) => {
      const error = this.writeRow(name, () => {});
      const token = name === "begin_github_pull_request_observation" && this.input.tiedSnapshot;
      return { data: error ? null : token ? "observation" : null, error };
    },
  };

  readonly octokit = {
    request: async (route: string, params: Record<string, unknown> = {}) => {
      const { step } = this.step();
      const missing = Object.assign(new Error("Not Found"), { status: 404 });
      const [method, path] = route.replace("/repos/{owner}/{repo}", "").split(" ");
      if (method === "POST") this.writes.push({ kind: path, step });
      const branch = String(params.ref ?? "").replace(/^(?:refs\/)?heads\//, "");
      const pull = this.pulls.get(Number(params.pull_number));
      switch (`${method} ${path}`) {
        case "GET /contents/{path}": {
          const content = this.files.get(String(params.path));
          if (content === undefined) throw missing;
          return {
            data: {
              content: Buffer.from(content).toString("base64"),
              encoding: "base64",
              type: "file",
            },
          };
        }
        case "GET /git/ref/{ref}": {
          const sha = branch === "main" ? "base" : this.branches.get(branch);
          if (sha === undefined) throw missing;
          return { data: { object: { sha } } };
        }
        case "GET /git/commits/{commit_sha}":
          return { data: { tree: { sha: "base-tree" } } };
        case "POST /git/trees":
          return { data: { sha: "tree" } };
        case "POST /git/commits":
          return { data: { sha: "commit" } };
        case "POST /git/refs":
          this.branches.set(branch, String(params.sha));
          return { data: {} };
        case "DELETE /git/refs/{ref}":
          if (!this.branches.delete(branch)) throw missing;
          return { data: null };
        case "POST /pulls": {
          const head = String(params.head);
          this.pulls.set(12, { head, sha: this.branches.get(head)!, state: "open" });
          return { data: { html_url: "https://github.com/acme/app/pull/12", number: 12 } };
        }
        case "PATCH /pulls/{pull_number}":
          pull!.state = String(params.state);
          return { data: null };
        case "GET /pulls/{pull_number}":
          if (!pull) throw missing;
          return {
            data: {
              base: { repo: { id: 555 } },
              draft: false,
              head: { ref: pull.head, sha: pull.sha },
              html_url: `https://github.com/acme/app/pull/${params.pull_number}`,
              merged: false,
              number: params.pull_number,
              state: pull.state,
              updated_at: "2026-10-11T00:00:01Z",
            },
          };
        default:
          throw new Error(`Unexpected GitHub request ${route}`);
      }
    },
  };

  start() {
    return startRepositoryOnboarding({
      admin: this.admin as never,
      githubAppFactory: () => ({ getInstallationOctokit: async () => this.octokit as never }),
      repositoryId: "repo-1",
      workspaceId: "ws-1",
    });
  }
}

describe("repository setup during workspace deletion", () => {
  // Fix: 6ad52846 (#561)
  it("leaves no branch or pull request and starts at most the write already past its check, at whatever step before setup is saved deletion is requested", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 9, 11), toFake: ["Date"] });
    const reached = new Set<string>();
    try {
      await fc.assert(
        fc.asyncProperty(scenario, async (input) => {
          const undisturbed = new World(input, Infinity);
          await undisturbed.start();
          for (let deleteAt = 0; deleteAt < undisturbed.steps; deleteAt++) {
            const world = new World(input, deleteAt);
            const error = await world.start().then(
              () => null,
              (reason: unknown) => reason,
            );
            const label = JSON.stringify({ deleteAt, writes: world.writes });
            // A write may start in the step of the request: its check came just before.
            expect(
              world.writes.filter(({ step }) => step > deleteAt),
              label,
            ).toEqual([]);
            for (const { kind } of world.writes) reached.add(kind);
            if (world.savedAt < deleteAt) continue;
            expect([...world.branches.keys()], label).toEqual([]);
            expect(
              [...world.pulls].filter(([number, { state }]) => number === 12 && state === "open"),
              label,
            ).toEqual([]);
            if (undisturbed.writes.some(({ step }) => step >= deleteAt))
              expect(error, label).toBeInstanceOf(WorkspaceDeletingError);
          }
        }),
        {
          examples: [
            [
              {
                files: currentFiles.map(() => "missing"),
                openPullRequest: false,
                retired: RETIRED_WALLIE_SKILL_FILES.map(() => false),
                tiedSnapshot: true,
              },
            ],
            [
              {
                files: currentFiles.map(() => "missing"),
                openPullRequest: true,
                retired: RETIRED_WALLIE_SKILL_FILES.map(() => false),
                tiedSnapshot: true,
              },
            ],
            [
              {
                files: currentFiles.map(() => "current"),
                openPullRequest: false,
                retired: RETIRED_WALLIE_SKILL_FILES.map(() => false),
                tiedSnapshot: false,
              },
            ],
          ],
          numRuns: 25,
        },
      );
    } finally {
      vi.useRealTimers();
    }
    expect([...reached].sort()).toEqual([
      "/git/commits",
      "/git/refs",
      "/git/trees",
      "/pulls",
      "apply_github_pull_request_event",
      "begin_github_pull_request_observation",
      "finish_github_pull_request_observation",
      "row",
    ]);
  });
});

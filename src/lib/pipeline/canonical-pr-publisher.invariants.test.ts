import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/supabase/database.types";
import type { GitExecutor, SourceGitWorkspace } from "./source-delivery-git-core";

const mocked = vi.hoisted(() => ({ repository: vi.fn(), sandbox: vi.fn() }));
vi.mock("./source-delivery", () => ({ resolveSourceDeliveryRepository: mocked.repository }));
vi.mock("./source-delivery-sandbox", () => ({ withSourceGitSandbox: mocked.sandbox }));

import { drainCanonicalPullRequests } from "./canonical-pr-publisher";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const sessionId = "22222222-2222-4222-8222-222222222222";
const epochId = "33333333-3333-4333-8333-333333333333";
const runId = "55555555-5555-4555-8555-555555555555";
const observationId = "77777777-7777-4777-8777-777777777777";
const repository = { id: 777, full_name: "acme/app" };
const epochBranch = `wallie/sessions/${sessionId}/${epochId}`;
const secret = "ghp_0123456789abcdefghijABCDEFGHIJ012345";
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex");
const commitSha = (index: number) => sha1(`checkpoint ${index}`);
const fenceSha = (parent: string | null, message: string) => sha1(`${parent ?? ""}\n${message}`);
const instant = (minute: number) => new Date(Date.UTC(2026, 10, 5, 12, minute)).toISOString();

/** `lost` steps take effect and lose the response; `dropped` steps never take effect. */
const FAULTS = [
  "push lost",
  "push dropped",
  "find failed",
  "arm lost",
  "create lost",
  "create dropped",
  "create refused",
  "get failed",
  "finish lost",
  "finish dropped",
] as const;
type Fault = (typeof FAULTS)[number];

type ProviderPr = {
  number: number;
  html_url: string;
  state: "open" | "closed";
  draft: boolean;
  merged_at: string | null;
  merge_commit_sha: string | null;
  updated_at: string;
  body: string;
  head: { ref: string; sha: string; repo: typeof repository };
  base: { ref: string; repo: typeof repository };
};

type Operation = {
  id: string;
  workspace_id: string;
  session_id: string;
  epoch_id: string;
  checkpoint_run_id: string;
  desired_sha: string;
  source_ref: string;
  expected_head_sha: string | null;
  expected_fence_sha: string | null;
  desired_fence_sha: string;
  claim_id: string | null;
  settled: boolean;
};

/** One GitHub repository and the epoch's database rows; both outlive a failed drain. */
class World {
  refs = new Map<string, string>();
  prs: ProviderPr[] = [];
  desiredSha = "";
  operations: Operation[] = [];
  receipts: { name: string; args: Record<string, unknown> }[] = [];
  faults = new Set<Fault>();
  autoApproval: () => { data: unknown; error: unknown } = () => ({ data: null, error: null });
  /** Overrides the pull request GET, to drive exact observations. */
  observe: (() => ProviderPr) | undefined;
  private minute = 0;
  epoch = {
    id: epochId,
    workspace_id: workspaceId,
    session_id: sessionId,
    repository_full_name: repository.full_name,
    github_repository_id: repository.id,
    base_branch: "main",
    branch_name: epochBranch,
    fence_branch: `refs/wallie/fences/${epochId}`,
    pr_number: null as number | null,
    pr_url: null as string | null,
    pr_state: null as string | null,
    create_attempted: false,
    acknowledged_head_sha: null as string | null,
    acknowledged_fence_sha: null as string | null,
  };

  private fails(fault: Fault) {
    return this.faults.delete(fault);
  }

  private claim() {
    if (this.epoch.pr_state === "closed" || this.epoch.pr_state === "merged") return null;
    let operation = this.operations.find((candidate) => !candidate.settled);
    if (!operation) {
      if (this.epoch.acknowledged_head_sha === this.desiredSha) return null;
      const id = `44444444-4444-4444-8444-${String(this.operations.length).padStart(12, "0")}`;
      operation = {
        id,
        workspace_id: workspaceId,
        session_id: sessionId,
        epoch_id: epochId,
        checkpoint_run_id: runId,
        desired_sha: this.desiredSha,
        source_ref: `refs/wallie/checkpoints/${runId}/${this.desiredSha}`,
        expected_head_sha: this.epoch.acknowledged_head_sha,
        expected_fence_sha: this.epoch.acknowledged_fence_sha,
        desired_fence_sha: fenceSha(
          this.epoch.acknowledged_fence_sha,
          `Wallie canonical publication ${id}\n`,
        ),
        claim_id: null,
        settled: false,
      };
      this.operations.push(operation);
    }
    operation.claim_id = `claim ${++this.minute}`;
    return operation.claim_id;
  }

  private rpc(name: string, args: Record<string, unknown>): { data: unknown; error: unknown } {
    const lost = { data: null, error: { message: "connection lost" } };
    const operation = this.operations.find((candidate) => candidate.id === args.p_operation_id);
    const live = !!operation && !operation.settled && operation.claim_id === args.p_claim_id;
    switch (name) {
      case "claim_session_pr_sync":
        return { data: this.claim(), error: null };
      case "assert_session_pr_sync_claim":
        return { data: live, error: null };
      case "arm_session_pr_creation": {
        const armed = live && !this.epoch.create_attempted && this.epoch.pr_number === null;
        if (armed) this.epoch.create_attempted = true;
        return this.fails("arm lost") ? lost : { data: armed, error: null };
      }
      case "begin_session_pr_sync_observation":
        if (!live || (this.epoch.pr_number ?? args.p_pr_number) !== args.p_pr_number) return lost;
        this.epoch.pr_number = args.p_pr_number as number;
        this.epoch.pr_url = args.p_pr_url as string;
        return { data: observationId, error: null };
      case "finish_session_pr_sync":
      case "finish_session_pr_sync_with_merge": {
        if (!live || this.fails("finish dropped")) return lost;
        this.receipts.push({ name, args });
        operation.settled = true;
        this.epoch.pr_state = args.p_pr_state as string;
        if (args.p_pr_state === "open") {
          this.epoch.acknowledged_head_sha = args.p_observed_head_sha as string;
          this.epoch.acknowledged_fence_sha = args.p_observed_fence_sha as string;
        }
        return this.fails("finish lost") ? lost : { data: true, error: null };
      }
      case "fail_session_pr_sync":
        if (live && args.p_retry_creation_safe && args.p_error_code === "pr_creation_rejected")
          this.epoch.create_attempted = false;
        return { data: live, error: null };
    }
    throw new Error(`Unexpected RPC ${name}`);
  }

  private select(table: string, columns: string): { data: unknown; error: unknown } {
    if (table === "session_pr_operations")
      return { data: { ...this.operations.at(-1) }, error: null };
    if (table === "session_pr_epochs") return { data: { ...this.epoch }, error: null };
    if (table === "sessions" && columns.includes("creator_member_id")) return this.autoApproval();
    const rows: Record<string, unknown> = {
      sessions: { title: "Add the feature", number: 1 },
      workspaces: { slug: "acme" },
      session_git_checkpoints: { artifact_id: "artifact" },
      session_artifacts: { artifact_json: "Done.", stage_slug: "build" },
    };
    return { data: rows[table] ?? null, error: null };
  }

  admin = {
    rpc: (name: string, args: Record<string, unknown> = {}) => ({
      abortSignal: async () => this.rpc(name, args),
    }),
    from: (table: string) => ({
      select: (columns: string) => {
        const query = {
          eq: () => query,
          order: () => query,
          limit: () => query,
          abortSignal: () => query,
          single: () => query,
          maybeSingle: () => query,
          then: <T>(
            resolve: (value: { data: unknown; error: unknown }) => T,
            reject: (reason: unknown) => T,
          ) =>
            Promise.resolve()
              .then(() => this.select(table, columns))
              .then(resolve, reject),
        };
        return query;
      },
    }),
  } as unknown as SupabaseClient<Database>;

  /** The Git commands promotion issues, against `refs`. */
  execGit: GitExecutor = async (args) => {
    const output = (stdout: string) => ({ stdout, stderr: "" });
    switch (args[0]) {
      case "rev-parse":
        return output(this.operations.at(-1)!.desired_sha);
      case "hash-object":
        return output(EMPTY_TREE);
      case "commit-tree": {
        const parent = args.includes("-p") ? args[args.indexOf("-p") + 1]! : null;
        return output(fenceSha(parent, args.at(-1)!));
      }
      case "ls-remote":
        return output(
          args
            .slice(3)
            .flatMap((ref) => (this.refs.has(ref) ? [`${this.refs.get(ref)}\t${ref}`] : []))
            .join("\n"),
        );
      case "push": {
        if (this.fails("push dropped")) throw new Error("connection reset");
        for (const lease of args.filter((arg) => arg.startsWith("--force-with-lease="))) {
          const [ref, expected] = lease.slice("--force-with-lease=".length).split(/:(?=[^:]*$)/);
          if ((this.refs.get(ref!) ?? "") !== expected) throw new Error("stale info");
        }
        for (const update of args.slice(args.findIndex((arg) => arg.startsWith("https:")) + 1)) {
          const [sha, ref] = update.split(/:(.*)/);
          this.refs.set(ref!, sha!);
        }
        if (this.fails("push lost")) throw new Error("connection reset");
        return output("");
      }
    }
    return output("");
  };

  private present(pr: ProviderPr): ProviderPr {
    const head = this.refs.get(`refs/heads/${pr.head.ref}`);
    if (pr.state === "open" && head) pr.head = { ...pr.head, sha: head };
    return pr;
  }

  /** The pull request endpoints. Like GitHub, only an open pull request blocks another POST. */
  fetch = async (url: unknown, init?: RequestInit): Promise<Response> => {
    const { pathname, searchParams } = new URL(String(url));
    const number = Number(/\/pulls\/(\d+)$/.exec(pathname)?.[1]);
    const method = init?.method ?? "GET";
    if (method === "POST") {
      const input = JSON.parse(String(init?.body)) as { head: string; base: string; body: string };
      if (this.fails("create dropped")) throw new Error("connection reset");
      if (this.fails("create refused")) return Response.json({}, { status: 403 });
      if (this.prs.some((pr) => pr.state === "open" && pr.head.ref === input.head))
        return Response.json(
          {
            message: "Validation Failed",
            errors: [
              {
                resource: "PullRequest",
                code: "custom",
                message: `A pull request already exists for acme:${input.head}.`,
              },
            ],
          },
          { status: 422 },
        );
      const created: ProviderPr = {
        number: this.prs.length + 1,
        html_url: `https://github.com/acme/app/pull/${this.prs.length + 1}`,
        state: "open",
        draft: false,
        merged_at: null,
        merge_commit_sha: null,
        updated_at: instant(++this.minute),
        body: input.body,
        head: {
          ref: input.head,
          sha: this.refs.get(`refs/heads/${input.head}`)!,
          repo: repository,
        },
        base: { ref: input.base, repo: repository },
      };
      this.prs.push(created);
      if (this.fails("create lost")) throw new Error("connection reset");
      return Response.json(created, { status: 201 });
    }
    if (Number.isNaN(number)) {
      if (this.fails("find failed")) return Response.json({}, { status: 502 });
      const branch = searchParams.get("head")?.split(":")[1];
      return Response.json(
        this.prs.filter((pr) => pr.head.ref === branch).map((pr) => this.present(pr)),
      );
    }
    if (this.fails("get failed")) return Response.json({}, { status: 502 });
    if (this.observe) return Response.json(this.observe());
    const pr = this.prs[number - 1]!;
    if (method === "PATCH") pr.body = (JSON.parse(String(init?.body)) as { body: string }).body;
    return Response.json(this.present(pr));
  };

  close() {
    for (const pr of this.prs) {
      pr.state = "closed";
      pr.updated_at = instant(++this.minute);
    }
  }

  async drain(faults: readonly Fault[] = []) {
    vi.stubGlobal("fetch", this.fetch);
    mocked.sandbox.mockImplementation(
      (
        _signal: unknown,
        _context: unknown,
        execute: (dependencies: {
          execGit: GitExecutor;
          createWorkspace: () => Promise<SourceGitWorkspace>;
        }) => Promise<unknown>,
      ) =>
        execute({
          execGit: this.execGit,
          createWorkspace: async () => ({
            path: "/tmp/fake",
            writeBundle: async () => {},
            close: async () => {},
          }),
        }),
    );
    this.faults = new Set(faults);
    const result = await drainCanonicalPullRequests(this.admin, { sessionId, limit: 1 });
    this.faults.clear();
    return result;
  }
}

const warn = vi.spyOn(console, "warn");
beforeEach(() => {
  warn.mockImplementation(() => undefined);
  mocked.repository.mockResolvedValue({
    repositoryNumericId: repository.id,
    delivery: { repository_full_name: repository.full_name },
    token: "token",
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("canonical pull request publication", () => {
  // Fix: 4fa14699 (#580)
  it("opens at most one pull request per epoch over any revisions, retries and lost responses, and moves an open one to the last commit", async () => {
    const attempt = fc.record({
      faults: fc.uniqueArray(fc.constantFrom(...FAULTS), { maxLength: 3 }),
      closed: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.array(attempt, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 4 }),
        // A person closes the pull request in a minority of histories.
        fc.integer({ min: 0, max: 3 }),
        async (revisions, closing) => {
          const world = new World();
          let closed = false;
          let unproven = false;
          for (const [index, attempts] of revisions.entries()) {
            world.desiredSha = commitSha(index);
            for (const { faults, closed: close } of attempts) {
              await world.drain(faults);
              expect(world.prs.length).toBeLessThanOrEqual(1);
              // Only these leave the one authorized POST spent with nothing on GitHub.
              unproven ||= world.epoch.create_attempted && world.prs.length === 0;
              if (closing === 0 && close && world.prs.length) {
                world.close();
                closed = true;
              }
            }
          }
          for (let drain = 0; drain <= revisions.length; drain++) await world.drain();
          expect(world.prs.length).toBeLessThanOrEqual(1);
          if (!unproven) expect(world.prs).toHaveLength(1);
          if (!closed && !unproven)
            expect(world.refs.get(`refs/heads/${epochBranch}`)).toBe(world.desiredSha);
        },
      ),
      { numRuns: 150 },
    );
  });

  // Fix: ca5eb529 (#700)
  it("records the fenced observation when the earlier one was open or the fenced one is a merge no older, and otherwise keeps the earlier one", async () => {
    const observation = (head: string) =>
      fc
        .record({
          state: fc.constantFrom("open", "closed", "merged", "merged"),
          minute: fc.integer({ min: 10, max: 14 }),
          draft: fc.constantFrom(false, false, false, true),
          // GitHub can report a merge without its commit, or stamp it after `updated_at`.
          mergeSha: fc.constantFrom(sha1("merge"), sha1("merge"), null),
          mergeLag: fc.constantFrom(0, 0, 0, 1),
        })
        .map(({ state, minute, draft, mergeSha, mergeLag }): ProviderPr => {
          const merged = state === "merged";
          return {
            number: 17,
            html_url: "https://github.com/acme/app/pull/17",
            state: state === "open" ? "open" : "closed",
            draft,
            merged_at: merged ? instant(minute + mergeLag) : null,
            merge_commit_sha: merged ? mergeSha : null,
            updated_at: instant(minute),
            body: "",
            head: { ref: epochBranch, sha: sha1(head), repo: repository },
            base: { ref: "main", repo: repository },
          };
        });
    await fc.assert(
      fc.asyncProperty(observation("prior"), observation("fenced"), async (prior, fenced) => {
        const world = new World();
        world.desiredSha = commitSha(0);
        world.epoch.pr_number = 17;
        world.epoch.pr_url = prior.html_url;
        world.epoch.pr_state = "open";
        const fence = fenceSha(
          null,
          "Wallie canonical publication 44444444-4444-4444-8444-000000000000\n",
        );
        // The refs are already in place, so the only reads are the earlier and the fenced one.
        world.refs.set(`refs/heads/${epochBranch}`, world.desiredSha);
        world.refs.set(world.epoch.fence_branch, fence);
        let fencing = false;
        const { admin } = world;
        const rpc = admin.rpc.bind(admin);
        vi.spyOn(admin, "rpc").mockImplementation(((name: string, args: object) => {
          if (name === "begin_session_pr_sync_observation") fencing = true;
          return (rpc as (name: string, args: object) => unknown)(name, args);
        }) as unknown as typeof rpc);
        world.observe = () => (fencing ? fenced : prior);

        await world.drain();

        const qualifiedMerge =
          fenced.merged_at !== null &&
          fenced.merged_at <= fenced.updated_at &&
          fenced.merge_commit_sha !== null &&
          !fenced.draft &&
          fenced.updated_at >= prior.updated_at;
        const recorded = prior.state === "open" || qualifiedMerge ? fenced : prior;
        expect(world.receipts).toEqual([
          {
            name: qualifiedMerge ? "finish_session_pr_sync_with_merge" : "finish_session_pr_sync",
            args: expect.objectContaining({
              p_pr_state: recorded.merged_at ? "merged" : recorded.state,
              p_pr_head_sha: recorded.head.sha,
              p_pr_updated_at: recorded.updated_at,
              p_is_draft: recorded.draft,
            }),
          },
        ]);
      }),
      { numRuns: 200 },
    );
  });

  // Fix: 2f9e0d55 (#1172)
  it("logs every failed plan auto-approval after a synchronized pull request, without its credentials, and still counts the synchronization", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("error result", "rejection"),
        fc.constantFrom("Error", "plain object"),
        fc.string({ maxLength: 40 }),
        async (delivery, shape, text) => {
          warn.mockClear();
          const world = new World();
          world.desiredSha = commitSha(0);
          const message = `read failed ${text} Authorization: Bearer ${secret}`;
          const error = shape === "Error" ? new Error(message) : { message, code: "XX000" };
          world.autoApproval = () => {
            if (delivery === "rejection") throw error;
            return { data: null, error };
          };
          expect(await world.drain()).toEqual({ processed: 1, failed: 0 });
          expect(warn.mock.calls).toEqual([
            [
              "[canonical-pr] plan auto-approval deferred",
              {
                operationId: world.operations[0]!.id,
                sessionId,
                error: expect.stringContaining("read failed"),
              },
            ],
          ]);
          expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
        },
      ),
      { numRuns: 40 },
    );
  });
});

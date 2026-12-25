import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent } from "@/lib/agent-runner/types";
import type { CreateSessionSandboxInput, SandboxHandle } from "@/lib/sandbox/types";
import type { Database, Tables } from "@/lib/supabase/database.types";

import { processPipelineJob } from "./processor";

type Row = Record<string, unknown>;
type Response = { data: unknown; error: null };

const mocked = vi.hoisted(() => ({ createSandbox: undefined as unknown }));

vi.mock("@/lib/agent-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-runner")>()),
  createAgentRunner: () => ({
    provider: "claude-code",
    requiresSandbox: true,
    start: async function* (): AsyncIterable<AgentEvent> {
      yield { message: "The CLI crashed", type: "error" };
    },
  }),
}));
vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: (request: CreateSessionSandboxInput) =>
    (mocked.createSandbox as (request: CreateSessionSandboxInput) => Promise<SandboxHandle>)(
      request,
    ),
  resolveSandboxImplementation: () => "vercel",
  stopSandboxById: async () => false,
}));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadRequiredWorkspaceSandboxConnection: async () => ({
    connection: { credentials: {}, provider: "vercel", revision: "revision-1" },
    provider: "vercel",
  }),
}));
vi.mock("@/lib/sandbox-capabilities/readiness", () => ({
  assertCurrentSandboxCapabilityCheck: async () => undefined,
}));
vi.mock("@/features/github/sandbox-token", () => ({
  mintSandboxRepositoryToken: async () => "synthetic-token",
}));

const workspace = { workspace_id: "workspace" };
const agentPrompt = "Follow the house style.";
const agentId = "00000000-0000-4000-8000-000000000001";
const promptId = "00000000-0000-4000-8000-000000000002";

const job: Tables<"agent_jobs"> = {
  ...workspace,
  attempt_count: 2,
  claimed_worker_runtime: null,
  created_at: "2026-12-10T10:00:00.000Z",
  dedupe_key: "pipeline:session:active",
  finished_at: null,
  git_continuity_release_revision: null,
  id: "job",
  is_repair: false,
  last_error: null,
  requested_by_member_id: null,
  scheduled_at: null,
  session_id: "session",
  stage_id: "stage",
  stage_name: "Build",
  stage_slug: "build",
  started_at: null,
  status: "running",
  trigger_type: "manual_run",
  updated_at: "2026-12-10T10:00:00.000Z",
};

/** The rows one attempt reads. */
function tables(run: Row, defaultBranch: string | null, gitInputs: Row[]): Record<string, Row[]> {
  return {
    agent_runs: [run],
    factory_agent_prompt_revisions: [
      {
        ...workspace,
        agent_id: agentId,
        factory_id: "factory",
        id: promptId,
        prompt_md: agentPrompt,
        prompt_sha256: createHash("sha256").update(agentPrompt).digest("hex"),
      },
    ],
    github_installations: [
      { ...workspace, id: "installation", installation_id: 42, suspended: false },
    ],
    github_repositories: [
      {
        ...workspace,
        default_branch: defaultBranch,
        default_programming_language: null,
        factory_id: "factory",
        full_name: "acme/app",
        github_installation_id: "installation",
        github_installations: { suspended: false, ...workspace },
        html_url: "https://github.com/acme/app",
        id: "repository",
        is_archived: false,
        private: true,
      },
    ],
    pipeline_stages: [
      {
        ...workspace,
        anyone_can_approve: true,
        approver_member_ids: [],
        archived_at: null,
        description: "",
        id: "stage",
        name: "Build",
        pipeline_id: "pipeline",
        position: 1,
        prompt_template_md: "Build {{session.title}}",
        slug: "build",
      },
    ],
    pipelines: [{ ...workspace, id: "pipeline", operating_rules_md: "" }],
    session_job_git_inputs: gitInputs,
    sessions: [
      {
        ...workspace,
        archived_at: null,
        creator_member_id: "member",
        current_artifact_version: 0,
        current_stage_id: "stage",
        execute_pinned_definition: false,
        execution_purpose: "production",
        factory_definition_revision_id: null,
        factory_id: "factory",
        github_repository_id: "repository",
        id: "session",
        phase_status: "in_progress",
        pipeline_id: "pipeline",
        prompt_md: "Add single sign-on",
        rejection_count: 0,
        specification_stage_id: null,
        title: "Sign-on",
      },
    ],
    workspace_agent_config: [
      { ...workspace, key: "agent_provider", value_json: "claude-code" },
      { ...workspace, key: "max_retries", value_json: 3 },
    ],
  };
}

/** A lazily run PostgREST request over in-memory rows. */
function select(rows: Row[]) {
  let patch: Row | undefined;
  let single = false;
  let matches = rows;
  const value = (row: Row, column: string) =>
    column.split(".").reduce<unknown>((part, key) => (part as Row | undefined)?.[key], row);
  const keep = (test: (row: Row) => boolean) => ((matches = matches.filter(test)), query);
  const query = {
    abortSignal: () => query,
    eq: (column: string, expected: unknown) => keep((row) => value(row, column) === expected),
    in: (column: string, expected: unknown[]) =>
      keep((row) => expected.includes(value(row, column))),
    insert: () => query,
    limit: () => query,
    lt: () => keep(() => false),
    maybeSingle: () => ((single = true), query),
    neq: (column: string, expected: unknown) => keep((row) => value(row, column) !== expected),
    order: () => query,
    select: () => query,
    single: () => ((single = true), query),
    then: (resolve: (value: Response) => unknown, reject: (error: unknown) => unknown) => {
      if (patch) for (const row of matches) Object.assign(row, patch);
      const copies = matches.map((row) => ({ ...row }));
      return Promise.resolve({ data: single ? (copies[0] ?? null) : copies, error: null }).then(
        resolve,
        reject,
      );
    },
    update: (row: Row) => ((patch = row), query),
  };
  return query;
}

const observedSha = "f".repeat(40);
const sandbox: SandboxHandle = {
  exec: async (command) => ({
    exitCode: Promise.resolve(0),
    kill: async () => undefined,
    logs: async function* () {},
    output: async () => ({ stderr: "", stdout: command === "git" ? `${observedSha}\n` : "" }),
  }),
  id: "sandbox",
  readFile: async () => null,
  repoPath: "/vercel/sandbox",
  stop: async () => undefined,
  writeFile: async () => undefined,
};

/** Runs one real attempt whose sandbox comes from `createSandbox`. */
async function runAttempt(input: {
  createSandbox: (request: CreateSessionSandboxInput, run: Row) => Promise<SandboxHandle>;
  defaultBranch?: string | null;
  gitInputs?: Row[];
  signal?: AbortSignal;
}) {
  const run: Row = {
    ...workspace,
    agent_id: agentId,
    agent_prompt_revision_id: promptId,
    attempt_count: 2,
    id: "run",
    sandbox_id: null,
    session_id: "session",
    status: "running",
  };
  const store = tables(run, input.defaultBranch ?? null, input.gitInputs ?? []);
  const lateSandboxes: unknown[] = [];
  const pinnedBranches: unknown[] = [];
  const functions: Record<string, (args: Row) => unknown> = {
    fail_session_job_attempt: () => "error",
    fail_stalled_session_job_attempt: () => "error",
    get_session_execution_budget: () => [],
    get_session_retry_checkpoint: () => [],
    load_attempt_predecessor_approvals: () => [],
    pin_session_job_git_input: (args) => {
      pinnedBranches.push(args.p_base_branch);
      return [{ base_branch: args.p_base_branch, input_ref: null, input_sha: observedSha }];
    },
    record_late_factory_workflow_sandbox: (args) => {
      lateSandboxes.push(args.p_sandbox_id);
      return true;
    },
    record_session_run_usage: () => [{ accepted: true, exhaustion_code: null }],
    start_session_job_attempt: () => "run",
  };
  const admin = {
    from: (table: string) => select((store[table] ??= [])),
    rpc: (name: string, args: Row = {}) => {
      const query = {
        abortSignal: () => query,
        maybeSingle: () => query,
        single: () => query,
        then: (resolve: (value: Response) => unknown) =>
          Promise.resolve({ data: (functions[name] ?? (() => true))(args), error: null }).then(
            resolve,
          ),
      };
      return query;
    },
  } as unknown as SupabaseClient<Database>;
  mocked.createSandbox = (request: CreateSessionSandboxInput) => input.createSandbox(request, run);
  // An attempt that lost its run ends by rejecting.
  await processPipelineJob({ admin, job, signal: input.signal }).catch(() => undefined);
  return { lateSandboxes, pinnedBranches, run };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

/** The Git input an earlier attempt of the job was pinned to. */
const gitInput = (pinned: { base: string; sha: string }, ref: string | null): Row => ({
  ...workspace,
  base_branch: pinned.base,
  input_ref: ref,
  input_sha: pinned.sha,
  job_id: "job",
  repository_full_name: "acme/app",
  repository_id: "repository",
  session_id: "session",
});

describe("the sandbox of an attempt", () => {
  const commit = fc.stringMatching(/^[0-9a-f]{40}$/);
  const branchName = fc.constantFrom("main", "trunk", "develop");

  // Fix: ab8c5f8e (#572)
  it("is requested at the job's pinned commit whatever the default branch is now, and at the default branch only when nothing is pinned", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.record({ base: branchName, ref: fc.boolean(), sha: commit }), { freq: 4 }),
        fc.option(branchName),
        async (pinned, defaultBranch) => {
          const ref = pinned?.ref ? `refs/heads/wallie/checkpoints/${pinned.sha}` : null;
          const started: string[] = [];
          await runAttempt({
            createSandbox: async ({ baseBranch, mode }) => {
              // The provider starts from the named commit, else from the base branch's tip.
              started.push(
                mode?.kind === "checkpoint"
                  ? `${mode.sha} ${mode.ref ?? null}`
                  : `tip of ${baseBranch}`,
              );
              throw new Error("No capacity");
            },
            defaultBranch,
            gitInputs: pinned ? [gitInput(pinned, ref)] : [],
          });
          expect(started).toEqual([
            pinned ? `${pinned.sha} ${ref}` : `tip of ${defaultBranch ?? "main"}`,
          ]);
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: ab8c5f8e (#572)
  it("keeps the base branch its job was pinned with, even if the default branch was renamed since", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(branchName),
        fc.option(branchName),
        async (base, defaultBranch) => {
          const { pinnedBranches } = await runAttempt({
            createSandbox: async () => sandbox,
            defaultBranch,
            gitInputs: base ? [gitInput({ base, sha: observedSha }, null)] : [],
          });
          // The database refuses to pin a job again with another base branch.
          expect(pinnedBranches).toEqual([base ?? defaultBranch ?? "main"]);
        },
      ),
      { numRuns: 40 },
    );
  });

  // Fix: 93d67a05 (#775)
  it("has its id recorded for cleanup even if the attempt was aborted before the provider delivered it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(),
        fc.constantFrom("never", "before delivery", "after delivery"),
        fc.boolean(),
        async (id, aborted, runCanceled) => {
          const attempt = new AbortController();
          const { lateSandboxes, run } = await runAttempt({
            createSandbox: async (request, row) => {
              const abort = () => {
                if (runCanceled) row.status = "canceled";
                attempt.abort(new Error("The attempt was canceled"));
              };
              if (aborted === "before delivery") abort();
              await request.onSandboxCreated?.({ provider: "vercel", sandboxId: id });
              if (aborted === "after delivery") abort();
              request.signal?.throwIfAborted();
              return { ...sandbox, id };
            },
            signal: attempt.signal,
          });
          // A run that was canceled first cannot own the sandbox; the late record does.
          const late = aborted === "before delivery" && runCanceled;
          expect(run.sandbox_id).toBe(late ? null : id);
          expect(lateSandboxes).toEqual(late ? [id] : []);
        },
      ),
      { numRuns: 30 },
    );
  });
});

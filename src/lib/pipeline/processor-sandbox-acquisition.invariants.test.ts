import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent } from "@/lib/agent-runner/types";
import type { CreateSessionSandboxInput, SandboxHandle } from "@/lib/sandbox/types";

import { processPipelineJob } from "./processor";
import { PipelineWorld, type Row } from "./processor-world.fixtures";

const mocked = vi.hoisted(() => ({ createSandbox: undefined as unknown }));

vi.mock("@/lib/agent-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-runner")>()),
  createAgentRunner: () => ({
    provider: "claude-code",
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
  const world = new PipelineWorld();
  const { database, job } = world;
  job.attempt_count = 2;
  world.retainsLateSandbox = true;
  database.rows("github_repositories")[0].default_branch = input.defaultBranch ?? null;
  database.tables.session_job_git_inputs = input.gitInputs ?? [];
  const pinnedBranches: unknown[] = [];
  const { client } = database;
  const rpc = (name: string, args: Row) => {
    if (name === "pin_session_job_git_input") pinnedBranches.push(args.p_base_branch);
    return (client.rpc as (name: string, args: Row) => unknown)(name, args);
  };
  const admin = { ...client, rpc } as unknown as typeof client;
  mocked.createSandbox = (request: CreateSessionSandboxInput) =>
    input.createSandbox(request, world.run!);
  // An attempt that lost its run ends by rejecting.
  await processPipelineJob({ admin, job, signal: input.signal }).catch(() => undefined);
  return { lateSandboxes: world.retainedSandboxes, pinnedBranches, run: world.run! };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

/** The Git input an earlier attempt of the job was pinned to. */
const gitInput = (pinned: { base: string; sha: string }, ref: string | null): Row => ({
  workspace_id: "ws-1",
  base_branch: pinned.base,
  input_ref: ref,
  input_sha: pinned.sha,
  job_id: "job-1",
  repository_full_name: "acme/widgets",
  repository_id: "repo-1",
  session_id: "sess-1",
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

import type { SupabaseClient } from "@supabase/supabase-js";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentEvent } from "@/lib/agent-runner/types";
import type { SandboxHandle } from "@/lib/sandbox/types";
import type { Database } from "@/lib/supabase/database.types";

import { processPipelineJob } from "./processor";
import { PipelineWorld, type Row } from "./processor-world.fixtures";

type Fault = "refused" | "lost response";
/** A provider or database call; `fault` may refuse it, or lose its response after it took effect. */
type Call = <T>(name: string, work: () => T) => Promise<T>;

const providers = vi.hoisted(() => ({
  createSandbox: undefined as unknown,
  events: undefined as unknown,
  publish: undefined as unknown,
}));

vi.mock("@/lib/agent-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agent-runner")>()),
  createAgentRunner: () => ({
    provider: "claude-code",
    start: providers.events,
  }),
}));
vi.mock("@/lib/sandbox", () => ({
  createSessionSandbox: (input: unknown) =>
    (providers.createSandbox as (input: unknown) => Promise<SandboxHandle>)(input),
  resolveSandboxImplementation: () => "vercel",
  stopSandboxById: async () => undefined,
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
vi.mock("@/lib/sandbox/checkout", async (original) => ({
  ...(await original<typeof import("@/lib/sandbox/checkout")>()),
  checkoutSandboxCheckpoint: async () => undefined,
}));
vi.mock("./auto-approve-plan", () => ({ maybeAutoApprovePlanStage: async () => undefined }));
vi.mock("./canonical-pr-publisher", () => ({
  drainCanonicalPullRequests: async () => ({ failed: 0 }),
}));
vi.mock("./checkpoint-publication", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./checkpoint-publication")>()),
  publishSessionCheckpoint: () => (providers.publish as () => Promise<string>)(),
}));

const RECORD = "select prepare_run_source_and_checkpoint_publication";
const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
type Response = { data: unknown; error: { code?: string; message: string } | null };

/** A lazily run PostgREST request over in-memory rows; every faulted call resolves to an error. */
function request(call: Call, name: () => string, work: (rows: Row[]) => unknown, rows: Row[]) {
  let kind = "select";
  let patch: Row = {};
  let single = false;
  const filters: Array<(row: Row) => boolean> = [];
  const value = (row: Row, column: string) =>
    column.split(".").reduce<unknown>((part, key) => (part as Row | undefined)?.[key], row);
  const respond = (): Promise<Response> =>
    call(`${kind} ${name()}`, () => {
      if (kind === "insert") return void rows.push(patch);
      const matches = rows.filter((row) => filters.every((filter) => filter(row)));
      if (kind === "update") for (const row of matches) Object.assign(row, patch);
      return work(single ? matches.slice(0, 1) : matches);
    }).then(
      (data) => ({
        data: single && Array.isArray(data) ? ((data[0] as Row | undefined) ?? null) : data,
        error: null,
      }),
      () => ({ data: null, error: { code: "08006", message: "Connection lost" } }),
    );
  const query = {
    abortSignal: () => query,
    eq: (column: string, expected: unknown) => {
      filters.push((row) => value(row, column) === expected);
      return query;
    },
    in: (column: string, expected: unknown[]) => {
      filters.push((row) => expected.includes(value(row, column)));
      return query;
    },
    insert: (row: Row) => ((kind = "insert"), (patch = row), query),
    limit: () => query,
    lt: () => (filters.push(() => false), query),
    maybeSingle: () => ((single = true), query),
    neq: (column: string, expected: unknown) => {
      filters.push((row) => value(row, column) !== expected);
      return query;
    },
    order: () => query,
    select: () => query,
    single: () => ((single = true), query),
    // PostgREST requests run when awaited.
    then: (resolve: (value: Response) => unknown, reject: (error: unknown) => unknown) =>
      respond().then(resolve, reject),
    update: (row: Row) => ((kind = "update"), (patch = row), query),
  };
  return query;
}

type Attempt = {
  events: AgentEvent[];
  /** Fault of each call made after the agent reported completed work. */
  faults: (name: string, index: number) => Fault | null | undefined;
  publication: "adopted" | "pending" | "stale";
};

/** Runs one real attempt and reports where the agent's work is left. */
async function runAttempt(attempt: Attempt) {
  const seen = {
    calls: [] as string[],
    /** The database confirmed to the worker that it holds the source. */
    durable: false,
    failures: [] as string[],
    published: false,
    stopped: false,
  };
  let completed = false;
  let sequence = 0;
  const call: Call = async (name, work) => {
    const fault = completed ? attempt.faults(name, sequence++) : null;
    if (completed) seen.calls.push(fault ? `${name} (${fault})` : name);
    if (fault === "refused") throw new Error("Connection refused");
    const result = work();
    if (fault === "lost response") throw new Error("Connection lost");
    if (name === RECORD) seen.durable = true;
    return result;
  };
  const { database, job } = new PipelineWorld();
  const [prompt] = database.rows("factory_agent_prompt_revisions");
  const run: Row = {
    agent_id: prompt.agent_id,
    agent_prompt_revision_id: prompt.id,
    attempt_count: 1,
    id: "run-1",
    sandbox_id: null,
    session_id: "sess-1",
    status: "running",
    workspace_id: "ws-1",
  };
  database.rows("agent_runs").push(run);
  const fail = (args: Row) => {
    seen.failures.push(String(args.p_error));
    return "error";
  };
  const functions: Record<string, (args: Row) => unknown> = {
    fail_session_job_attempt: fail,
    fail_stalled_session_job_attempt: fail,
    get_session_execution_budget: () => [],
    get_session_retry_checkpoint: () => [],
    load_attempt_predecessor_approvals: () => [],
    pin_session_job_git_input: () => [
      {
        base_branch: "main",
        input_ref: null,
        input_sha: baseSha,
        repository_full_name: "acme/widgets",
        repository_id: "repo-1",
      },
    ],
    record_session_run_usage: () => [{ accepted: true, exhaustion_code: null }],
    start_session_job_attempt: () => run.id,
  };
  const admin = {
    from: (table: string) =>
      request(
        call,
        () => table,
        (rows) => rows.map((row) => ({ ...row })),
        database.rows(table),
      ),
    rpc: (name: string, args: Row = {}) =>
      request(
        call,
        () => name,
        () => (functions[name] ?? (() => true))(args),
        [],
      ),
    storage: {
      from: () => ({
        upload: () =>
          call("upload", () => ({ data: {}, error: null })).catch((error: unknown) => ({
            data: null,
            error,
          })),
      }),
    },
  } as unknown as SupabaseClient<Database>;

  const bundle = Buffer.from("# v2 git bundle\nsynthetic work");
  const captured = `BUNDLE\n${headSha}\n${bundle.length}\n${bundle.toString("base64")}`;
  const sandbox: SandboxHandle = {
    exec: (command) =>
      call(`exec ${command}`, () => ({
        exitCode: Promise.resolve(0),
        kill: async () => undefined,
        logs: async function* () {},
        output: async () => ({
          stderr: "",
          stdout: command === "git" ? `${baseSha}\n` : command === "bash" ? captured : "",
        }),
      })),
    id: "sandbox",
    readFile: async () => null,
    repoPath: "/vercel/sandbox",
    stop: async () => {
      seen.stopped = true;
    },
    writeFile: (path) => call(`write ${path}`, () => undefined),
  };
  providers.createSandbox = async (input: {
    onSandboxCreated?: (created: { provider: string; sandboxId: string }) => Promise<void>;
  }) => {
    await input.onSandboxCreated?.({ provider: "vercel", sandboxId: sandbox.id });
    return sandbox;
  };
  providers.events = async function* () {
    for (const event of attempt.events) {
      if (event.type === "completion") completed = true;
      yield event;
    }
  };
  providers.publish = () =>
    call("publish", () => {
      seen.published = true;
      return attempt.publication;
    });
  // The worker leaves an attempt whose failure could not be recorded to stall recovery.
  await processPipelineJob({ admin, job }).catch(() => undefined);
  return seen;
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

const completion: AgentEvent = {
  finalOutput: "The deliverable",
  summary: "Done",
  taskComplete: true,
  type: "completion",
};
const fault = fc.option(fc.constantFrom<Fault>("refused", "lost response"), { nil: null, freq: 2 });
const attempts = fc.record<Attempt>({
  events: fc
    .array(
      fc.constantFrom<AgentEvent>(
        { text: "One more note", type: "text" },
        { type: "usage", usage: { inputTokens: 5, outputTokens: 1 } },
        completion,
        { message: "The CLI crashed", type: "error" },
      ),
      { maxLength: 2 },
    )
    .map((later) => [completion, ...later]),
  // Either one call fails, or any mix of calls does.
  faults: fc
    .oneof(
      fc
        .tuple(fc.nat({ max: 24 }), fc.constantFrom<Fault>("refused", "lost response"))
        .map(([index, kind]) => [...Array<null>(index).fill(null), kind]),
      fc.array(fault, { maxLength: 24 }),
    )
    .map((faults) => (_name: string, index: number) => faults[index]),
  publication: fc.constantFrom("adopted", "pending", "stale"),
});

describe("an attempt whose agent completed changed source", () => {
  // Fix: 5ed4d0b8 (#562)
  it("stops its sandbox or publishes an artifact only once the database confirmed it holds the source, whichever calls fail", async () => {
    await fc.assert(
      fc.asyncProperty(attempts, async (attempt) => {
        const seen = await runAttempt(attempt);
        const trail = seen.calls.join("\n");
        expect(seen.stopped, trail).toBe(seen.durable);
        if (seen.published) expect(seen.durable, trail).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  // Fix: bc3d6577 (#985)
  it("records which preservation stage failed, and none of the provider's own text", async () => {
    const stages = { "exec mkdir": "capture", "exec bash": "capture", [RECORD]: "prepare" };
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...Object.entries(stages)),
        fc.constantFrom<Fault>("refused", "lost response"),
        attempts,
        async ([failing, stage], fault, attempt) => {
          const seen = await runAttempt({
            ...attempt,
            events: [completion],
            faults: (name) => (name === failing ? fault : null),
          });
          expect(seen.failures).toEqual([
            expect.stringMatching(
              new RegExp(
                `could not be recorded.* Diagnostic: stage=${stage} failure=[a-z-]+( |\\.)`,
              ),
            ),
          ]);
          expect(seen.failures[0]).not.toContain("Connection");
        },
      ),
      { numRuns: 60 },
    );
  });
});

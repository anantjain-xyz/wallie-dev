import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkerAttemptDeadlineError } from "@/lib/pipeline/worker-attempt-deadline";
import { redactedLogError } from "@/lib/worker/log-error";

import { dispatchWork, ensureWorkflow, recoverAttempt } from "./dispatch";

type Admin = Parameters<typeof dispatchWork>[0];
type Bindings = Parameters<typeof dispatchWork>[1];
type Answer = { data: unknown; error: null | { message: string; code: string } };

const PAST = "2020-01-01T00:00:00Z";
const FUTURE = "2999-01-01T00:00:00Z";
const job = { job_id: "job", attempt_count: 2, workflow_id: "job-2", deadline_at: FUTURE };
const auth = { flow_id: "flow", claim_token: "token", workflow_id: "auth" };

/** One unit of dispatch work and what the database says about it. */
const jobStates = {
  live: { dispatch: job, job: { status: "running", attempt_count: 2 } },
  obsolete: { dispatch: job, job: { status: "queued", attempt_count: 2 } },
  "expired after publishing": {
    dispatch: { ...job, deadline_at: PAST },
    job: { status: "running", attempt_count: 2 },
    run: { id: "run", status: "success", workspace_id: "workspace", session_id: "session" },
  },
  "expired while running": {
    dispatch: { ...job, deadline_at: PAST },
    job: { status: "running", attempt_count: 2 },
    run: { id: "run", status: "running", workspace_id: "workspace", session_id: "session" },
  },
};
const authStates = {
  live: { claimed_by: "token", status: "processing", expires_at: FUTURE },
  obsolete: { claimed_by: "another", status: "processing", expires_at: FUTURE },
};

interface World {
  rows: Record<string, unknown>;
  /** Consumed by the claim RPCs. */
  claims: Record<string, unknown[]>;
}
const worlds: [string, (world: World) => void][] = (["pending", "claimed"] as const).flatMap(
  (source) => [
    ...Object.entries(jobStates).map(([name, state]): [string, (world: World) => void] => [
      `${source} job, ${name}`,
      (world) => {
        if (source === "pending") world.rows.worker_dispatches = [state.dispatch];
        else world.claims.claim_next_worker_dispatch = [state.dispatch];
        world.rows.agent_jobs = state.job;
        world.rows.agent_runs = "run" in state ? state.run : null;
      },
    ]),
    ...Object.entries(authStates).map(([name, state]): [string, (world: World) => void] => [
      `${source} sign-in, ${name}`,
      (world) => {
        if (source === "pending") world.rows.worker_auth_dispatches = [auth];
        else world.claims.claim_next_worker_auth_dispatch = [auth];
        world.rows.cursor_auth_flows = state;
      },
    ]),
  ],
);

/** Runs `work` against `world`, failing its `failAt`th database or Workflow call with `message`. */
function connect(setUp: (world: World) => void, failAt: number, message: string) {
  const world: World = { rows: {}, claims: {} };
  setUp(world);
  const calls: string[] = [];
  const attempt = (name: string) => calls.push(name) - 1 === failAt;
  const query = (table: string) => {
    let verb = "select";
    const answer = async (): Promise<Answer> =>
      attempt(`${table} ${verb}`)
        ? { data: null, error: { message, code: "57014" } }
        : { data: verb === "select" ? (world.rows[table] ?? null) : null, error: null };
    const chain: Record<string, unknown> = {
      select: () => chain,
      update: () => ((verb = "update"), chain),
      delete: () => ((verb = "delete"), chain),
      eq: () => chain,
      is: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: answer,
      then: (resolve: (value: Answer) => unknown, reject: (reason: unknown) => unknown) =>
        answer().then(resolve, reject),
    };
    return chain;
  };
  const rpc = async (name: string): Promise<Answer> => {
    if (attempt(name)) return { data: null, error: { message, code: "57014" } };
    if (name.startsWith("claim_"))
      return { data: [world.claims[name]?.shift()].filter(Boolean), error: null };
    return { data: name === "complete_session_job_attempt" ? true : "error", error: null };
  };
  const workflow = {
    create: async () => {
      if (attempt("workflow create")) throw new Error(message);
    },
    get: async () => ({ status: async () => ({ status: "unknown" }) }),
  };
  return {
    admin: { from: query, rpc } as unknown as Admin,
    bindings: { attempts: workflow, auth: workflow } as Bindings,
    calls,
  };
}

function causeMessages(error: unknown): string[] {
  if (!error || typeof error !== "object" || !("message" in error)) return [];
  return [String(error.message), ...causeMessages("cause" in error ? error.cause : undefined)];
}

const reason = fc
  .stringMatching(/^[a-z]{4,10} [a-z]{4,10}$/)
  .map((words) => `database said ${words}`);
const token = fc.stringMatching(/^ghs_[A-Za-z0-9]{36}$/);

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  error = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("Cloudflare dispatch failures", () => {
  const work = [
    ...worlds.map(([name, setUp]) => ({
      name,
      setUp,
      run: (admin: Admin, bindings: Bindings) =>
        dispatchWork(admin, bindings, { maxConcurrent: 2, timeoutMs: 60_000 }),
    })),
    ...(["running", "success"] as const).map((status) => ({
      name: `interrupted attempt whose run is ${status}`,
      setUp: (world: World) => {
        world.rows.agent_runs = { ...jobStates["expired while running"].run, status };
      },
      run: (admin: Admin) => recoverAttempt(admin, "job", 2, "Workflow interrupted."),
    })),
    {
      name: "interrupted attempt without a run",
      setUp: (world: World) => {
        world.rows.agent_jobs = { workspace_id: "workspace" };
      },
      run: (admin: Admin) => recoverAttempt(admin, "job", 2, "Workflow interrupted."),
    },
  ];

  // Fix: 2f9e0d55 (#1172)
  it("reports the underlying reason of any failed database call or unconfirmed Workflow creation, without its credentials, for every kind of dispatch work", async () => {
    await fc.assert(
      fc.asyncProperty(reason, token, async (words, secret) => {
        for (const { name, setUp, run } of work) {
          const healthy = connect(setUp, -1, "");
          await run(healthy.admin, healthy.bindings);
          expect(warn).not.toHaveBeenCalled();
          expect(healthy.calls.length).toBeGreaterThan(0);

          for (const [failAt, call] of healthy.calls.entries()) {
            const { admin, bindings } = connect(
              setUp,
              failAt,
              `${words}; Authorization: Bearer ${secret}`,
            );
            // A failure reaches its caller as a rejection or the log as a warning.
            const rejection = await run(admin, bindings).then(
              () => [],
              (failure: unknown) => causeMessages(failure),
            );
            const logged = warn.mock.calls.map((line: unknown[]) => JSON.stringify(line)).join();
            warn.mockClear();
            expect(rejection.join() + logged, `${name}: ${call}`).toContain(words);
            expect(logged).not.toContain(secret);
          }
        }
      }),
      { numRuns: 10 },
    );
  });

  it("reports why a Workflow could not be created and why it could not be looked up, without their credentials", async () => {
    await fc.assert(
      fc.asyncProperty(reason, reason, token, async (create, lookup, secret) => {
        for (const found of ["no instance", "no status"]) {
          const failLookup = async () => {
            throw new Error(`lookup: ${lookup}; token ${secret}`);
          };
          const failure = await ensureWorkflow(
            {
              create: async () => {
                throw new Error(`create: ${create}; token ${secret}`);
              },
              get: found === "no instance" ? failLookup : async () => ({ status: failLookup }),
            },
            "job-2",
            {},
          ).then(
            () => undefined,
            (error: unknown) => error,
          );
          const logged = redactedLogError(failure);
          expect(logged).toContain(`create: ${create}`);
          expect(logged).toContain(`lookup: ${lookup}`);
          expect(logged).not.toContain(secret);
        }
      }),
      { numRuns: 20 },
    );
  });

  // Fix: 41a704a8 (#1163)
  it("emits exactly one recovery event when it acknowledges an attempt that published, and none otherwise", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constant("success"),
          fc.constantFrom("queued", "started", "running", "error", "canceled", null),
        ),
        fc.constantFrom(true, false, null),
        fc.boolean(),
        fc.uuid(),
        fc.integer({ min: 1, max: 9 }),
        async (status, acknowledged, deadline, jobId, attemptCount) => {
          warn.mockClear();
          error.mockClear();
          const { admin } = connect(
            (world) => {
              world.rows.agent_runs = status && {
                id: "run",
                status,
                workspace_id: "workspace",
                session_id: "session",
              };
            },
            -1,
            "",
          );
          vi.spyOn(admin, "rpc").mockImplementation(((name: string) =>
            Promise.resolve({
              data: name === "complete_session_job_attempt" ? acknowledged : "error",
              error: null,
            })) as never);
          await recoverAttempt(
            admin,
            jobId,
            attemptCount,
            deadline ? new WorkerAttemptDeadlineError("Deadline passed.") : "Interrupted.",
          );
          const events = [...warn.mock.calls, ...error.mock.calls]
            .map((line: unknown[]) => JSON.parse(String(line[0])) as Record<string, unknown>)
            .map(({ event, jobId, attemptCount, runId, origin }) => ({
              event,
              jobId,
              attemptCount,
              runId,
              origin,
            }));
          expect(events).toEqual(
            status === "success" && acknowledged === true
              ? [
                  {
                    event: "publication_ack_recovered",
                    jobId,
                    attemptCount,
                    runId: "run",
                    origin: "cloudflare-dispatch",
                  },
                ]
              : [],
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});

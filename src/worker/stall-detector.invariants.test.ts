import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Provider calls and the encrypted provider connection are the only things replaced.
const provider = vi.hoisted(() => ({
  stopSandboxById: vi.fn(),
  loadWorkspaceSandboxConnection: vi.fn(),
}));
vi.mock("@/lib/sandbox", () => ({ stopSandboxById: provider.stopSandboxById }));
vi.mock("@/lib/sandbox-connections/server", () => ({
  loadWorkspaceSandboxConnection: provider.loadWorkspaceSandboxConnection,
}));

import { sweepStalledRuns } from "./stall-detector";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DEFAULT_TIMEOUT = 5 * MINUTE;
const DEFAULT_RETRIES = 3;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const CLAIMED = ["started", "running"];
const ACTIVE = ["queued", "started", "running"];
const JOB_STATUSES = ["queued", "started", "running", "success", "error", "canceled"] as const;
const RUN_STATUSES = JOB_STATUSES;

type Row = Record<string, unknown>;
type Read = { table: string; filters: ReadonlyMap<string, unknown>; nth: number };
type Request = { rpc: string; job: string; attempt: number; run: string | undefined };

/** The tables and the two ownership RPCs the sweep uses, with PostgREST's filters and 1000-row cap. */
function database(
  rows: Record<string, Row[]>,
  options: {
    failsRead?: (read: Read) => boolean;
    beforeCall?: (call: number) => void;
    /** false: retires a job in any status, so only the sweep's own choice protects it. */
    fencesJobStatus?: boolean;
  } = {},
) {
  const requests: Request[] = [];
  const retiredRuns: string[] = [];
  const messages: Row[] = [];
  const failedReads: Read[] = [];
  const readsOf = new Map<string, number>();
  let calls = 0;
  const table = (name: string) => (rows[name] ??= []);

  const admin = {
    from: (name: string) => ({
      insert: async (row: Row) => {
        options.beforeCall?.(calls++);
        if (name !== "agent_run_messages") throw new Error(`Unexpected write to ${name}`);
        messages.push(row);
        return { error: null };
      },
      select: () => {
        const filters = new Map<string, unknown>();
        const tests: Array<(row: Row) => boolean> = [];
        let sort: string | undefined;
        let range: [number, number] = [0, Infinity];
        const read = async () => {
          options.beforeCall?.(calls++);
          const nth = readsOf.get(name) ?? 0;
          readsOf.set(name, nth + 1);
          if (options.failsRead?.({ table: name, filters, nth })) {
            failedReads.push({ table: name, filters, nth });
            return { data: null, error: { message: "Injected read failure" } };
          }
          const selected = table(name).filter((row) => tests.every((test) => test(row)));
          if (sort) {
            const key = sort;
            selected.sort((a, b) => (String(a[key]) < String(b[key]) ? -1 : 1));
          }
          const page = selected.slice(range[0], Math.min(range[1] + 1, range[0] + 1_000));
          return { data: page.map((row) => ({ ...row })), error: null };
        };
        const query = {
          eq(column: string, value: unknown) {
            filters.set(column, value);
            tests.push((row) => row[column] === value);
            return query;
          },
          in(column: string, values: readonly unknown[]) {
            const wanted = new Set(values);
            tests.push((row) => wanted.has(row[column]));
            return query;
          },
          gte(column: string, value: string) {
            tests.push((row) => String(row[column]) >= value);
            return query;
          },
          order(column: string) {
            sort = column;
            return query;
          },
          range(from: number, to: number) {
            range = [from, to];
            return query;
          },
          async maybeSingle() {
            const { data, error } = await read();
            return { data: data?.[0] ?? null, error };
          },
          then: (resolve: (value: Awaited<ReturnType<typeof read>>) => void) =>
            read().then(resolve),
        };
        return query;
      },
    }),
    rpc: async (
      rpc: string,
      args: {
        p_job_id: string;
        p_attempt_count: number;
        p_run_id?: string;
        p_retry?: boolean;
        p_max_retries?: number;
      },
    ) => {
      options.beforeCall?.(calls++);
      requests.push({ rpc, job: args.p_job_id, attempt: args.p_attempt_count, run: args.p_run_id });
      const job = table("agent_jobs").find((row) => row.id === args.p_job_id);
      const runs = table("agent_runs").filter((row) => row.agent_job_id === args.p_job_id);
      const run = runs.find((row) => row.id === args.p_run_id);
      const current = (row: Row) => row.attempt_count === args.p_attempt_count;
      const owned =
        job !== undefined &&
        current(job) &&
        (options.fencesJobStatus === false || CLAIMED.includes(String(job.status))) &&
        (args.p_run_id === undefined ? !runs.some(current) : run !== undefined && current(run));
      if (rpc === "complete_session_job_attempt") {
        if (!owned || run?.status !== "success") return { data: false, error: null };
        job.status = "success";
        return { data: true, error: null };
      }
      if (rpc !== "fail_stalled_session_job_attempt") throw new Error(`Unexpected RPC ${rpc}`);
      if (!owned || (run && !ACTIVE.includes(String(run.status))))
        return { data: "stale", error: null };
      for (const row of run ? [run] : runs) {
        if (!run && (row.attempt_count !== null || !ACTIVE.includes(String(row.status)))) continue;
        row.status = "error";
        retiredRuns.push(String(row.id));
      }
      job.status =
        args.p_retry && args.p_attempt_count < (args.p_max_retries ?? 0) ? "queued" : "error";
      return { data: job.status, error: null };
    },
  };
  return { admin: admin as never, requests, retiredRuns, messages, failedReads, rows };
}

const secondsArb = fc.integer({ min: 0, max: 600 }).map((seconds) => seconds * SECOND);
const timeoutArb = fc.constantFrom(MINUTE, 30 * MINUTE, 120 * MINUTE);
const retriesArb = fc.integer({ min: 0, max: 5 });

const jobArb = fc.record({
  workspace: fc.nat(2),
  status: fc.constantFrom<(typeof JOB_STATUSES)[number]>("started", "running"),
  attempt: fc.integer({ min: 1, max: 6 }),
  advertised: fc.oneof({ arbitrary: fc.constant(false), weight: 5 }, fc.boolean()),
  pinned: fc.option(fc.record({ timeout: timeoutArb, retries: retriesArb }), { nil: null }),
  /** Whether this attempt's own last sign of life is past its stall timeout, and by how much. */
  overdue: fc.oneof({ arbitrary: fc.constant(true), weight: 2 }, fc.constant(false)),
  margin: secondsArb,
  /** The run of the current attempt, or null for a claim that never started one. */
  run: fc.option(
    fc.record({
      status: fc.oneof(
        { arbitrary: fc.constantFrom<(typeof RUN_STATUSES)[number]>(...RUN_STATUSES), weight: 1 },
        { arbitrary: fc.constant<(typeof RUN_STATUSES)[number]>("running"), weight: 2 },
      ),
      hasActivity: fc.boolean(),
      hasSandbox: fc.boolean(),
      publication: fc.constantFrom("none", "none", "live", "expired"),
    }),
    { nil: null, freq: 3 },
  ),
  /** Runs of other attempts; attempt 0 stands for a legacy run without an attempt number. */
  history: fc.uniqueArray(
    fc.record({
      attempt: fc.nat(5),
      status: fc.constantFrom<(typeof RUN_STATUSES)[number]>(...RUN_STATUSES),
      age: fc.integer({ min: 0, max: 200 }).map((minutes) => minutes * MINUTE),
    }),
    { maxLength: 3, selector: (run) => run.attempt },
  ),
});
type JobSpec = typeof jobArb extends fc.Arbitrary<infer T> ? T : never;
const stalledJobArb = jobArb.map(
  (job): JobSpec => ({
    ...job,
    advertised: false,
    overdue: true,
    run: job.run && { ...job.run, status: "running", hasSandbox: true, publication: "none" },
  }),
);

const settingsArb = fc.array(
  fc.record({
    timeout: fc.option(timeoutArb, { nil: null }),
    retries: fc.option(retriesArb, { nil: null }),
  }),
  { minLength: 3, maxLength: 3 },
);
type Settings = typeof settingsArb extends fc.Arbitrary<infer T> ? T : never;

/** Database rows for generated jobs, with what each job's own attempt calls for. */
function world(specs: JobSpec[], settings: Settings) {
  const rows: Record<string, Row[]> = {
    agent_jobs: [],
    agent_runs: [],
    session_checkpoint_publications: [],
    pinned_job_recovery_settings: [],
    workspace_agent_config: settings.flatMap(({ timeout, retries }, index) => [
      ...(timeout === null
        ? []
        : [{ workspace_id: `ws-${index}`, key: "stall_timeout_ms", value_json: timeout }]),
      ...(retries === null
        ? []
        : [{ workspace_id: `ws-${index}`, key: "max_retries", value_json: retries }]),
    ]),
    worker_heartbeats: [],
  };
  const jobs = specs.map((spec, index) => {
    // Ids sort in a different order than the rows are stored in.
    const id = String((index * 7_919 + 13) % 10_007).padStart(5, "0");
    const timeout = spec.pinned?.timeout ?? settings[spec.workspace]!.timeout ?? DEFAULT_TIMEOUT;
    const retries = spec.pinned?.retries ?? settings[spec.workspace]!.retries ?? DEFAULT_RETRIES;
    const age = spec.overdue ? timeout + spec.margin : Math.max(0, timeout - SECOND - spec.margin);
    const job = `job-${id}`;
    const workspace_id = `ws-${spec.workspace}`;
    rows.agent_jobs!.push({
      id: job,
      workspace_id,
      session_id: `session-${id}`,
      status: spec.status,
      attempt_count: spec.attempt,
      started_at: ago(spec.run ? age + 300 * MINUTE : age),
      created_at: ago(age + 600 * MINUTE),
    });
    const addRun = (name: string, run: Row) =>
      rows.agent_runs!.push({
        id: `run-${name}`,
        agent_job_id: job,
        workspace_id,
        source_recovery_required: false,
        sandbox_id: `sandbox-${name}`,
        sandbox_provider: "vercel",
        sandbox_connection_revision: "revision-1",
        sandbox_vercel_project_id: null,
        sandbox_vercel_team_id: null,
        ...run,
      });
    for (const old of spec.history) {
      if (old.attempt >= spec.attempt) continue;
      addRun(`${id}-${old.attempt}`, {
        attempt_count: old.attempt || null,
        status: old.status,
        created_at: ago(old.age + MINUTE),
        last_activity_at: ago(old.age),
      });
    }
    const run = spec.run ? `run-${id}-current` : undefined;
    if (spec.run) {
      addRun(`${id}-current`, {
        attempt_count: spec.attempt,
        status: spec.run.status,
        created_at: ago(spec.run.hasActivity ? age + 300 * MINUTE : age),
        last_activity_at: spec.run.hasActivity ? ago(age) : null,
        ...(spec.run.hasSandbox ? {} : { sandbox_id: null }),
      });
      if (spec.run.publication !== "none")
        rows.session_checkpoint_publications!.push({
          run_id: run,
          job_id: job,
          attempt_count: spec.attempt,
          workspace_id,
          status: "pending",
          deadline_at: ago(spec.run.publication === "live" ? -MINUTE : MINUTE),
        });
    }
    if (spec.advertised)
      rows.worker_heartbeats!.push({ active_job_ids: [job], last_heartbeat_at: ago(SECOND) });
    if (spec.pinned)
      rows.pinned_job_recovery_settings!.push({
        job_id: job,
        stall_timeout_ms: spec.pinned.timeout,
        max_retries: spec.pinned.retries,
      });
    const abandoned = CLAIMED.includes(spec.status) && !spec.advertised;
    return {
      spec,
      id: job,
      run,
      age,
      timeout,
      retries,
      published: abandoned && spec.run?.status === "success",
      stalled:
        abandoned &&
        spec.overdue &&
        (!spec.run || (ACTIVE.includes(spec.run.status) && spec.run.publication !== "live")),
    };
  });
  return { rows, jobs };
}

const statusOf = (rows: Record<string, Row[]>, job: string) =>
  rows.agent_jobs!.find((row) => row.id === job)!.status;
const sorted = (values: Iterable<unknown>) => [...values].map(String).sort();
const failRequests = (requests: Request[]) =>
  requests.flatMap(({ rpc, job }) => (rpc === "fail_stalled_session_job_attempt" ? [job] : []));
const stoppedSandboxes = () => provider.stopSandboxById.mock.calls.map(([id]) => id as string);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function resetProvider() {
  provider.stopSandboxById.mockReset().mockResolvedValue(true);
  provider.loadWorkspaceSandboxConnection
    .mockReset()
    .mockResolvedValue({ connection: { provider: "vercel", revision: "revision-1" } });
}

describe("stall sweep", () => {
  // Fix: 04fd262f (#42)
  it("requeues a stalled attempt while attempts used are below its retry limit, and ends the job otherwise", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(stalledJobArb, { minLength: 1, maxLength: 6 }),
        settingsArb,
        async (specs, settings) => {
          resetProvider();
          const { rows, jobs } = world(specs, settings);
          await sweepStalledRuns(database(rows).admin, DEFAULT_TIMEOUT);
          expect(
            jobs.map((job) => statusOf(rows, job.id)),
            "job statuses after the sweep",
          ).toEqual(jobs.map((job) => (job.spec.attempt < job.retries ? "queued" : "error")));
        },
      ),
      { numRuns: 150, includeErrorInReport: true },
    );
  });

  // Fix: 575740cd (#168)
  it("recovers every stalled attempt in one sweep, however many jobs and runs are active", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.constantFrom(99, 100, 101, 199, 200, 201), fc.integer({ min: 0, max: 230 })),
        fc.array(jobArb, { minLength: 1, maxLength: 7 }),
        settingsArb,
        async (count, pattern, settings) => {
          resetProvider();
          const specs = Array.from(
            { length: count },
            (_, index) => pattern[index % pattern.length]!,
          );
          const { rows, jobs } = world(specs, settings);
          await sweepStalledRuns(database(rows).admin, DEFAULT_TIMEOUT);
          const missed = jobs.filter(
            (job) => job.stalled && CLAIMED.includes(String(statusOf(rows, job.id))),
          );
          expect(
            missed.map((job) => job.id),
            "stalled attempts left behind",
          ).toEqual([]);
        },
      ),
      { numRuns: 60, includeErrorInReport: true },
    );
  });

  // Fix: 575740cd (#168)
  it("leaves a job that is not claimed, and its runs, unchanged however old they are", async () => {
    const anyStatusArb = fc
      .tuple(jobArb, fc.constantFrom(...JOB_STATUSES))
      .map(([job, status]): JobSpec => ({ ...job, status }));
    await fc.assert(
      fc.asyncProperty(
        fc.array(anyStatusArb, { minLength: 1, maxLength: 6 }),
        settingsArb,
        async (specs, settings) => {
          resetProvider();
          const { rows, jobs } = world(specs, settings);
          const unclaimed = new Set(
            jobs.filter((job) => !CLAIMED.includes(job.spec.status)).map((job) => job.id),
          );
          const waiting = () => [
            ...rows.agent_jobs!.filter((row) => unclaimed.has(String(row.id))),
            ...rows.agent_runs!.filter((row) => unclaimed.has(String(row.agent_job_id))),
          ];
          const statuses = () => waiting().map((row) => `${String(row.id)} ${String(row.status)}`);
          const [before, statusesBefore] = [structuredClone(waiting()), statuses()];
          await sweepStalledRuns(database(rows, { fencesJobStatus: false }).admin, DEFAULT_TIMEOUT);
          const changed = statuses().filter((status, index) => status !== statusesBefore[index]);
          expect(changed, "unclaimed jobs and runs that changed status").toEqual([]);
          expect(waiting()).toEqual(before);
        },
      ),
      { numRuns: 150, includeErrorInReport: true },
    );
  });

  // Fix: 575740cd (#168)
  it("writes one error message with the stall reason for every run it retires, and none for other runs", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.oneof(jobArb, stalledJobArb), { minLength: 1, maxLength: 6 }),
        settingsArb,
        async (specs, settings) => {
          resetProvider();
          const { rows, jobs } = world(specs, settings);
          const db = database(rows);
          await sweepStalledRuns(db.admin, DEFAULT_TIMEOUT);
          expect(
            sorted(db.messages.map((message) => message.agent_run_id)),
            "runs with an error message",
          ).toEqual(sorted(db.retiredRuns));
          for (const message of db.messages) {
            const job = jobs.find((candidate) => candidate.run === message.agent_run_id);
            expect(message).toMatchObject({
              kind: "worker_error",
              message_md: expect.stringContaining("Stalled"),
            });
            if (!job) continue;
            expect(message.message_md).toContain(`for ${job.age / SECOND}s `);
            expect(message.message_md).toContain(`timeout: ${job.timeout / SECOND}s`);
          }
        },
      ),
      { numRuns: 150, includeErrorInReport: true },
    );
  });

  // Fix: c4f1053b (#541)
  it("judges a claimed attempt only by its own run and timestamps, whatever runs other attempts left", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(jobArb, { minLength: 1, maxLength: 4 }),
        settingsArb,
        async (specs, settings) => {
          resetProvider();
          const { rows, jobs } = world(specs, settings);
          const db = database(rows);
          await sweepStalledRuns(db.admin, DEFAULT_TIMEOUT);
          const call = (rpc: string, job: (typeof jobs)[number]) => [
            { rpc, job: job.id, attempt: job.spec.attempt, run: job.run },
          ];
          const decisions = jobs.flatMap((job) => {
            if (job.published) return call("complete_session_job_attempt", job);
            return job.stalled ? call("fail_stalled_session_job_attempt", job) : [];
          });
          const describeCalls = (calls: Request[]) =>
            calls.map(({ rpc, job, attempt, run }) => `${job}/${attempt} ${run}: ${rpc}`).sort();
          const [made, expected] = [describeCalls(db.requests), describeCalls(decisions)];
          expect(
            made.filter((decision) => !expected.includes(decision)),
            "decisions taken from another attempt",
          ).toEqual([]);
          expect(made).toEqual(expected);
        },
      ),
      { numRuns: 250, includeErrorInReport: true },
    );
  });

  // Fix: c4f1053b (#541)
  it("leaves a replacement attempt claimed mid-sweep alone, and stops only sandboxes of runs it already retired", async () => {
    const reclaimArb = fc.option(
      fc.record({ beforeCall: fc.integer({ min: 0, max: 9 }), started: fc.boolean() }),
      { nil: null, freq: 4 },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(stalledJobArb, reclaimArb), { minLength: 1, maxLength: 3 }),
        settingsArb,
        async (cases, settings) => {
          resetProvider();
          const { rows, jobs } = world(
            cases.map(([spec]) => spec),
            settings,
          );
          const replacements: Array<{ job: Row; run: Row | null }> = [];
          const db = database(rows, {
            beforeCall: (call) =>
              cases.forEach(([spec, reclaim], index) => {
                const job = rows.agent_jobs!.find((row) => row.id === jobs[index]!.id)!;
                if (reclaim?.beforeCall !== call || job.attempt_count !== spec.attempt) return;
                for (const run of rows.agent_runs!)
                  if (run.agent_job_id === job.id && ACTIVE.includes(String(run.status)))
                    run.status = "error";
                Object.assign(job, {
                  status: "running",
                  attempt_count: spec.attempt + 1,
                  started_at: ago(0),
                });
                const run = reclaim.started
                  ? {
                      ...rows.agent_runs!.find((row) => row.agent_job_id === job.id),
                      id: `${String(job.id)}-replacement`,
                      agent_job_id: job.id,
                      workspace_id: job.workspace_id,
                      attempt_count: spec.attempt + 1,
                      status: "running",
                      last_activity_at: ago(0),
                      created_at: ago(0),
                      sandbox_id: `${String(job.id)}-replacement-sandbox`,
                    }
                  : null;
                if (run) rows.agent_runs!.push(run);
                replacements.push({ job, run });
              }),
          });
          const stoppedBeforeRetirement: string[] = [];
          provider.stopSandboxById.mockImplementation(async (sandbox: string) => {
            const owner = rows.agent_runs!.find((row) => row.sandbox_id === sandbox);
            if (!owner || !db.retiredRuns.includes(String(owner.id)))
              stoppedBeforeRetirement.push(sandbox);
            return true;
          });
          await sweepStalledRuns(db.admin, DEFAULT_TIMEOUT);

          expect(stoppedBeforeRetirement, "sandboxes stopped before retirement").toEqual([]);
          expect(
            replacements.map(({ job, run }) => [
              job.id,
              job.status,
              job.attempt_count,
              run?.status,
            ]),
            "replacement attempts",
          ).toEqual(
            replacements.map(({ job, run }) => [
              job.id,
              "running",
              jobs.find((loaded) => loaded.id === job.id)!.spec.attempt + 1,
              run ? "running" : undefined,
            ]),
          );
        },
      ),
      { numRuns: 300, includeErrorInReport: true },
    );
  });

  // Fix: c4f1053b (#541)
  it("fails no job and stops no sandbox when the claimed jobs, heartbeats or attempt runs cannot all be read", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          { table: "worker_heartbeats", nth: 0 },
          { table: "agent_jobs", nth: 0 },
          { table: "agent_jobs", nth: 1 },
          { table: "agent_runs", nth: 0 },
          { table: "agent_runs", nth: 1 },
        ),
        fc.integer({ min: 101, max: 140 }),
        fc.array(fc.oneof(jobArb, stalledJobArb), { maxLength: 4 }),
        stalledJobArb,
        settingsArb,
        fc.boolean(),
        async (failure, count, others, stalled, settings, scoped) => {
          resetProvider();
          const { workspace } = stalled;
          // A one-workspace sweep needs all its jobs there to reach a second page.
          const pattern = [stalled, ...others].map((job) => (scoped ? { ...job, workspace } : job));
          const { rows } = world(
            Array.from({ length: count }, (_, index) => pattern[index % pattern.length]!),
            settings,
          );
          const db = database(rows, {
            // A read by run id is the later sandbox check, not one of the protective pages.
            failsRead: ({ table, filters, nth }) =>
              table === failure.table && nth === failure.nth && !filters.has("id"),
          });
          await sweepStalledRuns(
            db.admin,
            DEFAULT_TIMEOUT,
            scoped ? { workspaceId: `ws-${workspace}` } : {},
          );
          fc.pre(db.failedReads.length > 0);
          expect(failRequests(db.requests), "attempts failed without a full read").toEqual([]);
          expect(stoppedSandboxes(), "sandboxes stopped without a full read").toEqual([]);
        },
      ),
      { numRuns: 80, includeErrorInReport: true },
    );
  });

  const settingReads = ["pinned settings", "stall_timeout_ms", "max_retries"] as const;
  const changesNothingWithoutSettings = (scoped: boolean) =>
    fc.assert(
      fc.asyncProperty(
        fc.subarray([...settingReads], { minLength: 1 }),
        fc.array(fc.oneof(jobArb, stalledJobArb), { maxLength: 4 }),
        stalledJobArb,
        settingsArb,
        async (unreadable, others, stalled, settings) => {
          resetProvider();
          const { rows } = world([stalled, ...others], settings);
          const before = structuredClone(rows);
          const db = database(rows, {
            failsRead: ({ table, filters }) =>
              table === "pinned_job_recovery_settings"
                ? unreadable.includes("pinned settings")
                : table === "workspace_agent_config" &&
                  unreadable.some((setting) => setting === filters.get("key")),
          });
          const result = await sweepStalledRuns(
            db.admin,
            DEFAULT_TIMEOUT,
            scoped ? { workspaceId: `ws-${stalled.workspace}` } : {},
          );
          expect(failRequests(db.requests), "attempts failed on default settings").toEqual([]);
          expect(rows).toEqual(before);
          expect(stoppedSandboxes()).toEqual([]);
          expect(result.incomplete).toBe(true);
        },
      ),
      { numRuns: 100, includeErrorInReport: true },
    );

  // Fix: 68c67523 (#814)
  it("changes no attempt in a one-workspace sweep when any recovery setting cannot be read, and says it is incomplete", () =>
    changesNothingWithoutSettings(true));

  // Fix: 2f9e0d55 (#1172)
  it("changes no attempt in an all-workspace sweep when any recovery setting cannot be read, and says it is incomplete", () =>
    changesNothingWithoutSettings(false));

  // Fix: 41a704a8 (#1163)
  it("recovers every stalled attempt and stops every other sandbox when any subset of sandbox stops fails", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        fc.array(fc.tuple(stalledJobArb, fc.boolean()), { minLength: 1, maxLength: 6 }),
        fc.subarray([0, 1, 2]),
        settingsArb,
        async (scoped, cases, unreadableConnections, settings) => {
          resetProvider();
          const { rows, jobs } = world(
            cases.map(([spec]) => (scoped ? { ...spec, workspace: 0 } : spec)),
            settings,
          );
          const runs = rows.agent_runs!;
          const failing = new Set(
            jobs.flatMap((job, index) =>
              cases[index]![1] || unreadableConnections.includes(job.spec.workspace)
                ? runs.filter((run) => run.agent_job_id === job.id).map((run) => run.sandbox_id)
                : [],
            ),
          );
          provider.loadWorkspaceSandboxConnection.mockImplementation(
            async (_admin: unknown, workspace: string) => {
              if (unreadableConnections.some((index) => workspace === `ws-${index}`))
                throw new Error("Injected connection read failure");
              return { connection: { provider: "vercel", revision: "revision-1" } };
            },
          );
          provider.stopSandboxById.mockImplementation(
            async (sandbox: string, options: { throwOnError?: boolean }) => {
              if (!failing.has(sandbox)) return true;
              if (options.throwOnError) throw new Error("Injected stop failure");
              return false;
            },
          );
          const db = database(rows);
          const scope = scoped ? { workspaceId: "ws-0" } : {};
          await sweepStalledRuns(db.admin, DEFAULT_TIMEOUT, scope).catch(() => null);

          const left = jobs.filter((job) => CLAIMED.includes(String(statusOf(rows, job.id))));
          expect(
            left.map((job) => job.id),
            "stalled attempts left behind",
          ).toEqual([]);
          expect(
            sorted(stoppedSandboxes().filter((sandbox) => !failing.has(sandbox))),
            "confirmed sandbox stops",
          ).toEqual(
            sorted(
              runs
                .filter((run) => db.retiredRuns.includes(String(run.id)))
                .map((run) => run.sandbox_id)
                .filter((sandbox) => !failing.has(sandbox)),
            ),
          );
        },
      ),
      { numRuns: 150, includeErrorInReport: true },
    );
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ stopRunSandbox: vi.fn() }));
vi.mock("@/lib/pipeline/cancel", () => ({
  ACTIVE_AGENT_RUN_STATUSES: ["queued", "started", "running"],
  stopRunSandbox: mocked.stopRunSandbox,
}));

import { sweepStalledRuns, type StallSweepCounts, type StallSweepResult } from "./stall-detector";

const TIMEOUT = 5 * 60_000;
const oldTime = () => new Date(Date.now() - 2 * TIMEOUT).toISOString();
const freshTime = () => new Date().toISOString();

type Run = ReturnType<typeof run>;
type Job = ReturnType<typeof job>;
type RpcArgs = {
  p_job_id: string;
  p_attempt_count: number;
  p_run_id?: string;
  p_error?: string;
  p_retry?: boolean;
  p_max_retries?: number;
};
function run(overrides: Record<string, unknown> = {}) {
  return {
    id: "run-1",
    agent_job_id: "job-1",
    attempt_count: 1 as number | null,
    workspace_id: "ws-1",
    created_at: oldTime(),
    last_activity_at: oldTime() as string | null,
    status: "running",
    source_recovery_required: false,
    sandbox_id: "sandbox-1" as string | null,
    sandbox_provider: "fake",
    sandbox_connection_revision: null as string | null,
    sandbox_vercel_project_id: null,
    sandbox_vercel_team_id: null,
    ...overrides,
  };
}
function job(overrides: Record<string, unknown> = {}) {
  return {
    id: "job-1",
    attempt_count: 1,
    session_id: "session-1",
    workspace_id: "ws-1",
    status: "running",
    created_at: oldTime(),
    started_at: oldTime() as string | null,
    ...overrides,
  };
}
/** The full result of a one-job sweep, with `overrides` applied. */
function expectedSweep(
  overrides: Partial<Omit<StallSweepResult, "counts">> & {
    counts?: Partial<StallSweepCounts>;
  } = {},
) {
  const { counts, ...rest } = overrides;
  return {
    stalledRunIds: [],
    stalledJobIds: [],
    stoppedSandboxIds: [],
    retriedJobIds: [],
    claimedAttemptKeys: ["job-1:1"],
    events: [],
    ...rest,
    counts: {
      claimedAttempts: 1,
      heartbeatProtected: 0,
      retried: 0,
      terminal: 0,
      publicationAcksRecovered: 0,
      sandboxesStopped: 0,
      incompleteSteps: 0,
      ...counts,
    },
  };
}
const attempt1 = { workspaceId: "ws-1", sessionId: "session-1", jobId: "job-1", attemptCount: 1 };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function buildAdmin(
  input: {
    runs?: Run[];
    jobs?: Job[];
    configs?: Array<{ workspace_id: string; key: string; value_json: unknown }>;
    heartbeatJobIds?: string[];
    heartbeats?: Array<Record<string, unknown>>;
    failRead?: string;
    failCleanupRead?: boolean;
    beforeRead?: (table: string) => Promise<void>;
    rpcError?: string;
    failOutcome?: string;
    outcomes?: Record<string, string>;
    beforeRpc?: (name: string, args: RpcArgs) => void;
    publications?: Array<Record<string, unknown>>;
    pinnedSettings?: Array<{ job_id: string; stall_timeout_ms: number; max_retries: number }>;
  } = {},
) {
  const rows: Record<string, Array<Record<string, unknown>>> = {
    agent_runs: input.runs ?? [run()],
    session_checkpoint_publications: input.publications ?? [],
    agent_jobs: input.jobs ?? [job()],
    pinned_job_recovery_settings: input.pinnedSettings ?? [],
    workspace_agent_config: input.configs ?? [],
    worker_heartbeats:
      input.heartbeats ??
      (input.heartbeatJobIds?.length
        ? [{ active_job_ids: input.heartbeatJobIds, last_heartbeat_at: freshTime() }]
        : []),
  };
  const inserts: Array<Record<string, unknown>> = [];
  const reads: Array<{ table: string; filters: Record<string, unknown> }> = [];
  const admin = {
    from: vi.fn((table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        if (table !== "agent_run_messages") throw new Error(`Unexpected write to ${table}`);
        inserts.push(row);
        return { error: null };
      },
      select: () => {
        const filters = new Map<string, unknown>();
        let range: [number, number] | undefined;
        const read = async () => {
          await input.beforeRead?.(table);
          reads.push({ table, filters: Object.fromEntries(filters) });
          if (
            input.failRead === table ||
            (table === "agent_runs" && filters.has("id") && input.failCleanupRead)
          )
            return { data: null, error: { message: "read unavailable" } };
          const selected = (rows[table] ?? []).filter((row) =>
            [...filters].every(([key, value]) =>
              Array.isArray(value) ? value.includes(row[key]) : row[key] === value,
            ),
          );
          return {
            data: (range ? selected.slice(range[0], range[1] + 1) : selected).map((row) => ({
              ...row,
            })),
            error: null,
          };
        };
        const query = {
          eq: (key: string, value: unknown) => {
            filters.set(key, value);
            return query;
          },
          in: (key: string, value: unknown) => {
            filters.set(key, value);
            return query;
          },
          gte: () => query,
          order: () => query,
          range: (from: number, to: number) => {
            range = [from, to];
            return query;
          },
          maybeSingle: async () => {
            const result = await read();
            return { data: result.data?.[0] ?? null, error: result.error };
          },
          then: (resolve: (value: Awaited<ReturnType<typeof read>>) => void) =>
            read().then(resolve),
        };
        return query;
      },
    })),
    rpc: vi.fn(async (name: string, args: RpcArgs) => {
      input.beforeRpc?.(name, args);
      if (input.rpcError) return { data: null, error: { message: input.rpcError } };
      if (
        name === "fail_stalled_session_job_attempt" &&
        rows.session_checkpoint_publications.some(
          (publication) =>
            publication.run_id === args.p_run_id &&
            publication.job_id === args.p_job_id &&
            publication.attempt_count === args.p_attempt_count &&
            publication.workspace_id === "ws-1" &&
            ["pending", "claimed"].includes(String(publication.status)) &&
            Date.parse(String(publication.deadline_at)) > Date.now(),
        )
      )
        return { data: "stale", error: null };
      const current = rows.agent_jobs.find((row) => row.id === args.p_job_id);
      const currentRun = rows.agent_runs.find((row) => row.id === args.p_run_id);
      const owned =
        current?.attempt_count === args.p_attempt_count &&
        (args.p_run_id === undefined ||
          (currentRun?.attempt_count === args.p_attempt_count &&
            currentRun?.agent_job_id === args.p_job_id));
      if (name === "complete_session_job_attempt") return { data: owned, error: null };
      if (name !== "fail_stalled_session_job_attempt") throw new Error(`Unexpected RPC ${name}`);
      const outcome = owned
        ? (input.outcomes?.[args.p_job_id] ?? input.failOutcome ?? "queued")
        : "stale";
      if (outcome === "queued" || outcome === "error") {
        for (const row of rows.agent_runs) {
          if (
            row.agent_job_id === args.p_job_id &&
            (args.p_run_id ? row.id === args.p_run_id : row.attempt_count === null)
          )
            row.status = "error";
        }
      }
      return { data: outcome, error: null };
    }),
  };
  return { admin, inserts, reads, rows };
}

beforeEach(() => mocked.stopRunSandbox.mockReset().mockResolvedValue(true));

describe("sweepStalledRuns ownership recovery", () => {
  it.each([
    ["a workspace", { workspaceId: "ws-1" }],
    ["an unscoped", {}],
  ])(
    "does not retry or stop jobs in %s sweep when recovery settings could not be read",
    async (_scope, options) => {
      const { admin } = buildAdmin({ failRead: "workspace_agent_config" });
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const result = await sweepStalledRuns(admin as never, TIMEOUT, options);
      error.mockRestore();
      expect(result).toMatchObject({ incomplete: true, retriedJobIds: [], stalledRunIds: [] });
      expect(result.events).toEqual([
        {
          event: "sweep_incomplete",
          sweep: "stall",
          reason: "recovery_settings_unreadable",
          ...options,
        },
      ]);
      expect(admin.rpc).not.toHaveBeenCalled();
      expect(mocked.stopRunSandbox).not.toHaveBeenCalled();
    },
  );

  it("retains the recorded retry when an exact sandbox stop cannot finish", async () => {
    const { admin } = buildAdmin();
    mocked.stopRunSandbox.mockRejectedValueOnce(new Error("Stop unavailable"));

    const result = await sweepStalledRuns(admin as never, TIMEOUT, { workspaceId: "ws-1" });
    expect(result).toMatchObject({
      incomplete: true,
      retriedJobIds: ["job-1"],
      stalledRunIds: ["run-1"],
      stoppedSandboxIds: [],
    });
    expect(mocked.stopRunSandbox).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({ id: "run-1", workspace_id: "ws-1", sandbox_id: "sandbox-1" }),
      expect.any(Map),
      { throwOnError: true },
    );
  });

  it("leaves recent activity alone", async () => {
    const { admin } = buildAdmin({ runs: [run({ last_activity_at: freshTime() })] });
    expect((await sweepStalledRuns(admin as never, TIMEOUT)).stalledRunIds).toEqual([]);
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it.each(["pending", "claimed"])(
    "leaves %s checkpoint publication to maintenance until the original execution deadline",
    async (status) => {
      const { admin, inserts, reads } = buildAdmin({
        publications: [
          {
            run_id: "run-1",
            job_id: "job-1",
            attempt_count: 1,
            workspace_id: "ws-1",
            status,
            deadline_at: new Date(Date.now() + 60_000).toISOString(),
            // Lease expiry allows another publisher to recover the same intent;
            // it does not authorize another agent execution.
            lease_expires_at: oldTime(),
          },
        ],
      });
      expect(await sweepStalledRuns(admin as never, TIMEOUT)).toEqual(expectedSweep());
      expect(admin.rpc).not.toHaveBeenCalled();
      expect(mocked.stopRunSandbox).not.toHaveBeenCalled();
      expect(inserts).toEqual([]);
      expect(reads).toContainEqual({
        table: "session_checkpoint_publications",
        filters: { run_id: "run-1", job_id: "job-1", attempt_count: 1, workspace_id: "ws-1" },
      });
    },
  );

  it.each(["pending", "claimed"])(
    "allows stalled %s publication to fail after its original deadline despite a later lease",
    async (status) => {
      const { admin } = buildAdmin({
        publications: [
          {
            run_id: "run-1",
            job_id: "job-1",
            attempt_count: 1,
            workspace_id: "ws-1",
            status,
            deadline_at: new Date(Date.now() - 1).toISOString(),
            lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
          },
        ],
      });
      expect((await sweepStalledRuns(admin as never, TIMEOUT)).retriedJobIds).toEqual(["job-1"]);
      expect(admin.rpc).toHaveBeenCalledWith(
        "fail_stalled_session_job_attempt",
        expect.objectContaining({ p_job_id: "job-1", p_attempt_count: 1, p_run_id: "run-1" }),
      );
    },
  );

  it("fails closed when publication metadata cannot be read", async () => {
    const { admin, inserts } = buildAdmin({ failRead: "session_checkpoint_publications" });
    expect(await sweepStalledRuns(admin as never, TIMEOUT)).toEqual(
      expectedSweep({
        incomplete: true,
        counts: { incompleteSteps: 1 },
        events: [
          {
            event: "sweep_incomplete",
            sweep: "stall",
            reason: "publication_unreadable",
            ...attempt1,
            runId: "run-1",
            sandboxId: "sandbox-1",
            provider: "fake",
          },
        ],
      }),
    );
    expect(admin.rpc).not.toHaveBeenCalled();
    expect(mocked.stopRunSandbox).not.toHaveBeenCalled();
    expect(inserts).toEqual([]);
  });

  it("preserves an intent committed after the metadata read but before stalled-attempt retirement", async () => {
    const publications: Array<Record<string, unknown>> = [];
    const { admin, inserts, rows } = buildAdmin({
      publications,
      beforeRpc: (name) => {
        if (name === "fail_stalled_session_job_attempt")
          publications.push({
            run_id: "run-1",
            job_id: "job-1",
            workspace_id: "ws-1",
            attempt_count: 1,
            status: "pending",
            deadline_at: new Date(Date.now() + 60_000).toISOString(),
          });
      },
    });
    expect(await sweepStalledRuns(admin as never, TIMEOUT)).toEqual(expectedSweep());
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({ p_job_id: "job-1", p_attempt_count: 1, p_run_id: "run-1" }),
    );
    expect(rows.agent_runs[0].status).toBe("running");
    expect(publications[0].status).toBe("pending");
    expect(inserts).toEqual([]);
    expect(mocked.stopRunSandbox).not.toHaveBeenCalled();
  });

  it.each([
    { workspace_id: "foreign-workspace" },
    { job_id: "replacement-job" },
    { attempt_count: 2 },
    { run_id: "replacement-run" },
  ])("does not let another execution's publication suppress recovery (%j)", async (identity) => {
    const { admin } = buildAdmin({
      publications: [
        {
          run_id: "run-1",
          job_id: "job-1",
          attempt_count: 1,
          workspace_id: "ws-1",
          status: "pending",
          deadline_at: new Date(Date.now() + 60_000).toISOString(),
          ...identity,
        },
      ],
    });
    expect((await sweepStalledRuns(admin as never, TIMEOUT)).retriedJobIds).toEqual(["job-1"]);
    expect(admin.rpc).toHaveBeenCalledOnce();
  });

  it("resolves the exact stalled attempt before stopping its captured sandbox", async () => {
    const { admin, inserts } = buildAdmin();
    mocked.stopRunSandbox.mockImplementationOnce(async () => {
      expect(admin.rpc).toHaveBeenCalledWith("fail_stalled_session_job_attempt", {
        p_job_id: "job-1",
        p_attempt_count: 1,
        p_run_id: "run-1",
        p_error: expect.stringContaining("Stalled: no activity"),
        p_retry: true,
        p_max_retries: 3,
      });
      return true;
    });
    const result = await sweepStalledRuns(admin as never, TIMEOUT);
    expect(result).toEqual(
      expectedSweep({
        stalledRunIds: ["run-1"],
        stoppedSandboxIds: ["sandbox-1"],
        retriedJobIds: ["job-1"],
        counts: { retried: 1, sandboxesStopped: 1 },
        events: [
          {
            event: "stall_retry",
            ...attempt1,
            runId: "run-1",
            reason: expect.stringContaining("Stalled: no activity") as string,
          },
        ],
      }),
    );
    expect(inserts).toEqual([
      {
        agent_run_id: "run-1",
        kind: "worker_error",
        message_md: expect.stringContaining("Stalled: no activity"),
        workspace_id: "ws-1",
      },
    ]);
    expect(mocked.stopRunSandbox).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({ id: "run-1", sandbox_id: "sandbox-1" }),
      expect.any(Map),
    );
  });

  it("keeps sweeping the remaining attempts when an unscoped sandbox stop throws", async () => {
    const { admin } = buildAdmin({
      jobs: [job(), job({ id: "job-2" })],
      runs: [run(), run({ id: "run-2", agent_job_id: "job-2", sandbox_id: "sandbox-2" })],
    });
    mocked.stopRunSandbox.mockRejectedValueOnce({
      code: "57014",
      message: "canceling statement due to statement timeout",
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const result = await sweepStalledRuns(admin as never, TIMEOUT);

      expect(result).toMatchObject({
        incomplete: true,
        retriedJobIds: ["job-1", "job-2"],
        stalledRunIds: ["run-1", "run-2"],
        stoppedSandboxIds: ["sandbox-2"],
      });
      expect(result.counts).toMatchObject({ retried: 2, sandboxesStopped: 1, incompleteSteps: 1 });
      expect(result.events).toContainEqual({
        event: "sweep_incomplete",
        sweep: "stall",
        reason: "sandbox_not_stopped",
        ...attempt1,
        runId: "run-1",
        sandboxId: "sandbox-1",
        provider: "fake",
      });
      expect(mocked.stopRunSandbox).toHaveBeenCalledTimes(2);
      expect(consoleError).toHaveBeenCalledWith(
        "[stall-detector] failed to stop stalled attempt sandbox",
        {
          error: "canceling statement due to statement timeout",
          jobId: "job-1",
          runId: "run-1",
        },
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("does not log a strict workspace stop failure, which may carry provider details", async () => {
    const { admin } = buildAdmin();
    mocked.stopRunSandbox.mockRejectedValueOnce(new Error("provider said: token=secret"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const result = await sweepStalledRuns(admin as never, TIMEOUT, { workspaceId: "ws-1" });

      expect(result.events).toContainEqual(
        expect.objectContaining({ event: "sweep_incomplete", reason: "sandbox_not_stopped" }),
      );
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("does not report a stopped sandbox when cleanup is skipped", async () => {
    const { admin } = buildAdmin();
    mocked.stopRunSandbox.mockResolvedValueOnce(false);

    const result = await sweepStalledRuns(admin as never, TIMEOUT);

    expect(result.stalledRunIds).toEqual(["run-1"]);
    expect(result.retriedJobIds).toEqual(["job-1"]);
    expect(result.stoppedSandboxIds).toEqual([]);
    expect(result.counts).toMatchObject({ sandboxesStopped: 0, incompleteSteps: 1 });
    expect(result.events).toContainEqual(
      expect.objectContaining({ event: "sweep_incomplete", reason: "sandbox_not_stopped" }),
    );
    expect(mocked.stopRunSandbox).toHaveBeenCalledOnce();
  });

  it("passes persisted provider connection identity to sandbox cleanup", async () => {
    const ownedRun = run({
      sandbox_provider: "vercel",
      sandbox_connection_revision: "revision-old",
    });
    const { admin } = buildAdmin({ runs: [ownedRun] });
    await sweepStalledRuns(admin as never, TIMEOUT);
    expect(mocked.stopRunSandbox).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({
        sandbox_provider: "vercel",
        sandbox_connection_revision: "revision-old",
      }),
      expect.any(Map),
    );
  });

  it("preserves a recovery marker acquired after the sweep snapshot but before retirement", async () => {
    const ownedRun = run();
    const { admin } = buildAdmin({
      runs: [ownedRun],
      beforeRpc: () => {
        ownedRun.source_recovery_required = true;
      },
    });
    expect((await sweepStalledRuns(admin as never, TIMEOUT)).stoppedSandboxIds).toEqual([]);
    expect(ownedRun.status).toBe("error");
    expect(mocked.stopRunSandbox).not.toHaveBeenCalled();
  });

  it("refuses cleanup if sandbox ownership changed after the captured retirement", async () => {
    const ownedRun = run();
    const { admin } = buildAdmin({
      runs: [ownedRun],
      beforeRead: async (table) => {
        if (table === "agent_runs" && ownedRun.status === "error") {
          ownedRun.sandbox_connection_revision = "replacement";
        }
      },
    });
    expect((await sweepStalledRuns(admin as never, TIMEOUT)).stoppedSandboxIds).toEqual([]);
    expect(mocked.stopRunSandbox).not.toHaveBeenCalled();
  });

  it("fails closed when the post-retirement cleanup ownership read fails", async () => {
    const { admin } = buildAdmin({ failCleanupRead: true });
    expect((await sweepStalledRuns(admin as never, TIMEOUT)).stoppedSandboxIds).toEqual([]);
    expect(mocked.stopRunSandbox).not.toHaveBeenCalled();
  });

  it("records terminal exhaustion only when the RPC confirms it", async () => {
    const { admin } = buildAdmin({
      jobs: [job({ attempt_count: 3 })],
      runs: [run({ attempt_count: 3 })],
      failOutcome: "error",
    });
    const result = await sweepStalledRuns(admin as never, TIMEOUT);
    expect(result.stalledJobIds).toEqual(["job-1"]);
    expect(result.retriedJobIds).toEqual([]);
    expect(admin.rpc).toHaveBeenCalledWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({ p_attempt_count: 3, p_max_retries: 3 }),
    );
  });

  it("uses workspace stall timeout and retry cap", async () => {
    const { admin } = buildAdmin({
      runs: [run({ last_activity_at: new Date(Date.now() - 60_000).toISOString() })],
      configs: [
        { workspace_id: "ws-1", key: "stall_timeout_ms", value_json: 30_000 },
        { workspace_id: "ws-1", key: "max_retries", value_json: 0 },
      ],
      failOutcome: "error",
    });
    expect((await sweepStalledRuns(admin as never, TIMEOUT)).stalledJobIds).toEqual(["job-1"]);
    expect(admin.rpc).toHaveBeenCalledWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({ p_max_retries: 0 }),
    );
  });

  it("uses each pinned job's admitted stall timeout and retry cap in a mixed workspace", async () => {
    const activity = new Date(Date.now() - 60_000).toISOString();
    const { admin } = buildAdmin({
      jobs: [job(), job({ id: "job-2" })],
      runs: [
        run({ last_activity_at: activity }),
        run({ id: "run-2", agent_job_id: "job-2", last_activity_at: activity }),
      ],
      configs: [
        { workspace_id: "ws-1", key: "stall_timeout_ms", value_json: 30_000 },
        { workspace_id: "ws-1", key: "max_retries", value_json: 9 },
      ],
      pinnedSettings: [
        { job_id: "job-1", stall_timeout_ms: 120_000, max_retries: 5 },
        { job_id: "job-2", stall_timeout_ms: 45_000, max_retries: 0 },
      ],
      failOutcome: "error",
    });
    expect((await sweepStalledRuns(admin as never, TIMEOUT)).stalledJobIds).toEqual(["job-2"]);
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({ p_job_id: "job-2", p_max_retries: 0 }),
    );
  });

  it("uses created_at when legacy last_activity_at is absent", async () => {
    const { admin } = buildAdmin({ runs: [run({ last_activity_at: null, sandbox_id: null })] });
    const result = await sweepStalledRuns(admin as never, TIMEOUT);
    expect(result.stalledRunIds).toEqual(["run-1"]);
    expect(result.stoppedSandboxIds).toEqual([]);
  });

  it("does not treat an invalid activity timestamp as a stalled run", async () => {
    const { admin } = buildAdmin({ runs: [run({ last_activity_at: "invalid" })] });
    await sweepStalledRuns(admin as never, TIMEOUT);
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it("does not fall back to direct writes or stop a sandbox when the RPC fails", async () => {
    const { admin, inserts } = buildAdmin({ rpcError: "RPC unavailable" });
    const result = await sweepStalledRuns(admin as never, TIMEOUT);
    expect(result).toEqual(
      expectedSweep({
        incomplete: true,
        counts: { incompleteSteps: 1 },
        events: [
          {
            event: "sweep_incomplete",
            sweep: "stall",
            reason: "stall_recovery_failed",
            ...attempt1,
            runId: "run-1",
            sandboxId: "sandbox-1",
            provider: "fake",
          },
        ],
      }),
    );
    expect(mocked.stopRunSandbox).not.toHaveBeenCalled();
    expect(inserts).toEqual([]);
    expect(admin.from).not.toHaveBeenCalledWith("sessions");
  });

  it("leaves PR sandbox work alone when publication wins after the active-run snapshot", async () => {
    const publishingRun = run();
    const { admin, inserts } = buildAdmin({
      runs: [publishingRun],
      failOutcome: "success",
      beforeRpc: () => {
        publishingRun.status = "success";
      },
    });
    const result = await sweepStalledRuns(admin as never, TIMEOUT);
    expect(admin.rpc).toHaveBeenCalledWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({
        p_job_id: "job-1",
        p_attempt_count: 1,
        p_run_id: "run-1",
      }),
    );
    expect(publishingRun.status).toBe("success");
    // The publishing worker acknowledges its own attempt; that is not a recovery.
    expect(result).toEqual(expectedSweep());
    expect(mocked.stopRunSandbox).not.toHaveBeenCalled();
    expect(inserts).toEqual([]);
  });

  it("protects every job named by a fresh worker heartbeat", async () => {
    const { admin } = buildAdmin({
      jobs: [job(), job({ id: "job-2" })],
      runs: [run(), run({ id: "run-2", agent_job_id: "job-2" })],
      heartbeatJobIds: ["job-1", "job-2"],
    });
    await sweepStalledRuns(admin as never, TIMEOUT);
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["names only an older attempt", { activeAttempts: ["job-1:1"] }, true],
    ["names the current attempt", { activeAttempts: ["job-1:2"] }, false],
    ["names both attempts", { activeAttempts: ["job-1:1", "job-1:2"] }, false],
    ["comes from a worker that reports no attempts", {}, false],
  ])("a fresh heartbeat that %s decides recovery", async (_case, metadata, recovered) => {
    const { admin } = buildAdmin({
      jobs: [job({ attempt_count: 2 })],
      runs: [run({ attempt_count: 2 })],
      heartbeats: [{ active_job_ids: ["job-1"], last_heartbeat_at: freshTime(), metadata }],
    });
    const result = await sweepStalledRuns(admin as never, TIMEOUT);
    expect(result.retriedJobIds).toEqual(recovered ? ["job-1"] : []);
    expect(result.counts.heartbeatProtected).toBe(recovered ? 0 : 1);
  });

  it("does not touch a queued job even if its placeholder is old", async () => {
    const { admin } = buildAdmin({
      jobs: [job({ status: "queued" })],
      runs: [run({ status: "queued", attempt_count: null })],
    });
    await sweepStalledRuns(admin as never, TIMEOUT);
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it.each([
    { runs: [] },
    { runs: [run({ status: "queued", attempt_count: null })] },
    { runs: [run({ status: "success", attempt_count: 1 })] },
  ])(
    "allows a fresh claim to start before recovering its missing owned run (%j)",
    async ({ runs }) => {
      const { admin } = buildAdmin({
        jobs: [job({ attempt_count: 2, started_at: freshTime() })],
        runs,
      });
      await sweepStalledRuns(admin as never, TIMEOUT);
      expect(admin.rpc).not.toHaveBeenCalled();
    },
  );

  it("recovers an aged claim with no bound run using its captured attempt", async () => {
    const { admin } = buildAdmin({
      jobs: [job({ attempt_count: 2 })],
      runs: [run({ attempt_count: 1, status: "success" })],
    });
    const result = await sweepStalledRuns(admin as never, TIMEOUT);
    expect(result.retriedJobIds).toEqual(["job-1"]);
    expect(admin.rpc).toHaveBeenCalledWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({ p_attempt_count: 2, p_run_id: undefined }),
    );
    expect(admin.rpc).not.toHaveBeenCalledWith("complete_session_job_attempt", expect.anything());
    expect(mocked.stopRunSandbox).not.toHaveBeenCalled();
  });

  it("recovers an aged pre-start placeholder without inventing run ownership", async () => {
    const { admin } = buildAdmin({
      runs: [run({ attempt_count: null, status: "queued", sandbox_id: null })],
    });
    expect((await sweepStalledRuns(admin as never, TIMEOUT)).stalledRunIds).toEqual(["run-1"]);
    expect(admin.rpc).toHaveBeenCalledWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({ p_attempt_count: 1, p_run_id: undefined }),
    );
  });

  it.each(["started", "running"])(
    "completes a %s job only with the successful run for its current attempt",
    async (status) => {
      const { admin, inserts } = buildAdmin({
        jobs: [job({ status, attempt_count: 2 })],
        runs: [
          run({ id: "old-run", attempt_count: 1, status: "success" }),
          run({ attempt_count: 2, status: "success" }),
        ],
      });
      const result = await sweepStalledRuns(admin as never, TIMEOUT);
      expect(admin.rpc.mock.calls).toEqual([
        [
          "complete_session_job_attempt",
          { p_job_id: "job-1", p_attempt_count: 2, p_run_id: "run-1" },
        ],
      ]);
      expect(result.retriedJobIds).toEqual([]);
      expect(inserts).toEqual([]);
    },
  );

  it("never adopts a legacy successful run as completion evidence", async () => {
    const { admin } = buildAdmin({ runs: [run({ attempt_count: null, status: "success" })] });
    await sweepStalledRuns(admin as never, TIMEOUT);
    expect(admin.rpc).toHaveBeenCalledWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({ p_run_id: undefined }),
    );
    expect(admin.rpc).not.toHaveBeenCalledWith("complete_session_job_attempt", expect.anything());
  });

  it("leaves atomically resolved owned terminal failures alone", async () => {
    const { admin } = buildAdmin({ runs: [run({ status: "error" })] });
    await sweepStalledRuns(admin as never, TIMEOUT);
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it("limits job recovery to the requested workspace", async () => {
    const { admin } = buildAdmin({
      jobs: [job(), job({ id: "job-2", workspace_id: "ws-2" })],
      runs: [run(), run({ id: "run-2", agent_job_id: "job-2", workspace_id: "ws-2" })],
    });
    expect(
      (await sweepStalledRuns(admin as never, TIMEOUT, { workspaceId: "ws-1" })).stalledRunIds,
    ).toEqual(["run-1"]);
    expect(admin.rpc).toHaveBeenCalledTimes(1);
  });

  it("paginates claimed jobs and their runs beyond the first batch", async () => {
    const jobs = Array.from({ length: 101 }, (_, i) => job({ id: `job-${i}` }));
    const runs = jobs.map((entry, i) =>
      run({
        id: `run-${i}`,
        agent_job_id: entry.id,
        last_activity_at: i === 100 ? oldTime() : freshTime(),
      }),
    );
    const { admin } = buildAdmin({ jobs, runs });
    expect((await sweepStalledRuns(admin as never, TIMEOUT)).stalledRunIds).toEqual(["run-100"]);
  });

  it("never switches to a replacement attempt after waiting for sandbox shutdown", async () => {
    const stopStarted = deferred();
    const finishStop = deferred();
    const { admin, rows } = buildAdmin();
    mocked.stopRunSandbox.mockImplementationOnce(async () => {
      stopStarted.resolve();
      await finishStop.promise;
      return true;
    });
    const sweep = sweepStalledRuns(admin as never, TIMEOUT);
    await stopStarted.promise;
    rows.agent_jobs[0].attempt_count = 2;
    rows.agent_runs.push(
      run({
        id: "run-2",
        attempt_count: 2,
        sandbox_id: "sandbox-2",
        last_activity_at: freshTime(),
      }),
    );
    finishStop.resolve();
    const result = await sweep;
    expect(result.stoppedSandboxIds).toEqual(["sandbox-1"]);
    expect(admin.rpc.mock.calls).toHaveLength(1);
    expect(admin.rpc.mock.calls[0][1]).toMatchObject({ p_attempt_count: 1, p_run_id: "run-1" });
    expect(rows.agent_jobs[0].attempt_count).toBe(2);
    expect(rows.agent_runs[1]).toMatchObject({ status: "running", sandbox_id: "sandbox-2" });
  });

  it("does not recover a replacement claim while an earlier job's sandbox stop is pending", async () => {
    const stopStarted = deferred();
    const finishStop = deferred();
    const { admin, rows } = buildAdmin({
      jobs: [job(), job({ id: "job-2" })],
      runs: [run(), run({ id: "old-run-2", agent_job_id: "job-2", sandbox_id: "old-sandbox-2" })],
    });
    mocked.stopRunSandbox.mockImplementationOnce(async () => {
      stopStarted.resolve();
      await finishStop.promise;
      return true;
    });
    const sweep = sweepStalledRuns(admin as never, TIMEOUT);
    await stopStarted.promise;
    rows.agent_jobs[1].attempt_count = 2;
    rows.agent_runs[1].status = "error";
    rows.agent_runs.push(
      run({
        id: "new-run-2",
        agent_job_id: "job-2",
        attempt_count: 2,
        sandbox_id: "new-sandbox-2",
        last_activity_at: freshTime(),
      }),
    );
    finishStop.resolve();
    const result = await sweep;
    expect(admin.rpc).toHaveBeenLastCalledWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({
        p_job_id: "job-2",
        p_attempt_count: 1,
        p_run_id: "old-run-2",
      }),
    );
    expect(result.stalledRunIds).toEqual(["run-1"]);
    expect(result.stoppedSandboxIds).toEqual(["sandbox-1"]);
    expect(mocked.stopRunSandbox).toHaveBeenCalledTimes(1);
    expect(rows.agent_runs[2]).toMatchObject({ status: "running", attempt_count: 2 });
  });

  it("keeps the original job claim when a run lookup waits past a replacement claim", async () => {
    const readStarted = deferred();
    const finishRead = deferred();
    const { admin, rows } = buildAdmin({
      beforeRead: async (table) => {
        if (table === "agent_runs") {
          readStarted.resolve();
          await finishRead.promise;
        }
      },
    });
    const sweep = sweepStalledRuns(admin as never, TIMEOUT);
    await readStarted.promise;
    rows.agent_jobs[0].attempt_count = 2;
    rows.agent_runs.push(run({ id: "run-2", attempt_count: 2, sandbox_id: "sandbox-2" }));
    finishRead.resolve();
    const result = await sweep;
    expect(admin.rpc).toHaveBeenCalledWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({ p_attempt_count: 1, p_run_id: "run-1" }),
    );
    expect(result.stalledRunIds).toEqual([]);
    expect(mocked.stopRunSandbox).not.toHaveBeenCalled();
  });
});

describe("sweepStalledRuns recovery events", () => {
  it("reports a retry, a terminal stall and a recovered acknowledgement with exact counts", async () => {
    const { admin } = buildAdmin({
      jobs: [
        job(),
        job({ id: "job-2", session_id: "session-2" }),
        job({ id: "job-3", session_id: "session-3" }),
        job({ id: "job-4", session_id: "session-4" }),
      ],
      runs: [
        run(),
        run({ id: "run-2", agent_job_id: "job-2", sandbox_id: "sandbox-2" }),
        run({ id: "run-3", agent_job_id: "job-3", status: "success" }),
        run({ id: "run-4", agent_job_id: "job-4" }),
      ],
      heartbeatJobIds: ["job-4"],
      outcomes: { "job-2": "error" },
    });

    const result = await sweepStalledRuns(admin as never, TIMEOUT);

    const stalled = expect.stringContaining("Stalled: no activity") as string;
    expect(result.events).toEqual([
      { event: "stall_retry", ...attempt1, runId: "run-1", reason: stalled },
      {
        event: "stall_terminal",
        workspaceId: "ws-1",
        sessionId: "session-2",
        jobId: "job-2",
        attemptCount: 1,
        runId: "run-2",
        reason: stalled,
      },
      {
        event: "publication_ack_recovered",
        workspaceId: "ws-1",
        sessionId: "session-3",
        jobId: "job-3",
        attemptCount: 1,
        runId: "run-3",
      },
    ]);
    expect(result.counts).toEqual({
      claimedAttempts: 4,
      heartbeatProtected: 1,
      retried: 1,
      terminal: 1,
      publicationAcksRecovered: 1,
      sandboxesStopped: 2,
      incompleteSteps: 0,
    });
    expect(result.claimedAttemptKeys).toEqual(["job-1:1", "job-2:1", "job-3:1", "job-4:1"]);
    expect(result.incomplete).toBeUndefined();
    expect(admin.rpc).toHaveBeenCalledWith("complete_session_job_attempt", {
      p_job_id: "job-3",
      p_attempt_count: 1,
      p_run_id: "run-3",
    });
  });

  it("does not report an acknowledgement the attempt no longer needed", async () => {
    const { admin } = buildAdmin({ runs: [run({ status: "success" })] });
    // The RPC refuses when the attempt was already settled elsewhere.
    admin.rpc.mockResolvedValueOnce({ data: false, error: null });

    const result = await sweepStalledRuns(admin as never, TIMEOUT);

    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith(
      "complete_session_job_attempt",
      expect.anything(),
    );
    expect(result).toEqual(expectedSweep());
  });

  it("reports a failed acknowledgement as an incomplete sweep", async () => {
    const { admin } = buildAdmin({ runs: [run({ status: "success" })], rpcError: "unavailable" });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sweepStalledRuns(admin as never, TIMEOUT);
    error.mockRestore();

    expect(result).toEqual(
      expectedSweep({
        incomplete: true,
        counts: { incompleteSteps: 1 },
        events: [
          {
            event: "sweep_incomplete",
            sweep: "stall",
            reason: "publication_ack_failed",
            ...attempt1,
            runId: "run-1",
            sandboxId: "sandbox-1",
            provider: "fake",
          },
        ],
      }),
    );
  });

  it.each([
    ["agent_jobs", "claimed_jobs_unreadable", []],
    ["worker_heartbeats", "worker_heartbeats_unreadable", ["job-1:1"]],
    ["agent_runs", "attempt_runs_unreadable", ["job-1:1"]],
    ["pinned_job_recovery_settings", "recovery_settings_unreadable", ["job-1:1"]],
    ["workspace_agent_config", "recovery_settings_unreadable", ["job-1:1"]],
  ])("names unreadable %s in its incomplete event", async (failRead, reason, keys) => {
    const { admin } = buildAdmin({ failRead });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sweepStalledRuns(admin as never, TIMEOUT);
    error.mockRestore();

    expect(result.incomplete).toBe(true);
    expect(result.claimedAttemptKeys).toEqual(keys);
    expect(result.counts.incompleteSteps).toBe(1);
    expect(result.events).toEqual([{ event: "sweep_incomplete", sweep: "stall", reason }]);
  });
});

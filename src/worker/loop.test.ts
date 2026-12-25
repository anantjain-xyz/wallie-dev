import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ExecutionBudgetExhaustedError } from "@/lib/pipeline/execution-budget";
import { createWorkerAttemptDeadline } from "@/lib/pipeline/worker-attempt-deadline";

import type { WorkerConfig } from "./config";

const mocked = vi.hoisted(() => ({
  processPipelineJob: vi.fn(),
  processFactoryWorkflowJoinJob: vi.fn().mockResolvedValue("ordinary"),
}));

vi.mock("@/lib/pipeline/processor", () => ({
  processPipelineJob: mocked.processPipelineJob,
}));

vi.mock("@/lib/factory-workflows/join-worker-runtime", () => ({
  processFactoryWorkflowJoinJob: mocked.processFactoryWorkflowJoinJob,
}));

import { claimNextJob, runClaimedJob } from "./loop";

const config: WorkerConfig = {
  jobTimeoutMs: 1_800_000,
  defaultConcurrencyLimit: 2,
  defaultStallTimeoutMs: 900_000,
  heartbeatIntervalMs: 10_000,
  maxConcurrentJobs: 10,
  pollIntervalMs: 2_000,
  reconcileIntervalMs: 60_000,
  sandboxReapIntervalMs: 60_000,
  stallSweepIntervalMs: 30_000,
  workerId: "worker-test",
};

const baseJob = {
  attempt_count: 1,
  created_at: "2026-06-05T00:00:00.000Z",
  dedupe_key: null,
  finished_at: null,
  id: "job-1",
  last_error: null,
  requested_by_member_id: "member-1",
  scheduled_at: null,
  session_id: "session-1",
  stage_id: "stage-1",
  stage_name: "Build",
  stage_slug: "build",
  started_at: null,
  status: "queued",
  trigger_type: "assignment",
  updated_at: "2026-06-05T00:00:00.000Z",
  workspace_id: "workspace-1",
};

describe("claimNextJob", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("delegates candidate selection to the concurrency-aware claim RPC", async () => {
    const admin = {
      from: vi.fn(),
      rpc: vi.fn(async () => ({ data: [], error: null })),
    };

    const result = await claimNextJob(admin as never, config);

    expect(result).toEqual({ outcome: "idle" });
    expect(admin.rpc).toHaveBeenCalledWith("claim_next_agent_job", {
      default_concurrency_limit: 2,
      accept_benchmark_trials: true,
      p_worker_runtime: "node",
    });
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("reports an error when the claim RPC fails", async () => {
    const admin = {
      from: vi.fn(),
      rpc: vi.fn(async () => ({ data: null, error: { message: "rpc unavailable" } })),
    };

    const result = await claimNextJob(admin as never, config);

    expect(result).toEqual({ outcome: "error" });
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("asks the shared claimant for production only when benchmarks are excluded", async () => {
    const admin = { rpc: vi.fn(async () => ({ data: [], error: null })) };

    const result = await claimNextJob(admin as never, config, { acceptBenchmarkTrials: false });

    expect(result).toEqual({ outcome: "idle" });
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith("claim_next_agent_job", {
      default_concurrency_limit: 2,
      accept_benchmark_trials: false,
      p_worker_runtime: "node",
    });
  });

  it("returns the claimed job", async () => {
    const claimedJob = { ...baseJob, status: "running" };
    const admin = {
      from: vi.fn(),
      rpc: vi.fn(async () => ({ data: [claimedJob], error: null })),
    };

    const result = await claimNextJob(admin as never, config);

    expect(result).toEqual({ job: claimedJob, outcome: "claimed" });
  });
});

describe("runClaimedJob", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  function recoveryAdmin(runId: string | null = "run-attempt-1") {
    const query = {
      select: vi.fn(() => query),
      insert: vi.fn(() => query),
      eq: vi.fn(() => query),
      abortSignal: vi.fn((signal: AbortSignal) => {
        signal.throwIfAborted();
        return query;
      }),
      maybeSingle: vi.fn(async () => ({
        data: runId ? { id: runId } : null,
        error: null as { message: string } | null,
      })),
    };
    const rpcResult = vi.fn(async () => ({
      data: "error",
      error: null as { message: string } | null,
    }));
    return {
      from: vi.fn(() => query),
      rpc: vi.fn<
        (name: string, args: unknown) => { abortSignal: () => ReturnType<typeof rpcResult> }
      >(() => ({ abortSignal: vi.fn(() => rpcResult()) })),
      rpcResult,
      query,
    };
  }

  function publicationRecoveryAdmin(status: "pending" | "claimed") {
    const admin = recoveryAdmin();
    const state = {
      runStatus: "running",
      jobStatus: "running",
      publication: null as {
        run_id: string;
        job_id: string;
        attempt_count: number;
        status: "pending" | "claimed";
        deadline_at: string;
        artifact_md: string;
      } | null,
    };
    admin.rpc.mockImplementation((name, input) => ({
      abortSignal: vi.fn(async () => {
        if (
          name !== "fail_stalled_session_job_attempt" &&
          name !== "fail_deadline_session_job_attempt"
        )
          throw new Error(`Unexpected supervisor recovery RPC ${name}`);
        const args = input as Record<string, unknown>;
        const publication = state.publication;
        const saved =
          publication &&
          publication.run_id === args.p_run_id &&
          publication.job_id === args.p_job_id &&
          publication.attempt_count === args.p_attempt_count &&
          Date.parse(publication.deadline_at) > Date.now();
        if (saved) return { data: "stale", error: null };
        state.runStatus = "error";
        state.jobStatus = "error";
        return { data: "error", error: null };
      }),
    }));
    const saveIntent = (deadlineAt: string) => {
      state.publication = {
        run_id: "run-attempt-1",
        job_id: "job-1",
        attempt_count: 1,
        status,
        deadline_at: deadlineAt,
        artifact_md: "Completed original output retained with its private source",
      };
    };
    return { admin, state, saveIntent };
  }

  it("processes the claim without ownerless activity writes", async () => {
    mocked.processPipelineJob.mockResolvedValue(undefined);
    const admin = recoveryAdmin();
    await runClaimedJob(admin as never, baseJob as never);
    expect(mocked.processPipelineJob).toHaveBeenCalledWith({
      admin,
      job: baseJob,
      captureOrderedEvents: true,
      signal: expect.any(AbortSignal),
      deadlineAt: expect.any(String),
      workerRuntime: "node",
    });
    expect(admin.from).not.toHaveBeenCalled();
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it("gives a join the exact claimed attempt and deadline without entering the serial runner", async () => {
    const admin = recoveryAdmin();
    const deadlineAt = new Date(Date.now() + 60_000).toISOString();
    mocked.processFactoryWorkflowJoinJob.mockResolvedValueOnce("handled");

    await runClaimedJob(admin as never, baseJob as never, { deadlineAt });

    expect(mocked.processFactoryWorkflowJoinJob).toHaveBeenCalledExactlyOnceWith({
      admin,
      job: baseJob,
      signal: expect.any(AbortSignal),
      deadlineAt,
      resources: expect.any(Object),
    });
    expect(mocked.processPipelineJob).not.toHaveBeenCalled();
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it("recovers a failed join through the exact owned run", async () => {
    const admin = recoveryAdmin();
    mocked.processFactoryWorkflowJoinJob.mockRejectedValueOnce(new Error("join failed"));

    await runClaimedJob(admin as never, baseJob as never);

    expect(mocked.processPipelineJob).not.toHaveBeenCalled();
    expect(admin.query.eq.mock.calls).toEqual([
      ["agent_job_id", "job-1"],
      ["attempt_count", 1],
    ]);
    expect(admin.rpc).toHaveBeenCalledWith("fail_stalled_session_job_attempt", {
      p_job_id: "job-1",
      p_attempt_count: 1,
      p_run_id: "run-attempt-1",
      p_error: "join failed",
      p_retry: false,
      p_max_retries: 0,
    });
  });

  it("retains the exact join's elapsed budget reason without scheduling a retry", async () => {
    const admin = recoveryAdmin();
    const exhausted = new ExecutionBudgetExhaustedError("elapsed_execution");
    mocked.processFactoryWorkflowJoinJob.mockRejectedValueOnce(exhausted);

    await runClaimedJob(admin as never, baseJob as never);

    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith("fail_stalled_session_job_attempt", {
      p_job_id: "job-1",
      p_attempt_count: 1,
      p_run_id: "run-attempt-1",
      p_error: exhausted.message,
      p_retry: false,
      p_max_retries: 0,
    });
    expect(admin.query.insert).toHaveBeenCalledWith({
      agent_run_id: "run-attempt-1",
      workspace_id: "workspace-1",
      kind: "worker_error",
      message_md: exhausted.message,
    });
  });

  it("pins the worker capture setting into the claimed attempt", async () => {
    vi.stubEnv("WALLIE_ORDERED_RUN_CAPTURE_ENABLED", "false");
    try {
      const admin = recoveryAdmin();
      mocked.processPipelineJob.mockResolvedValue(undefined);
      await runClaimedJob(admin as never, baseJob as never);
      expect(mocked.processPipelineJob).toHaveBeenCalledWith(
        expect.objectContaining({ captureOrderedEvents: false }),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("recovers a thrown processor error through the exact owned run", async () => {
    mocked.processPipelineJob.mockRejectedValue(new Error("boom"));
    const admin = recoveryAdmin();
    await expect(runClaimedJob(admin as never, baseJob as never)).resolves.toBeUndefined();
    expect(admin.query.eq.mock.calls).toEqual([
      ["agent_job_id", "job-1"],
      ["attempt_count", 1],
    ]);
    expect(admin.rpc).toHaveBeenCalledWith("fail_stalled_session_job_attempt", {
      p_job_id: "job-1",
      p_attempt_count: 1,
      p_run_id: "run-attempt-1",
      p_error: "boom",
      p_retry: false,
      p_max_retries: 0,
    });
  });

  it("logs and records the reason of a database error the processor threw", async () => {
    // supabase-js returns plain objects, which callers throw as they are.
    const error = { code: "08006", details: null, hint: null, message: "connection failure" };
    mocked.processPipelineJob.mockRejectedValueOnce(error);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const admin = recoveryAdmin();
    await runClaimedJob(admin as never, baseJob as never);
    expect(log).toHaveBeenCalledWith("[worker] job processing error", {
      error: "connection failure",
      jobId: "job-1",
    });
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({ p_error: "connection failure" }),
    );
    log.mockRestore();
  });

  it.each([
    new DOMException("The provider timed out.", "TimeoutError"),
    new DOMException("The attempt was canceled.", "AbortError"),
  ])("keeps an ordinary %s on the generic attempt recovery path", async (error) => {
    mocked.processPipelineJob.mockRejectedValueOnce(error);
    const admin = recoveryAdmin();
    await runClaimedJob(admin as never, baseJob as never);
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith("fail_stalled_session_job_attempt", {
      p_job_id: "job-1",
      p_attempt_count: 1,
      p_run_id: "run-attempt-1",
      p_error: error.message,
      p_retry: false,
      p_max_retries: 0,
    });
  });

  it("settles an earlier benchmark deadline with the still-live recovery signal", async () => {
    vi.useFakeTimers();
    mocked.processPipelineJob.mockImplementationOnce(async () => {
      using deadline = createWorkerAttemptDeadline(20, "Benchmark attempt deadline expired.");
      await new Promise<void>((_, reject) => {
        deadline.signal.addEventListener("abort", () => reject(deadline.signal.reason), {
          once: true,
        });
      });
    });
    const admin = recoveryAdmin();
    const processing = runClaimedJob(admin as never, baseJob as never, {
      timeoutMs: 100,
      workerRuntime: "workerd",
    });
    await vi.advanceTimersByTimeAsync(20);
    await processing;
    await Promise.resolve();
    const workSignal = mocked.processPipelineJob.mock.calls[0][0].signal;
    expect(workSignal.aborted).toBe(true);
    const recoverySignal = admin.query.abortSignal.mock.calls[0][0];
    expect(recoverySignal.aborted).toBe(false);
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith("fail_deadline_session_job_attempt", {
      p_job_id: "job-1",
      p_attempt_count: 1,
      p_run_id: "run-attempt-1",
      p_error: "Benchmark attempt deadline expired.",
    });
  });

  it.each(["pending", "claimed"] as const)(
    "preserves a committed %s intent when non-timeout processor recovery rejects",
    async (status) => {
      const { admin, state, saveIntent } = publicationRecoveryAdmin(status);
      const deadlineAt = new Date(Date.now() + 60_000).toISOString();
      mocked.processPipelineJob.mockImplementationOnce(async (input) => {
        saveIntent(input.deadlineAt);
        // The source+intent transaction committed, then its response and the
        // processor's guarded failure response were unavailable to this worker.
        throw new Error("Publication recovery response unavailable");
      });
      await runClaimedJob(admin as never, baseJob as never, { deadlineAt });
      expect(admin.rpc).toHaveBeenCalledExactlyOnceWith("fail_stalled_session_job_attempt", {
        p_job_id: "job-1",
        p_attempt_count: 1,
        p_run_id: "run-attempt-1",
        p_error: "Publication recovery response unavailable",
        p_retry: false,
        p_max_retries: 0,
      });
      expect(state).toMatchObject({
        runStatus: "running",
        jobStatus: "running",
        publication: {
          status,
          deadline_at: deadlineAt,
          artifact_md: "Completed original output retained with its private source",
        },
      });
      expect(admin.query.insert).not.toHaveBeenCalled();
      expect(mocked.processPipelineJob).toHaveBeenCalledOnce();
      expect(mocked.processPipelineJob.mock.calls[0][0].signal.aborted).toBe(true);
    },
  );

  it.each(["pending", "claimed"] as const)(
    "retires a saved %s attempt when the captured original deadline expires",
    async (status) => {
      vi.useFakeTimers();
      const { admin, state, saveIntent } = publicationRecoveryAdmin(status);
      const deadlineAt = new Date(Date.now() + 50).toISOString();
      mocked.processPipelineJob.mockImplementationOnce((input) => {
        saveIntent(input.deadlineAt);
        return new Promise(() => {});
      });
      const processing = runClaimedJob(admin as never, baseJob as never, { deadlineAt });
      await vi.advanceTimersByTimeAsync(49);
      expect(admin.rpc).not.toHaveBeenCalled();
      expect(state.runStatus).toBe("running");
      await vi.advanceTimersByTimeAsync(1);
      await processing;
      expect(state.runStatus).toBe("error");
      expect(state.jobStatus).toBe("error");
      expect(state.publication?.deadline_at).toBe(deadlineAt);
      expect(admin.rpc).toHaveBeenCalledExactlyOnceWith(
        "fail_deadline_session_job_attempt",
        expect.objectContaining({
          p_job_id: "job-1",
          p_attempt_count: 1,
          p_run_id: "run-attempt-1",
        }),
      );
      expect(admin.query.insert).toHaveBeenCalledExactlyOnceWith({
        agent_run_id: "run-attempt-1",
        workspace_id: "workspace-1",
        kind: "worker_error",
        message_md: "Worker attempt exceeded its 50ms deadline.",
      });
    },
  );

  it("records any failure text the database can store", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom("exit 1", "\ud83d\ude00", "\ud83d", "\ude00", "\0", " "), {
          minLength: 1,
        }),
        async (parts) => {
          mocked.processPipelineJob.mockRejectedValueOnce(new Error(parts.join("")));
          const admin = recoveryAdmin();
          await runClaimedJob(admin as never, baseJob as never);
          const [, args] = admin.rpc.mock.calls[0] as unknown as [string, { p_error: string }];
          // PostgREST refuses a lone surrogate, and Postgres text a NUL.
          expect(args.p_error.isWellFormed()).toBe(true);
          expect(args.p_error).not.toContain("\0");
          expect(args.p_error).toBe(parts.join("").toWellFormed().replaceAll("\0", "\ufffd"));
        },
      ),
      { examples: [[["exit 1", "\ud83d"]], [["\0"]]] },
    );
  });

  it("uses runless recovery only when this attempt has no bound run", async () => {
    mocked.processPipelineJob.mockRejectedValue(new Error("setup failed"));
    const admin = recoveryAdmin(null);
    await runClaimedJob(admin as never, baseJob as never);
    expect(admin.rpc).toHaveBeenCalledWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({
        p_attempt_count: 1,
        p_run_id: undefined,
      }),
    );
  });

  it("keeps the captured attempt when processing is delayed past a newer claim", async () => {
    let reject!: (error: Error) => void;
    mocked.processPipelineJob.mockImplementation(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    const claim = { ...baseJob };
    const admin = recoveryAdmin();
    admin.rpcResult.mockResolvedValueOnce({ data: "stale", error: null });
    const processing = runClaimedJob(admin as never, claim as never);
    await Promise.resolve();
    claim.attempt_count = 2;
    reject(new Error("old processor failed"));
    await processing;
    expect(admin.query.eq).toHaveBeenCalledWith("attempt_count", 1);
    expect(admin.query.insert).not.toHaveBeenCalled();
    expect(admin.rpc).toHaveBeenCalledWith(
      "fail_stalled_session_job_attempt",
      expect.objectContaining({ p_attempt_count: 1 }),
    );
  });

  it("does not append a timeout error to an already published successful run", async () => {
    mocked.processPipelineJob.mockRejectedValue(new Error("response delayed"));
    const admin = recoveryAdmin();
    admin.rpcResult.mockResolvedValueOnce({ data: "success", error: null });
    await runClaimedJob(admin as never, baseJob as never);
    expect(admin.query.insert).not.toHaveBeenCalled();
  });

  it("does not bypass an unavailable ownership RPC and never rejects the scheduler", async () => {
    mocked.processPipelineJob.mockRejectedValue(new Error("boom"));
    const admin = recoveryAdmin();
    admin.rpcResult.mockResolvedValueOnce({ data: "", error: { message: "RPC unavailable" } });
    await expect(runClaimedJob(admin as never, baseJob as never)).resolves.toBeUndefined();
    expect(admin.from).toHaveBeenCalledTimes(1);
    expect(admin.from).toHaveBeenCalledWith("agent_runs");
    expect(admin.rpc).toHaveBeenCalledTimes(1);
  });

  it("does not treat a failed run lookup as proof of a runless attempt", async () => {
    mocked.processPipelineJob.mockRejectedValue(new Error("boom"));
    const admin = recoveryAdmin();
    admin.query.maybeSingle.mockResolvedValueOnce({
      data: null,
      error: { message: "read failed" },
    });
    await expect(runClaimedJob(admin as never, baseJob as never)).resolves.toBeUndefined();
    expect(admin.rpc).not.toHaveBeenCalled();
  });

  it("contains transport errors from the fallback itself", async () => {
    mocked.processPipelineJob.mockRejectedValue(new Error("boom"));
    const admin = recoveryAdmin();
    admin.rpcResult.mockRejectedValueOnce(new Error("transport unavailable"));
    await expect(runClaimedJob(admin as never, baseJob as never)).resolves.toBeUndefined();
    expect(admin.rpc).toHaveBeenCalledTimes(1);
  });

  it("aborts a hung processor and releases its slot after guarded retirement", async () => {
    vi.useFakeTimers();
    mocked.processPipelineJob.mockImplementation(() => new Promise(() => {}));
    const admin = recoveryAdmin();
    const processing = runClaimedJob(admin as never, baseJob as never, { timeoutMs: 50 });
    await Promise.resolve();
    const signal = mocked.processPipelineJob.mock.calls.at(-1)![0].signal as AbortSignal;
    await vi.advanceTimersByTimeAsync(50);
    await processing;
    expect(signal.aborted).toBe(true);
    expect(admin.query.insert).toHaveBeenCalledWith({
      agent_run_id: "run-attempt-1",
      workspace_id: "workspace-1",
      kind: "worker_error",
      message_md: "Worker attempt exceeded its 50ms deadline.",
    });
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith("fail_deadline_session_job_attempt", {
      p_job_id: "job-1",
      p_attempt_count: 1,
      p_run_id: "run-attempt-1",
      p_error: "Worker attempt exceeded its 50ms deadline.",
    });
  });

  it("re-reads the same attempt when a late start defeats runless recovery", async () => {
    mocked.processPipelineJob.mockRejectedValue(new Error("timeout"));
    const admin = recoveryAdmin();
    admin.query.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    admin.rpcResult.mockResolvedValueOnce({ data: "stale", error: null });
    await runClaimedJob(admin as never, baseJob as never);
    expect(admin.rpc.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ p_attempt_count: 1, p_run_id: undefined }),
      expect.objectContaining({ p_attempt_count: 1, p_run_id: "run-attempt-1" }),
    ]);
    expect(admin.query.eq.mock.calls).toEqual([
      ["agent_job_id", "job-1"],
      ["attempt_count", 1],
      ["agent_job_id", "job-1"],
      ["attempt_count", 1],
    ]);
  });

  it("keeps the captured absolute deadline after dispatch and heartbeat delays", async () => {
    vi.useFakeTimers();
    const deadlineAt = new Date(Date.now() + 50).toISOString();
    await vi.advanceTimersByTimeAsync(30);
    mocked.processPipelineJob.mockImplementation(() => new Promise(() => {}));
    const admin = recoveryAdmin();
    const processing = runClaimedJob(admin as never, baseJob as never, { deadlineAt });
    await Promise.resolve();
    expect(mocked.processPipelineJob.mock.calls.at(-1)![0].deadlineAt).toBe(deadlineAt);
    const signal = mocked.processPipelineJob.mock.calls.at(-1)![0].signal as AbortSignal;
    await vi.advanceTimersByTimeAsync(20);
    await processing;
    expect(signal.aborted).toBe(true);
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith("fail_deadline_session_job_attempt", {
      p_job_id: "job-1",
      p_attempt_count: 1,
      p_run_id: "run-attempt-1",
      p_error: "Worker attempt exceeded its 20ms deadline.",
    });
  });

  it("retires an attempt that expired before execution without starting a processor", async () => {
    const admin = recoveryAdmin();
    await runClaimedJob(admin as never, baseJob as never, {
      deadlineAt: new Date(Date.now() - 1).toISOString(),
    });
    expect(mocked.processPipelineJob).not.toHaveBeenCalled();
    expect(admin.rpc).toHaveBeenCalledExactlyOnceWith("fail_deadline_session_job_attempt", {
      p_job_id: "job-1",
      p_attempt_count: 1,
      p_run_id: "run-attempt-1",
      p_error: "Worker attempt deadline expired before execution.",
    });
  });

  it("bounds stalled recovery and prevents its late lookup from issuing a write", async () => {
    vi.useFakeTimers();
    mocked.processPipelineJob.mockImplementation(() => new Promise(() => {}));
    const admin = recoveryAdmin();
    let resolveLookup!: (value: { data: { id: string }; error: null }) => void;
    admin.query.maybeSingle.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLookup = resolve;
        }),
    );
    const processing = runClaimedJob(admin as never, baseJob as never, {
      timeoutMs: 50,
      recoveryTimeoutMs: 10,
    });
    await vi.advanceTimersByTimeAsync(60);
    await processing;
    resolveLookup({ data: { id: "run-attempt-1" }, error: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(admin.rpc).not.toHaveBeenCalled();
  });
});

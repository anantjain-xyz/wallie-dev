import { describe, expect, it, vi } from "vitest";
import { WorkerAttemptDeadlineError } from "@/lib/pipeline/worker-attempt-deadline";
import {
  dispatchWork,
  ensureWorkflow,
  recoverAttempt,
  type AttemptParams,
  type AuthParams,
  type JobDispatch,
  type WorkflowBinding,
} from "./dispatch";

function fixture() {
  const dispatch: JobDispatch = {
    job_id: "job",
    attempt_count: 2,
    workspace_id: "workspace",
    workflow_id: "job-job-2",
    created_at: new Date().toISOString(),
    deadline_at: new Date(Date.now() + 60_000).toISOString(),
    dispatched_at: null,
    execution_started_at: null,
  };
  let pending = [dispatch];
  const job = { status: "running", attempt_count: 2 };
  const changes: Array<{ table: string; kind: string; data?: unknown }> = [];
  const from = (table: string) => {
    let kind = "select";
    let values: unknown;
    const builder = {
      select: () => builder,
      is: () => builder,
      order: () => builder,
      limit: () => builder,
      eq: () => builder,
      update: (data: unknown) => {
        kind = "update";
        values = data;
        return builder;
      },
      delete: () => {
        kind = "delete";
        return builder;
      },
      maybeSingle: async () => ({ data: table === "agent_jobs" ? job : null, error: null }),
      then: (resolve: (value: unknown) => unknown) => {
        if (kind !== "select") {
          changes.push({ table, kind, data: values });
          if (table === "worker_dispatches" && kind === "update") {
            dispatch.dispatched_at = new Date().toISOString();
            pending = [];
          }
          if (table === "worker_dispatches" && kind === "delete") pending = [];
          return Promise.resolve(resolve({ data: null, error: null }));
        }
        return Promise.resolve(
          resolve({ data: table === "worker_dispatches" ? pending : [], error: null }),
        );
      },
    };
    return builder;
  };
  const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
  const attempts: WorkflowBinding<AttemptParams> = {
    create: vi.fn().mockResolvedValue({}),
    get: vi.fn().mockResolvedValue({ status: vi.fn().mockResolvedValue({ status: "running" }) }),
  };
  const auth: WorkflowBinding<AuthParams> = { create: vi.fn(), get: vi.fn() };
  return {
    admin: { from, rpc } as unknown as Parameters<typeof dispatchWork>[0],
    attempts,
    auth,
    changes,
    rpc,
    dispatch,
    job,
  };
}

function interruptedFixture(status: "pending" | "claimed", expired = false) {
  const job = { id: "job", attempt_count: 2, status: "running" };
  const run = {
    id: "run",
    agent_job_id: job.id,
    attempt_count: job.attempt_count,
    workspace_id: "workspace",
    status: "running",
    source_recovery_required: false,
  };
  const publication = {
    run_id: run.id,
    job_id: job.id,
    attempt_count: job.attempt_count,
    status,
    deadline_at: new Date(Date.now() + (expired ? -60_000 : 60_000)).toISOString(),
    artifact_md: "Completed output saved before the interruption",
  };
  const receipts = [] as Array<typeof publication>;
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (
      name === "fail_stalled_session_job_attempt" ||
      name === "fail_deadline_session_job_attempt"
    ) {
      const saved = receipts.some(
        (receipt) =>
          receipt.run_id === args.p_run_id &&
          receipt.job_id === args.p_job_id &&
          receipt.attempt_count === args.p_attempt_count &&
          Date.parse(receipt.deadline_at) > Date.now(),
      );
      if (saved) return { data: "stale", error: null };
      run.status = "error";
      job.status = args.p_retry ? "queued" : "error";
      return { data: job.status, error: null };
    }
    throw new Error(`Unexpected recovery RPC ${name}`);
  });
  const from = vi.fn((table: string) => {
    const filters = new Map<string, unknown>();
    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => {
        filters.set(key, value);
        return query;
      },
      maybeSingle: async () => ({
        data:
          table === "agent_runs" &&
          filters.get("agent_job_id") === job.id &&
          filters.get("attempt_count") === job.attempt_count
            ? { ...run }
            : table === "workspace_agent_config"
              ? { value_json: 3 }
              : null,
        error: null,
      }),
    };
    return query;
  });
  return {
    admin: { from, rpc } as unknown as Parameters<typeof recoverAttempt>[0],
    job,
    run,
    publication,
    receipts,
    rpc,
  };
}

describe("durable workflow dispatch", () => {
  it("allows sign-in dispatch while agent claims remain paused", async () => {
    const f = fixture();
    const from = vi.spyOn(f.admin, "from");
    await dispatchWork(f.admin, f, {
      maxConcurrent: 10,
      timeoutMs: 1_800_000,
      dispatchJobs: false,
    });
    expect(from).not.toHaveBeenCalledWith("worker_dispatches");
    expect(f.attempts.create).not.toHaveBeenCalled();
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith("claim_next_worker_auth_dispatch");
  });
  it("resolves an ambiguous create using the same instance identity", async () => {
    const f = fixture();
    vi.mocked(f.attempts.create).mockRejectedValueOnce(new Error("ambiguous network timeout"));
    await ensureWorkflow(f.attempts, "job-job-2", {
      jobId: "job",
      attemptCount: 2,
      workflowId: "job-job-2",
    });
    expect(f.attempts.get).toHaveBeenCalledWith("job-job-2");
    expect(f.attempts.create).toHaveBeenCalledOnce();
  });

  it("leaves failed delivery pending and redelivers before claiming new work", async () => {
    const f = fixture();
    vi.mocked(f.attempts.create).mockRejectedValueOnce(new Error("offline"));
    vi.mocked(f.attempts.get).mockRejectedValueOnce(new Error("not found"));
    expect(await dispatchWork(f.admin, f, { maxConcurrent: 1, timeoutMs: 1_800_000 })).toEqual({
      delivered: 0,
      failed: 1,
    });
    expect(f.changes).toEqual([]);
    expect(await dispatchWork(f.admin, f, { maxConcurrent: 1, timeoutMs: 1_800_000 })).toEqual({
      delivered: 1,
      failed: 0,
    });
    expect(f.attempts.create).toHaveBeenNthCalledWith(2, {
      id: "job-job-2",
      params: { jobId: "job", attemptCount: 2, workflowId: "job-job-2" },
      locationHint: "wnam",
    });
    expect(f.changes).toEqual([
      expect.objectContaining({ table: "worker_dispatches", kind: "update" }),
    ]);
  });

  it("keeps an unknown Workflow pending after an ambiguous creation", async () => {
    const f = fixture();
    vi.mocked(f.attempts.create).mockRejectedValueOnce(new Error("ambiguous timeout"));
    vi.mocked(f.attempts.get).mockResolvedValueOnce({
      status: vi.fn().mockResolvedValue({ status: "unknown" }),
    });
    expect(await dispatchWork(f.admin, f, { maxConcurrent: 1, timeoutMs: 1_800_000 })).toEqual({
      delivered: 0,
      failed: 1,
    });
    expect(f.changes).toEqual([]);
  });

  it("logs a failed delivery's redacted error", async () => {
    const f = fixture();
    const secret = "ghs_0123456789abcdefghijklmnopqrstuvwxyzAB";
    vi.mocked(f.attempts.create).mockRejectedValueOnce(new Error("ambiguous timeout"));
    vi.mocked(f.attempts.get).mockRejectedValueOnce(
      new Error(`Workflow lookup failed: Authorization: Bearer ${secret}`),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await dispatchWork(f.admin, f, { maxConcurrent: 1, timeoutMs: 1_800_000 });
      expect(warn).toHaveBeenCalledExactlyOnceWith("[cloudflare-dispatch] delivery will retry", {
        error: expect.stringContaining("Error: Workflow lookup failed"),
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
    } finally {
      warn.mockRestore();
    }
  });

  it("logs a failed delivery with its underlying database error as the redacted cause", async () => {
    const f = fixture();
    const base = f.admin.from.bind(f.admin);
    const dbError = { code: "57014", message: "canceling statement due to statement timeout" };
    vi.spyOn(f.admin, "from").mockImplementation(((table: string) => {
      const builder = base(table as never);
      if (table !== "agent_jobs") return builder;
      return Object.assign(builder, {
        maybeSingle: async () => ({ data: null, error: dbError }),
      });
    }) as never);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      expect(await dispatchWork(f.admin, f, { maxConcurrent: 1, timeoutMs: 1_800_000 })).toEqual({
        delivered: 0,
        failed: 1,
      });
      expect(warn).toHaveBeenCalledExactlyOnceWith("[cloudflare-dispatch] delivery will retry", {
        error:
          "Error: Could not inspect dispatch ownership. <- caused by: canceling statement due to statement timeout",
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps an unconfirmed Workflow creation's error as the cause", async () => {
    const f = fixture();
    const createError = new Error("ambiguous timeout");
    vi.mocked(f.attempts.create).mockRejectedValueOnce(createError);
    vi.mocked(f.attempts.get).mockResolvedValueOnce({
      status: vi.fn().mockResolvedValue({ status: "unknown" }),
    });
    await expect(
      ensureWorkflow(f.attempts, "job-job-2", {
        jobId: "job",
        attemptCount: 2,
        workflowId: "job-job-2",
      }),
    ).rejects.toMatchObject({ message: "Workflow delivery is unconfirmed.", cause: createError });
  });

  it("claims at the configured deadline, up to the 24-hour ceiling", async () => {
    const f = fixture();
    f.dispatch.dispatched_at = new Date().toISOString();
    await dispatchWork(f.admin, f, { maxConcurrent: 1, timeoutMs: 86_400_000 });
    expect(f.rpc).toHaveBeenCalledWith(
      "claim_next_worker_dispatch",
      expect.objectContaining({ p_timeout_ms: 86_400_000 }),
    );
    expect(f.rpc.mock.calls.filter(([name]) => name === "claim_next_worker_dispatch")).toHaveLength(
      1,
    );
  });

  it("keeps dispatching at 30 minutes while the database predates a longer deadline", async () => {
    const f = fixture();
    const claimed = { ...f.dispatch, job_id: "job", workflow_id: "job-job-2" };
    f.rpc.mockImplementation(async (name: string, args?: { p_timeout_ms?: number }) => {
      if (name !== "claim_next_worker_dispatch") return { data: [], error: null };
      if ((args?.p_timeout_ms ?? 0) > 1_800_000)
        return { data: null, error: { message: "Invalid worker dispatch limits" } };
      return { data: [claimed], error: null };
    });
    await dispatchWork(f.admin, f, { maxConcurrent: 2, timeoutMs: 86_400_000 });
    const timeouts = f.rpc.mock.calls
      .filter(([name]) => name === "claim_next_worker_dispatch")
      .map(([, args]) => args.p_timeout_ms);
    // One rejected claim, then every slot claims at the portable deadline.
    expect(timeouts).toEqual([86_400_000, 1_800_000, 1_800_000]);
    expect(f.attempts.create).toHaveBeenCalled();
  });

  it("does not retry a rejected claim that is already within 30 minutes", async () => {
    const f = fixture();
    f.rpc.mockResolvedValue({ data: null, error: { message: "Invalid worker dispatch limits" } });
    await expect(
      dispatchWork(f.admin, f, { maxConcurrent: 1, timeoutMs: 1_800_000 }),
    ).rejects.toThrow("Could not claim workflow dispatch.");
    expect(f.rpc).toHaveBeenCalledOnce();
  });

  it("discards superseded attempts without launching an agent or blocking the outbox", async () => {
    const f = fixture();
    f.job.attempt_count = 3;
    await dispatchWork(f.admin, f, { maxConcurrent: 1, timeoutMs: 1_800_000 });
    expect(f.attempts.create).not.toHaveBeenCalled();
    expect(f.changes).toEqual([{ table: "worker_dispatches", kind: "delete", data: undefined }]);
  });

  it("settles an expired dispatch without starting a Workflow", async () => {
    const f = fixture();
    f.dispatch.deadline_at = new Date(Date.now() - 1_000).toISOString();
    f.rpc.mockResolvedValueOnce({ data: "error", error: null });
    await dispatchWork(f.admin, f, { maxConcurrent: 0, timeoutMs: 1_800_000 });
    expect(f.attempts.create).not.toHaveBeenCalled();
    expect(f.rpc).toHaveBeenCalledWith("fail_deadline_session_job_attempt", {
      p_job_id: "job",
      p_attempt_count: 2,
      p_run_id: undefined,
      p_error: "Worker attempt deadline expired before dispatch.",
    });
  });

  it("acknowledges an already-published exact run during recovery and reports it", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({
        data: { id: "run", status: "success", workspace_id: "workspace", session_id: "session" },
        error: null,
      }),
    };
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await recoverAttempt({ from: () => query, rpc } as never, "job", 2, "interrupted");
      expect(rpc).toHaveBeenCalledExactlyOnceWith("complete_session_job_attempt", {
        p_job_id: "job",
        p_attempt_count: 2,
        p_run_id: "run",
      });
      expect(consoleError).toHaveBeenCalledOnce();
      expect(JSON.parse(String(consoleError.mock.calls[0]?.[0]))).toEqual({
        kind: "wallie.recovery",
        version: 1,
        level: "error",
        origin: "cloudflare-dispatch",
        at: expect.any(String),
        event: "publication_ack_recovered",
        workspaceId: "workspace",
        sessionId: "session",
        jobId: "job",
        attemptCount: 2,
        runId: "run",
      });
    } finally {
      consoleError.mockRestore();
    }
  });

  it("reports no recovered acknowledgement when the attempt no longer needed one", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: false, error: null });
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({
        data: { id: "run", status: "success", workspace_id: "workspace", session_id: "session" },
        error: null,
      }),
    };
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await recoverAttempt({ from: () => query, rpc } as never, "job", 2, "interrupted");
      expect(rpc).toHaveBeenCalledOnce();
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("does not report a recovered acknowledgement when acknowledging fails", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: "unavailable" } });
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: async () => ({
        data: { id: "run", status: "success", workspace_id: "workspace", session_id: "session" },
        error: null,
      }),
    };
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(
        recoverAttempt({ from: () => query, rpc } as never, "job", 2, "interrupted"),
      ).rejects.toMatchObject({
        message: "Could not acknowledge published attempt.",
        cause: { message: "unavailable" },
      });
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("keeps the database error as the cause when interruption recovery cannot read or retire", async () => {
    const readError = { code: "57014", message: "statement timeout" };
    const unreadable = {
      select: () => unreadable,
      eq: () => unreadable,
      maybeSingle: async () => ({ data: null, error: readError }),
    };
    await expect(
      recoverAttempt({ from: () => unreadable, rpc: vi.fn() } as never, "job", 2, "interrupted"),
    ).rejects.toMatchObject({
      message: "Could not inspect interrupted attempt.",
      cause: readError,
    });

    const f = interruptedFixture("pending");
    const rpcError = { code: "40001", message: "could not serialize access" };
    f.rpc.mockResolvedValueOnce({ data: null, error: rpcError } as never);
    await expect(recoverAttempt(f.admin, "job", 2, "interrupted")).rejects.toMatchObject({
      message: "Could not recover interrupted attempt.",
      cause: rpcError,
    });
  });

  it.each(["pending", "claimed"] as const)(
    "preserves a saved %s intent when interruption recovery reaches the publication guard",
    async (status) => {
      const f = interruptedFixture(status);
      f.receipts.push(f.publication);
      await recoverAttempt(f.admin, "job", 2, "Cloudflare interrupted");
      expect(f.rpc).toHaveBeenCalledExactlyOnceWith("fail_stalled_session_job_attempt", {
        p_job_id: "job",
        p_attempt_count: 2,
        p_run_id: "run",
        p_error: "Cloudflare interrupted",
        p_retry: true,
        p_max_retries: 3,
      });
      expect(f.run.status).toBe("running");
      expect(f.job.status).toBe("running");
      expect(f.receipts).toEqual([f.publication]);
      expect(f.publication.artifact_md).toBe("Completed output saved before the interruption");
    },
  );

  it.each(["pending", "claimed"] as const)(
    "retires the interrupted %s attempt after the saved intent's original deadline",
    async (status) => {
      const f = interruptedFixture(status, true);
      f.receipts.push(f.publication);
      await recoverAttempt(
        f.admin,
        "job",
        2,
        new WorkerAttemptDeadlineError("Original deadline elapsed"),
      );
      expect(f.run.status).toBe("error");
      expect(f.job.status).toBe("error");
      expect(f.rpc).toHaveBeenCalledExactlyOnceWith("fail_deadline_session_job_attempt", {
        p_job_id: "job",
        p_attempt_count: 2,
        p_run_id: "run",
        p_error: "Original deadline elapsed",
      });
    },
  );

  it("recovers a lost combined prepare response using the committed intent rather than retiring the attempt", async () => {
    const f = interruptedFixture("pending");
    const prepare = async () => {
      f.receipts.push(f.publication);
      throw new Error("Combined preparation committed but its response was lost");
    };
    try {
      await prepare();
    } catch {
      await recoverAttempt(f.admin, "job", 2, "Workflow execution interrupted");
    }
    expect(f.run.status).toBe("running");
    expect(f.job.status).toBe("running");
    expect(f.receipts).toHaveLength(1);
    expect(f.rpc).toHaveBeenCalledExactlyOnceWith(
      "fail_stalled_session_job_attempt",
      expect.anything(),
    );
    expect(f.rpc).not.toHaveBeenCalledWith("fail_session_job_attempt", expect.anything());
  });
});

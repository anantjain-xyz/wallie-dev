import { workerControlEnvSchema } from "@/env/worker";
import { DEFAULT_WORKSPACE_CONCURRENCY_LIMIT } from "@/lib/agent-config/contracts";

export type WorkerConfig = {
  /** Hard wall-clock limit for an attempt, including setup and cleanup. */
  jobTimeoutMs: number;
  /** Optional local operator socket; disabled when unset. */
  controlSocketPath?: string;
  /** How often the worker polls for queued jobs (milliseconds). */
  pollIntervalMs: number;
  /** How often the worker sends a heartbeat (milliseconds). */
  heartbeatIntervalMs: number;
  /** How often the stall-detection sweep runs (milliseconds). */
  stallSweepIntervalMs: number;
  /** How often the reconciliation sweep runs (milliseconds). */
  reconcileIntervalMs: number;
  /** How often the sandbox reaper runs (milliseconds). */
  sandboxReapIntervalMs: number;
  /** Default stall timeout if not configured per-workspace (milliseconds). */
  defaultStallTimeoutMs: number;
  /** Workspace concurrency limit when the workspace has not saved one. */
  defaultConcurrencyLimit: number;
  /**
   * Maximum number of jobs this single worker process runs at once. Bounds
   * total simultaneous sandboxes/memory and acts as the global concurrency
   * dial; composes with (and is independent of) the per-workspace limit.
   */
  maxConcurrentJobs: number;
  /** Unique identifier for this worker instance. */
  workerId: string;
};

/** Build worker config with baked-in defaults and a generated worker id. */
export function parseWorkerConfig(): WorkerConfig {
  const controlEnv = workerControlEnvSchema.parse(process.env);
  return {
    jobTimeoutMs: controlEnv.WORKER_JOB_TIMEOUT_MS,
    controlSocketPath: controlEnv.WORKER_CONTROL_SOCKET,
    pollIntervalMs: 2_000,
    heartbeatIntervalMs: 10_000,
    stallSweepIntervalMs: 30_000,
    reconcileIntervalMs: 60_000,
    sandboxReapIntervalMs: 60_000,
    defaultStallTimeoutMs: 900_000, // 15 minutes
    defaultConcurrencyLimit: DEFAULT_WORKSPACE_CONCURRENCY_LIMIT,
    maxConcurrentJobs: controlEnv.WORKER_MAX_CONCURRENT_JOBS,
    workerId: `worker-${process.pid}-${Date.now()}`,
  };
}

import type { SupabaseClient } from "@supabase/supabase-js";

import type {
  BrowserScreenshotRuntime,
  BrowserVideoRuntime,
} from "@/lib/validation-evidence/browser-contract";
import type { Database, Tables } from "@/lib/supabase/database.types";
import type { ActiveAttempt } from "@/lib/worker/heartbeat-attempts";
import { redactedLogError } from "@/lib/worker/log-error";

import type { WorkerConfig } from "./config";
import { sendHeartbeat } from "./heartbeat";
import { claimNextJob, runClaimedJob } from "./loop";

type AdminClient = SupabaseClient<Database>;
type AgentJobRow = Tables<"agent_jobs">;

export interface SchedulerOptions {
  /** Returns true once draining or shutdown has been requested. */
  isShuttingDown: () => boolean;
  /** Sleep helper; injectable for tests. */
  delay?: (ms: number) => Promise<void>;
  browserRuntime?: BrowserScreenshotRuntime;
  browserVideoRuntime?: BrowserVideoRuntime;
}

export interface Scheduler {
  /** Drive the claim/run loop until shutdown is requested. */
  run(): Promise<void>;
  /** The jobs this worker is currently processing. */
  getActiveJobIds(): string[];
  /** The exact attempts behind those jobs, including one still unwinding. */
  getActiveAttempts(): ActiveAttempt[];
  /** After run() settles, wait for claimed jobs and their heartbeat writes. */
  waitForIdle(): Promise<void>;
}

/**
 * Bounded-concurrency job scheduler. A single worker process claims and runs
 * up to `config.maxConcurrentJobs` jobs at once, repeatedly filling its free
 * capacity from the concurrency-aware claim RPC (which still enforces the
 * per-workspace limit). The heartbeat reports the full in-flight set so the
 * stall detector never sweeps an attempt a live worker is holding.
 */
export function createScheduler(
  admin: AdminClient,
  config: WorkerConfig,
  options: SchedulerOptions,
): Scheduler {
  const inFlight = new Map<string, ActiveAttempt & { promise: Promise<void> }>();
  const heartbeats = new Set<Promise<void>>();
  const delay = options.delay ?? defaultDelay;

  function getActiveJobIds(): string[] {
    return [...new Set([...inFlight.values()].map((attempt) => attempt.jobId))];
  }

  function getActiveAttempts(): ActiveAttempt[] {
    return [...inFlight.values()].map(({ jobId, attemptCount }) => ({ jobId, attemptCount }));
  }

  function emitHeartbeat(): Promise<void> {
    const heartbeat = sendHeartbeat(admin, config.workerId, getActiveAttempts()).finally(() => {
      heartbeats.delete(heartbeat);
    });
    heartbeats.add(heartbeat);
    return heartbeat;
  }

  function startJob(job: AgentJobRow): void {
    // A lease can expire while its processor is still unwinding. Track both
    // attempts so old completion cannot erase its replacement's heartbeat or
    // make shutdown/capacity accounting forget work still running locally.
    const attemptKey = `${job.id}:${job.attempt_count}`;
    const promise = runClaimedJob(admin, job, {
      timeoutMs: config.jobTimeoutMs,
      ...(options.browserRuntime ? { browserRuntime: options.browserRuntime } : {}),
      ...(options.browserVideoRuntime ? { browserVideoRuntime: options.browserVideoRuntime } : {}),
    })
      .catch((error) => {
        // runClaimedJob is designed never to reject; guard anyway so an
        // unhandled rejection can't trip the process crash handlers.
        console.error("[worker] unexpected job failure", {
          error: redactedLogError(error),
          jobId: job.id,
        });
      })
      .finally(() => {
        inFlight.delete(attemptKey);
        // Stop advertising the freed job before the next interval tick.
        void emitHeartbeat();
      });
    inFlight.set(attemptKey, { jobId: job.id, attemptCount: job.attempt_count, promise });
  }

  async function run(): Promise<void> {
    while (!options.isShuttingDown()) {
      let hadError = false;

      // Fill phase: claim until we hit the per-process cap or run out of work.
      while (inFlight.size < config.maxConcurrentJobs && !options.isShuttingDown()) {
        // Keep the final slot available for production on multi-slot workers.
        const result = await claimNextJob(admin, config, {
          acceptBenchmarkTrials:
            config.maxConcurrentJobs === 1 || inFlight.size < config.maxConcurrentJobs - 1,
        });
        if (result.outcome === "error") {
          hadError = true;
          break;
        }
        if (result.outcome === "idle") {
          break;
        }
        startJob(result.job);
        // Advertise the newly-claimed job immediately so a job claimed between
        // heartbeat ticks is protected within the stall detector's window.
        await emitHeartbeat();
      }

      if (options.isShuttingDown()) break;

      // Wait phase: avoid busy-spinning.
      if (hadError) {
        // Back off so a failing RPC doesn't become a tight retry loop.
        await delay(config.pollIntervalMs * 2);
      } else if (inFlight.size > 0) {
        // At capacity, or holding work with nothing new to claim — wake when a
        // slot frees, but re-poll at least every interval to catch new work.
        await Promise.race([
          ...[...inFlight.values()].map((attempt) => attempt.promise),
          delay(config.pollIntervalMs),
        ]);
      } else {
        // Fully idle — nothing in flight and nothing to claim.
        await delay(config.pollIntervalMs);
      }
    }
  }

  async function waitForIdle(): Promise<void> {
    await Promise.allSettled([...inFlight.values()].map((attempt) => attempt.promise));
    // Completion removes a job before its final heartbeat finishes. These
    // writes must settle too, including when the in-flight set is already empty.
    await Promise.allSettled([...heartbeats]);
  }

  return { getActiveAttempts, getActiveJobIds, run, waitForIdle };
}

function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

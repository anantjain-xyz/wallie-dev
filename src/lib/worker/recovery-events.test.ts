import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createStallRateWindow,
  emitRecoveryEvents,
  RECOVERY_EVENT_LEVELS,
  reportStallSweep,
  type RecoveryEvent,
} from "./recovery-events";

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const attempt = (jobId: string) => ({
  workspaceId: "ws-1",
  sessionId: `session-${jobId}`,
  jobId,
  attemptCount: 1,
  runId: `run-${jobId}`,
});
const retry = (jobId: string): RecoveryEvent => ({
  event: "stall_retry",
  ...attempt(jobId),
  reason: "Stalled: no activity for 901s (timeout: 900s)",
});
const keys = (count: number) => Array.from({ length: count }, (_, index) => `job-${index}:1`);

type ConsoleSpy = { mock: { calls: unknown[][] } };
let warn: ConsoleSpy;
let error: ConsoleSpy;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function lines(spy: ConsoleSpy) {
  return spy.mock.calls.map((call: unknown[]) => {
    expect(call).toHaveLength(1);
    return JSON.parse(String(call[0])) as Record<string, unknown>;
  });
}

describe("emitRecoveryEvents", () => {
  it("writes one versioned JSON line per event at the event's level", () => {
    emitRecoveryEvents(
      [
        retry("job-1"),
        { event: "publication_ack_recovered", ...attempt("job-2") },
        {
          event: "orphan_stop_failed",
          workspaceId: "ws-1",
          provider: "vercel",
          sandboxId: "sbx-1",
          ageMs: 600_000,
          error: "stop rejected",
        },
      ],
      { origin: "node-worker", now: NOW },
    );

    expect(lines(warn)).toEqual([
      {
        kind: "wallie.recovery",
        version: 1,
        level: "warn",
        origin: "node-worker",
        at: "2026-12-09T12:00:00.000Z",
        event: "stall_retry",
        ...attempt("job-1"),
        reason: "Stalled: no activity for 901s (timeout: 900s)",
      },
    ]);
    expect(lines(error)).toEqual([
      {
        kind: "wallie.recovery",
        version: 1,
        level: "error",
        origin: "node-worker",
        at: "2026-12-09T12:00:00.000Z",
        event: "publication_ack_recovered",
        ...attempt("job-2"),
      },
      {
        kind: "wallie.recovery",
        version: 1,
        level: "error",
        origin: "node-worker",
        at: "2026-12-09T12:00:00.000Z",
        event: "orphan_stop_failed",
        workspaceId: "ws-1",
        provider: "vercel",
        sandboxId: "sbx-1",
        ageMs: 600_000,
        error: "stop rejected",
      },
    ]);
  });

  it("always reports a recovered publication acknowledgement at error level", () => {
    expect(RECOVERY_EVENT_LEVELS.publication_ack_recovered).toBe("error");
  });

  it("reports a maintenance publication adoption at warn level", () => {
    // Maintenance adopting a saved publication can follow a transient in-attempt
    // push failure as well as a dead worker, so it is not an error by itself.
    expect(RECOVERY_EVENT_LEVELS.publication_adoption_recovered).toBe("warn");
  });
});

describe("reportStallSweep", () => {
  it("emits a sweep's retry, terminal stall and recovered ack, then a high stall rate", () => {
    const observation = reportStallSweep(
      {
        claimedAttemptKeys: ["job-1:1", "job-2:1", "job-3:1", "job-4:1"],
        events: [
          retry("job-1"),
          { event: "stall_terminal", ...attempt("job-2"), reason: "Stalled" },
          { event: "publication_ack_recovered", ...attempt("job-3") },
        ],
      },
      { origin: "cloudflare-maintenance", now: NOW },
    );

    expect(observation).toEqual({ attempts: 4, stalled: 2, windowMs: null });
    expect(lines(warn).map(({ event }) => event)).toEqual(["stall_retry"]);
    expect(lines(error)).toEqual([
      expect.objectContaining({ event: "stall_terminal", jobId: "job-2" }),
      expect.objectContaining({ event: "publication_ack_recovered", jobId: "job-3" }),
      expect.objectContaining({
        event: "stall_rate_high",
        level: "error",
        origin: "cloudflare-maintenance",
        stalled: 2,
        attempts: 4,
        rate: 0.5,
        threshold: 0.05,
        windowMs: null,
      }),
    ]);
  });

  it("stays quiet at or below five percent of attempts", () => {
    reportStallSweep(
      { claimedAttemptKeys: keys(20), events: [retry("job-0")] },
      { origin: "node-worker", now: NOW },
    );
    expect(lines(warn).map(({ event }) => event)).toEqual(["stall_retry"]);
    expect(error).not.toHaveBeenCalled();
  });

  it("does not repeat a high rate on sweeps that stalled nothing new", () => {
    const rateWindow = createStallRateWindow();
    reportStallSweep(
      { claimedAttemptKeys: keys(2), events: [retry("job-0")] },
      { origin: "node-worker", now: NOW, rateWindow },
    );
    expect(lines(error).map(({ event }) => event)).toEqual(["stall_rate_high"]);

    const observation = reportStallSweep(
      { claimedAttemptKeys: keys(2), events: [] },
      { origin: "node-worker", now: NOW + 60_000, rateWindow },
    );
    expect(observation).toEqual({ attempts: 2, stalled: 1, windowMs: 3_600_000 });
    expect(error).toHaveBeenCalledOnce();
  });

  it("measures distinct attempts across sweeps in the rolling window", () => {
    // PR #142's failure mode: every attempt stalls, one or two per sweep.
    const rateWindow = createStallRateWindow(60 * 60_000);
    for (let sweep = 0; sweep < 30; sweep++) {
      const observation = reportStallSweep(
        { claimedAttemptKeys: [`job-${sweep}:1`, `job-${sweep + 1}:1`], events: [] },
        { origin: "node-worker", now: NOW + sweep * 60_000, rateWindow },
      );
      expect(observation.stalled).toBe(0);
    }
    // 31 distinct attempts seen; a single stall is about 3%.
    reportStallSweep(
      { claimedAttemptKeys: ["job-30:1"], events: [retry("job-30")] },
      { origin: "node-worker", now: NOW + 30 * 60_000, rateWindow },
    );
    expect(error).not.toHaveBeenCalled();

    // An hour later the old attempts have left the window.
    const observation = reportStallSweep(
      { claimedAttemptKeys: ["job-31:1"], events: [retry("job-31")] },
      { origin: "node-worker", now: NOW + 95 * 60_000, rateWindow },
    );
    expect(observation).toEqual({ attempts: 1, stalled: 1, windowMs: 3_600_000 });
    expect(lines(error)).toEqual([
      expect.objectContaining({ event: "stall_rate_high", stalled: 1, attempts: 1, rate: 1 }),
    ]);
  });
});

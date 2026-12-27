import type { WallieRealtimeConnectionState } from "./activity-summary";
import { recordRealtimeRecovery, type RecoveryDiagnostic } from "@/lib/telemetry/realtime-recovery";

export const RECOVERY_POLL_MS = 10_000;
export const RECOVERY_WATCHDOG_MS = 30_000;
/** Covers the SDK's first rejoin attempts after a join is dropped while a page opens. */
export const INITIAL_CONNECT_GRACE_MS = 6_000;
const RETRY_DELAYS = [1_000, 2_000, 5_000, 10_000, 30_000];

export function isOnline() {
  return typeof navigator === "undefined" || navigator.onLine;
}

export function isVisible() {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/** Busy optimistic mutations defer reconciliation without reporting an outage. */
export class RecoveryDeferredError extends Error {}

export type RecoverySource = {
  key: string;
  role: RecoveryDiagnostic["role"];
  required: boolean;
  subscribe: (
    onStatus: (status: string, error?: unknown) => void,
    isCurrent: () => boolean,
  ) => () => void;
  refresh: (signal: AbortSignal) => Promise<void>;
};
type Entry = RecoverySource & {
  generation: number;
  revision: number;
  closed: boolean;
  cleanup?: () => void;
  subscribed: boolean;
  synced: boolean;
  /** Has been subscribed and caught up at least once since it registered. */
  everLive: boolean;
  /** Until then, an interruption of a source that was never live stays unreported. */
  quietUntil: number;
  interrupted: boolean;
  refreshFailed: boolean;
  /** Its last read was put off by a busy page, so it still needs one even while live. */
  deferred: boolean;
  retryAt: number | null;
  retries: number;
};
type Snapshot = {
  connection: WallieRealtimeConnectionState;
  sources: Record<string, WallieRealtimeConnectionState>;
};
const initialSnapshot: Snapshot = { connection: "connecting", sources: {} };

/** Owns page subscriptions, never the shared Supabase socket. */
export function createRealtimeRecovery(
  options: {
    available?: () => boolean;
    online?: () => boolean;
    random?: () => number;
    report?: (event: RecoveryDiagnostic) => void;
  } = {},
) {
  const online = options.online ?? isOnline;
  const available = options.available ?? (() => online() && isVisible());
  const report = options.report ?? recordRealtimeRecovery;
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let snapshot = initialSnapshot;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let flight: AbortController | null = null;
  let pendingRefresh = false;
  // Sources that asked to re-read only themselves, when no page-wide read is pending.
  const pendingKeys = new Set<string>();
  let pollAt: number | null = null;
  let outageAt: number | null = null;
  // Whether the current outage was ever published; a silent one is not announced as restored.
  let outageShown = false;
  let recoveredUntil = 0;

  function sourceState(entry: Entry): WallieRealtimeConnectionState {
    if (!online()) return "offline";
    if (entry.refreshFailed) return "failed";
    if (entry.subscribed && entry.synced) return "live";
    if (entry.interrupted) {
      // A first join that drops moments after the page opens is still connecting.
      // It is retried the same way and reported only if it outlasts the grace.
      if (!entry.everLive && Date.now() < entry.quietUntil) return "connecting";
      return entry.synced ? "degraded" : "reconnecting";
    }
    return "connecting";
  }

  function publish() {
    const sources = Object.fromEntries(
      [...entries].map(([key, entry]) => [key, sourceState(entry)]),
    );
    const required = [...entries.values()].filter((entry) => entry.required);
    const states = required.map((entry) => sources[entry.key]);
    let connection: WallieRealtimeConnectionState = "live";
    if (!online()) connection = "offline";
    else if (!states.length) connection = "connecting";
    else {
      for (const state of ["failed", "reconnecting", "connecting", "degraded"] as const) {
        if (states.includes(state)) {
          connection = state;
          break;
        }
      }
    }
    if (connection === "live" && outageAt !== null) {
      report({
        event: "recovered",
        role: "page",
        reason: "none",
        duration_ms: Date.now() - outageAt,
      });
      outageAt = null;
      if (outageShown) recoveredUntil = Date.now() + 4_000;
      outageShown = false;
    }
    if (outageAt !== null && connection !== "connecting" && connection !== "live")
      outageShown = true;
    if (connection === "live" && recoveredUntil > Date.now()) connection = "recovered";
    const next = { connection, sources };
    if (JSON.stringify(next) !== JSON.stringify(snapshot)) {
      snapshot = next;
      listeners.forEach((listener) => listener());
    }
  }

  function interrupt(entry: Entry) {
    entry.interrupted = true;
    recoveredUntil = 0;
    if (entry.required && outageAt === null) outageAt = Date.now();
  }

  function schedule() {
    clearTimeout(timer);
    timer = undefined;
    if (!available() || !entries.size) return;
    const due = [...entries.values()].flatMap((entry) =>
      entry.retryAt === null ? [] : [entry.retryAt],
    );
    if (pollAt !== null) due.push(pollAt);
    if (recoveredUntil > Date.now()) due.push(recoveredUntil);
    // Publish an interruption that outlasts the opening grace.
    for (const entry of entries.values())
      if (entry.interrupted && !entry.everLive && entry.quietUntil > Date.now())
        due.push(entry.quietUntil);
    if (!due.length) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (!available()) return;
        for (const entry of entries.values()) {
          if (entry.retryAt !== null && entry.retryAt <= Date.now()) {
            interrupt(entry);
            connect(entry);
            requestRefresh();
          }
        }
        if (pollAt !== null && pollAt <= Date.now()) {
          pollAt = null;
          if (flight) requestRefresh();
          else void refresh();
        }
        publish();
        schedule();
      },
      Math.max(0, Math.min(...due) - Date.now()),
    );
  }

  function backoff(entry: Entry) {
    const delay = RETRY_DELAYS[Math.min(entry.retries++, RETRY_DELAYS.length - 1)];
    return delay * (0.8 + (options.random ?? Math.random)() * 0.4);
  }

  function connect(entry: Entry) {
    const generation = ++entry.generation;
    entry.cleanup?.(); // Invalidate callbacks BEFORE intentional removal.
    entry.cleanup = undefined;
    entry.subscribed = false;
    entry.closed = false;
    entry.retryAt = Date.now() + RECOVERY_WATCHDOG_MS;
    const isCurrent = () => entries.get(entry.key) === entry && generation === entry.generation;
    entry.cleanup = entry.subscribe((status, error) => {
      if (!isCurrent()) return;
      if (status === "SUBSCRIBED") {
        entry.revision++;
        entry.subscribed = true;
        entry.synced = false;
        entry.retryAt = null;
        // Only this source has a gap to catch up on; the others ask on their own join.
        requestRefresh(200, entry.key);
      } else if (["CLOSED", "CHANNEL_ERROR", "TIMED_OUT"].includes(status)) {
        const firstFailure = !entry.interrupted || entry.subscribed;
        entry.subscribed = false;
        if (firstFailure) {
          entry.synced = false;
          entry.revision++;
        }
        interrupt(entry);
        if (status === "CLOSED" && !entry.closed) {
          entry.closed = true;
          entry.retryAt = Date.now() + backoff(entry);
        } else entry.retryAt ??= Date.now() + RECOVERY_WATCHDOG_MS;
        if (firstFailure) {
          report({
            event: "subscription_failed",
            role: entry.role,
            reason: failureCategory(status, error),
            duration_ms: 0,
          });
          requestRefresh();
        }
      }
      publish();
      schedule();
    }, isCurrent);
    publish();
    schedule();
  }

  function requestRefresh(delay = 200, key?: string) {
    if (key === undefined) pendingRefresh = true;
    else pendingKeys.add(key);
    armRefresh(delay);
  }

  function armRefresh(delay = 200) {
    if (!available() || flight || refreshTimer !== undefined) return;
    // Batch subscription acknowledgements and simultaneous recovery signals.
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      void refresh(!pendingRefresh);
    }, delay);
  }

  async function refresh(scoped = false) {
    if (!available() || flight || !entries.size) return;
    const only = scoped ? new Set(pendingKeys) : null;
    pendingRefresh = false;
    pendingKeys.clear();
    const controller = new AbortController();
    flight = controller;
    // A scoped read leaves the page's outage poll on its own schedule.
    if (!only) pollAt = null;
    const batch = [...entries.values()]
      .filter((entry) => !only || only.has(entry.key))
      .map((entry) => {
        entry.deferred = false;
        return { entry, generation: entry.generation, revision: entry.revision };
      });
    // Bound hung fetches as well as failed ones; one flight per page.
    const timeout = setTimeout(() => controller.abort(), RECOVERY_POLL_MS);
    let deferred = false;
    await Promise.all(
      batch.map(async ({ entry, generation, revision }) => {
        try {
          await Promise.race([
            entry.refresh(controller.signal),
            new Promise<never>((_, reject) => {
              controller.signal.addEventListener(
                "abort",
                () => reject(new Error("Refresh aborted")),
                { once: true },
              );
            }),
          ]);
          if (
            entries.get(entry.key) !== entry ||
            generation !== entry.generation ||
            revision !== entry.revision ||
            flight !== controller
          )
            return;
          entry.synced = true;
          entry.refreshFailed = false;
          if (entry.interrupted)
            report({
              event: "refresh_succeeded",
              role: entry.role,
              reason: "none",
              duration_ms: 0,
            });
          if (entry.subscribed) {
            entry.everLive = true;
            entry.interrupted = false;
            entry.retries = 0;
          }
        } catch (error) {
          if (
            entries.get(entry.key) !== entry ||
            generation !== entry.generation ||
            revision !== entry.revision ||
            flight !== controller
          )
            return;
          if (error instanceof RecoveryDeferredError) {
            deferred = true;
            entry.deferred = true;
            return;
          }
          interrupt(entry);
          entry.synced = false;
          entry.refreshFailed = true;
          report({ event: "refresh_failed", role: entry.role, reason: "refresh", duration_ms: 0 });
        }
      }),
    );
    clearTimeout(timeout);
    if (flight !== controller) return;
    flight = null;
    const unsettled = [...entries.values()].some(
      (entry) => !entry.subscribed || !entry.synced || entry.deferred,
    );
    const nextPoll = deferred
      ? Date.now() + 1_000
      : unsettled
        ? Date.now() + RECOVERY_POLL_MS
        : null;
    // A scoped read keeps an earlier poll, but ends polling once every source is settled.
    pollAt = only && nextPoll !== null ? Math.min(pollAt ?? nextPoll, nextPoll) : nextPoll;
    publish();
    if (pendingRefresh || pendingKeys.size) armRefresh();
    schedule();
  }

  function resume() {
    if (!online()) {
      // Offline can precede (or entirely replace) the SDK's failure callback.
      // Invalidate old acknowledgements and reads; replace only these channels
      // once visible and online, then require a fresh acknowledgement + catch-up.
      for (const entry of entries.values()) {
        interrupt(entry);
        // Going offline was shown; what follows is a recovery, not the page opening.
        entry.quietUntil = 0;
        entry.generation++;
        entry.subscribed = false;
        entry.synced = false;
        entry.retryAt = Date.now();
      }
      flight?.abort();
      flight = null;
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
    }
    publish();
    if (available()) requestRefresh();
    schedule();
  }

  /** Showing the tab catches up; hiding it misses nothing, so it must not read. */
  function visibilityChanged() {
    if (document.visibilityState !== "hidden") resume();
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => initialSnapshot,
    register(source: RecoverySource) {
      const entry: Entry = {
        ...source,
        generation: 0,
        revision: 0,
        closed: false,
        subscribed: false,
        synced: false,
        everLive: false,
        quietUntil: Date.now() + INITIAL_CONNECT_GRACE_MS,
        interrupted: false,
        refreshFailed: false,
        deferred: false,
        retryAt: null,
        retries: 0,
      };
      const previous = entries.get(source.key);
      if (previous) {
        previous.generation++;
        previous.cleanup?.();
      }
      entries.set(source.key, entry);
      connect(entry);
      return () => {
        if (entries.get(entry.key) !== entry) return;
        entries.delete(entry.key);
        entry.generation++;
        entry.cleanup?.();
        publish();
        schedule();
      };
    },
    /**
     * Read every source at once when a page starts, without the wait that
     * merges bursts. A join during this read still gets its own catch-up read.
     */
    readFirst() {
      requestRefresh(0);
    },
    /**
     * Coalesce projection invalidations, including changes during an active read.
     * With a key, only that source re-reads; a page-wide read still covers it.
     */
    invalidate(key?: string) {
      requestRefresh(1_000, key);
    },
    retry() {
      if (!available() || flight || refreshTimer !== undefined) return;
      for (const entry of entries.values()) if (!entry.subscribed) connect(entry);
      requestRefresh();
    },
    attach() {
      window.addEventListener("online", resume);
      window.addEventListener("offline", resume);
      document.addEventListener("visibilitychange", visibilityChanged);
      publish();
      schedule();
      return () => {
        window.removeEventListener("online", resume);
        window.removeEventListener("offline", resume);
        document.removeEventListener("visibilitychange", visibilityChanged);
        clearTimeout(timer);
        clearTimeout(refreshTimer);
        refreshTimer = undefined;
        flight?.abort();
        flight = null;
      };
    },
  };
}

function failureCategory(status: string, error: unknown): RecoveryDiagnostic["reason"] {
  // Never send raw SDK errors (which can contain tokens or row/filter data).
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (/jwt|token|unauthoriz/i.test(message)) return "auth";
  if (/rate|too.many|limit/i.test(message)) return "limit";
  return status === "CLOSED" ? "closed" : status === "TIMED_OUT" ? "timeout" : "channel";
}

export type RealtimeRecovery = ReturnType<typeof createRealtimeRecovery>;

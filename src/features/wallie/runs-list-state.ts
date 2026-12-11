import { z } from "zod";

import { formatDurationMs } from "@/components/insights/format";
import { withFactoryQuery } from "@/features/factories/factory-selection";
import {
  runCatalogQuerySchema,
  type RunCatalogQuery,
} from "@/features/wallie/run-catalog-contracts";
import type { WorkspaceRunCatalogItem } from "@/features/wallie/run-catalog";
import { isWallieRunTerminalStatus } from "@/features/wallie/utils";
import { workspaceRunDetailPath, workspaceRunsPath } from "@/lib/routes";

const factoryScope = z.union([z.literal("all"), z.string().uuid()]);

export type RunsListSearchParams = Record<string, string | string[] | undefined>;

export function parseRunsListQuery(searchParams: RunsListSearchParams) {
  return runCatalogQuerySchema.safeParse(
    Object.fromEntries(
      Object.entries(searchParams).filter(([, value]) => value !== undefined && value !== ""),
    ),
  );
}

export function runsListPageHref(
  workspaceSlug: string,
  query: RunCatalogQuery,
  cursor?: string,
  factoryQuery?: string,
) {
  return withFactoryQuery(workspaceRunsPath(workspaceSlug, { ...query, cursor }), factoryQuery);
}

export function runsListHasFilters(query: RunCatalogQuery) {
  return Boolean(
    query.status || query.provider || query.sessionId || query.stageId || query.agentId,
  );
}

export function runFromListHref(
  workspaceSlug: string,
  runId: string,
  query: RunCatalogQuery,
  factoryQuery?: string,
) {
  const search = new URL(
    runsListPageHref(workspaceSlug, query, query.cursor, factoryQuery),
    "http://localhost",
  ).searchParams.toString();
  const detail = workspaceRunDetailPath(workspaceSlug, runId);
  return search ? `${detail}?${new URLSearchParams({ fromRuns: search })}` : detail;
}

export function runListReturn(
  workspaceSlug: string,
  raw: string | string[] | undefined,
): { href: string; label: string } | undefined {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return;
  const params = new URLSearchParams(raw);
  if (new Set(params.keys()).size !== params.size) return;
  const { factory, ...query } = Object.fromEntries(params);
  const scope = factoryScope.optional().safeParse(factory);
  const parsed = parseRunsListQuery(query);
  if (!scope.success || !parsed.success) return;
  return {
    href: runsListPageHref(workspaceSlug, parsed.data, parsed.data.cursor, scope.data),
    label: runsListHasFilters(parsed.data)
      ? "Back to filtered runs"
      : parsed.data.cursor
        ? "Back to older runs"
        : "Back to runs",
  };
}

export function runCatalogActivityWarning(run: WorkspaceRunCatalogItem) {
  if (run.transcript.expiredAt) return "Transcript expired";
  if (run.transcript.hasEvents) {
    if (run.transcript.captureInterrupted) return "Capture interrupted";
    if (!run.transcript.captureEnded && isWallieRunTerminalStatus(run.status)) {
      return "Capture incomplete";
    }
    return null;
  }
  return isWallieRunTerminalStatus(run.status) ? "No transcript entries." : null;
}

const supersededRecoveryLabel = "Newer attempt exists";

export function runCatalogRecoveryLabel(run: WorkspaceRunCatalogItem): string | null {
  const recovery = run.recovery;
  if (!recovery) return null;
  if (recovery.sourceRecoveryRequired) return "Source recovery needed";
  if (recovery.publication?.status === "pending" || recovery.publication?.status === "claimed") {
    return recovery.publication.deadlineExpired
      ? "Publication recovery expired"
      : "Publishing saved output";
  }
  if (recovery.queue.state === "retry_scheduled") return "Retry scheduled";
  if (run.newerRunId || recovery.queue.state === "superseded") return supersededRecoveryLabel;
  if (run.status !== "started" && run.status !== "running") return null;
  if (recovery.worker.state === "deadline_expired") return "Worker deadline exceeded";
  if (recovery.activity.state === "stale") return "No recent activity";
  return null;
}

/** One line under the status. A cause stays with its recovery action; a newer attempt is the note only when there is no action. Capture stays on the run page. */
export function runCatalogRowDetail(run: WorkspaceRunCatalogItem) {
  const label = runCatalogRecoveryLabel(run);
  const action = label === supersededRecoveryLabel ? null : label;
  const cause =
    run.status === "error" && !run.interrupted
      ? (run.failure?.categoryLabel ?? "Cause not recorded")
      : null;
  return {
    cause,
    /** The allowlisted cause sentence for the category, for the phone row's one cause line. */
    causeText: cause ? (run.failure?.cause ?? null) : null,
    action,
    retryAt:
      action === "Retry scheduled" && run.recovery?.queue.state === "retry_scheduled"
        ? run.recovery.queue.scheduledAt
        : null,
    superseded: action === null && label === supersededRecoveryLabel,
  };
}

function costAmount(value: number) {
  return value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

/** Unknown cost is never blank: the cell says why there is no amount yet. */
export function runCatalogCostCell(run: WorkspaceRunCatalogItem): {
  value: string;
  note: string | null;
  known: boolean;
} {
  const { totalCostUsd, costProvenance, finalized } = run.usage;
  if (totalCostUsd !== null && costProvenance !== "unavailable") {
    return {
      value: costAmount(totalCostUsd),
      note: `${costProvenance}${finalized ? "" : " · not final"}`,
      known: true,
    };
  }
  if (run.status === "queued") return { value: "not started", note: null, known: false };
  if (isRunActive(run.status)) return { value: "not reported yet", note: null, known: false };
  return { value: "unavailable", note: null, known: false };
}

export function isRunActive(status: WorkspaceRunCatalogItem["status"]) {
  return status === "started" || status === "running";
}

/** Started to finished, or started to now while the run is active; null when it cannot be known. */
export function runDurationMs(
  run: Pick<WorkspaceRunCatalogItem, "status" | "startedAt" | "finishedAt">,
  now: string | number,
) {
  if (!run.startedAt) return null;
  const start = Date.parse(run.startedAt);
  const end = run.finishedAt
    ? Date.parse(run.finishedAt)
    : isRunActive(run.status)
      ? typeof now === "number"
        ? now
        : Date.parse(now)
      : Number.NaN;
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null;
}

export function runDurationLabel(run: WorkspaceRunCatalogItem, now: string) {
  if (!run.startedAt) return "not started";
  const ms = runDurationMs(run, now);
  if (ms === null) return "unavailable";
  return formatDurationMs(ms, { style: isRunActive(run.status) ? "short" : "precise" });
}

/** A runs-list status line for the pill: the derived states keep their product labels. */
export function runStatusLabel(run: WorkspaceRunCatalogItem) {
  return run.interrupted ? "Interrupted" : run.status === "started" ? "Starting" : undefined;
}

/** Active, but no activity saved for longer than the workspace stall limit ("No recent activity"). */
export function runIsQuiet(run: WorkspaceRunCatalogItem) {
  return isRunActive(run.status) && run.recovery?.activity.state === "stale";
}

export function runQuietMs(run: WorkspaceRunCatalogItem, now: string) {
  const observed = run.recovery?.activity.observedAt ?? run.lastActivityAt;
  if (!observed) return null;
  const ms = Date.parse(now) - Date.parse(observed);
  return Number.isFinite(ms) ? Math.max(0, ms) : null;
}

export type RunsInFlightCounts = {
  running: number;
  starting: number;
  queued: number;
  quiet: number;
  /** Running runs whose activity could not be read, so they can be neither quiet nor cleared. */
  unassessed: number;
  /** A status read stopped at its page limit, so its count is a lower bound. */
  runningTruncated: boolean;
  queuedTruncated: boolean;
};

export function summarizeRunsInFlight(
  runs: readonly WorkspaceRunCatalogItem[],
  truncated: { queued: boolean; started: boolean; running: boolean },
): RunsInFlightCounts {
  return {
    running: runs.filter((run) => isRunActive(run.status)).length,
    starting: runs.filter((run) => run.status === "started").length,
    queued: runs.filter((run) => run.status === "queued").length,
    quiet: runs.filter(runIsQuiet).length,
    unassessed: runs.filter(
      (run) =>
        isRunActive(run.status) &&
        run.recovery?.activity.state !== "stale" &&
        run.recovery?.activity.state !== "recent",
    ).length,
    runningTruncated: truncated.running || truncated.started,
    queuedTruncated: truncated.queued,
  };
}

/** Quiet runs first (longest silence first), then running by start, then queued by age. */
export function orderRunsInFlight(runs: readonly WorkspaceRunCatalogItem[], now: string) {
  const rank = (run: WorkspaceRunCatalogItem) =>
    runIsQuiet(run) ? 0 : isRunActive(run.status) ? 1 : 2;
  const time = (run: WorkspaceRunCatalogItem) =>
    rank(run) === 0
      ? -(runQuietMs(run, now) ?? 0)
      : Date.parse(rank(run) === 1 ? (run.startedAt ?? run.createdAt) : run.createdAt);
  return [...runs].sort((a, b) => rank(a) - rank(b) || time(a) - time(b));
}

export const RUN_PROVIDER_LABELS: Record<string, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  cursor: "Cursor",
  opencode: "OpenCode",
};

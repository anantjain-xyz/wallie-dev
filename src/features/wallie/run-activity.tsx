"use client";

import dynamic from "next/dynamic";
import { memo, type ReactNode, useId, useMemo } from "react";

import { Button } from "@/components/ui/button";
import { useSessionRunFocus } from "@/features/sessions/detail/session-activity-presentation";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { ShimmerText } from "@/components/shared/shimmer-text";
import { TimeDisplay } from "@/components/shared/time-display";
import { MetadataItem, MetadataList } from "@/components/ui/page-shell";
import { agentRunStatusValue } from "@/components/ui/status";
import {
  compactActivityText,
  currentOperationLabel,
  connectionStateCopy,
  isConnectionInterrupted,
  runStatusLabel,
  isRunActivityStalled,
  lastActivityTimestamp,
  type WallieRealtimeConnectionState,
} from "@/features/wallie/activity-summary";
import { TranscriptList, TranscriptRow } from "@/features/wallie/run-transcript-row";
import type { WallieRun, WallieRunMessage, WallieRunUsage } from "@/features/wallie/types";
import { LiveConnectionNotice } from "./live-connection-notice";
import { cn } from "@/lib/utils";
import {
  sanitizeRunFailureDiagnostic,
  VERCEL_SANDBOX_FAILURE_DIAGNOSTIC_MAX_LENGTH,
} from "@/lib/pipeline/failure-diagnostic";

// Read with the card's first opening, so pages that only list runs don't ship it.
const SessionRunTranscript = dynamic(
  () =>
    import("@/features/wallie/run-transcript-live").then(
      ({ SessionRunTranscript }) => SessionRunTranscript,
    ),
  {
    loading: () => (
      <section aria-label="Transcript" className="min-w-0">
        <h3 className="text-sm font-semibold text-foreground">Transcript</h3>
        <p className="mt-2 type-body text-muted" role="status">
          Loading transcript…
        </p>
      </section>
    ),
  },
);

export function formatRunStageName(run: Pick<WallieRun, "stageName" | "stageSlug">) {
  if (run.stageName) return run.stageName;
  const stage = run.stageSlug
    ?.split(/[-_\s]+/g)
    .filter(Boolean)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ");
  return stage || "Session";
}

function formatStageRunLabel(run: WallieRun) {
  return `${formatRunStageName(run)} run`;
}

function formatUsageTokens(value: number): string {
  // The first count that rounds to 1.0M; just under it would print as "1000.0k".
  if (value >= 999_950) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export function formatWallieRunUsage(usage: WallieRunUsage): string {
  const parts: string[] = [];
  if (usage.inputTokens !== null && usage.outputTokens !== null) {
    parts.push(
      `${formatUsageTokens(usage.inputTokens)} in / ${formatUsageTokens(usage.outputTokens)} out tokens (${usage.tokenProvenance})`,
    );
  } else if (usage.finalized) {
    parts.push("tokens unavailable");
  }
  if (usage.totalCostUsd !== null) {
    parts.push(`$${usage.totalCostUsd.toFixed(6)} cost (${usage.costProvenance})`);
  } else if (usage.finalized) {
    parts.push("cost unavailable");
  }
  if (parts.length === 0) return "Usage not reported";
  return `Usage: ${parts.join(" · ")}`;
}

function formatRequestedBy(run: WallieRun) {
  const member = run.requestedByMember;
  if (member) {
    if (member.fullName?.trim()) return member.fullName.trim();
    if (member.username?.trim()) return member.username.trim();
    if (member.kind === "system") return "Wallie";
    if (member.role === "owner") return "workspace owner";
    if (member.role === "admin") return "workspace admin";
    return "workspace member";
  }
  if (run.requestedByMemberId) return "workspace member";
  switch (run.requesterKind) {
    case "service":
      return run.requesterServiceName ?? "Service account";
    case "human":
      // Deleting an account clears the member from the runs it requested.
      return "Former member";
    case "system":
      return "Wallie";
    default:
      return "Not recorded";
  }
}

export type WallieRunCardProps = {
  actionPending: boolean;
  branchName: string | null;
  cancelLocked: boolean;
  cancelControl?: ReactNode;
  /** A row inside its stage's group: the group names the stage, so the row doesn't. */
  compact?: boolean;
  connectionState: WallieRealtimeConnectionState;
  isExpanded: boolean;
  isPrimary?: boolean;
  historyLabel?: string;
  messagesLoaded: boolean;
  messagesLoadFailed: boolean;
  nowMs: number;
  onCancel: (runId: string) => Promise<void>;
  onRetry: (runId: string) => Promise<void>;
  onToggle: (runId: string) => void;
  onReconnect?: () => void;
  renderNow: string;
  retryLocked: boolean;
  retryStageName?: string;
  retryDescription?: string;
  retryConfiguration?: string;
  /** Why a failed or stopped run offers no retry. Shown only where a retry would otherwise be. */
  retryUnavailableReason?: string | null;
  run: WallieRun;
  stallTimeoutMs: number;
  /** Omit only for fixture runs that no workspace can serve a transcript for. */
  workspaceId?: string;
};

export const WallieRunCard = memo(function WallieRunCard({
  actionPending,
  branchName,
  cancelLocked,
  cancelControl,
  compact = false,
  connectionState,
  isExpanded,
  isPrimary = false,
  historyLabel,
  messagesLoaded,
  messagesLoadFailed,
  nowMs,
  onCancel,
  onRetry,
  onToggle,
  onReconnect,
  renderNow,
  retryLocked,
  retryStageName,
  retryDescription,
  retryConfiguration,
  retryUnavailableReason,
  run,
  stallTimeoutMs,
  workspaceId,
}: WallieRunCardProps) {
  const focused = useSessionRunFocus();
  const prominent = isPrimary && focused;
  const runDetailsId = `wallie-run-details-${run.id}`;
  const stalled = isRunActivityStalled({
    createdAt: run.createdAt,
    isActive: run.isActive,
    lastActivityAt: run.lastActivityAt,
    nowMs,
    stallTimeoutMs,
    status: run.status,
  });
  const disconnected = isConnectionInterrupted(connectionState);
  const working = run.isActive && (run.status === "running" || run.status === "started");
  const operation = runStatusLabel({ run, stalled });
  const progress = run.messages.findLast(
    (message) => ["text", "progress"].includes(message.kind) && message.messageMd.trim(),
  );
  const latest = run.messages.at(-1);
  // Usage is finalized after the run ends; an unfinished run has nothing missing to report yet.
  const usage =
    run.isActive &&
    !run.usage.finalized &&
    run.usage.inputTokens === null &&
    run.usage.outputTokens === null &&
    run.usage.totalCostUsd === null
      ? null
      : formatWallieRunUsage(run.usage);
  // The activity timestamp starts as the run's own creation time. Name it "last activity"
  // only once there is activity to point at, or its absence is the news.
  const showLastActivity =
    run.isActive && run.status !== "queued" && (run.messages.length > 0 || stalled);
  const retryable = run.status === "error" || run.status === "canceled";
  const retryNote =
    isPrimary || isExpanded
      ? run.canRetry
        ? retryDescription
        : retryable
          ? retryUnavailableReason
          : null
      : null;

  const status = (
    <span
      className={cn(
        "font-medium",
        prominent && "rounded-full bg-control-muted px-2 py-0.5 text-xs",
        run.status === "error" && "text-danger",
      )}
      data-status={agentRunStatusValue(run.status)}
      role="status"
    >
      <ShimmerText active={working && !stalled && !disconnected}>{operation}</ShimmerText>
    </span>
  );
  const canStop = isPrimary && cancelControl !== undefined ? Boolean(cancelControl) : run.canCancel;
  // While a run is working nothing needs the reader, so Stop sits after the activity.
  const controlsAfterActivity = prominent && run.isActive;
  const controls = (
    <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
      {isPrimary && cancelControl !== undefined ? (
        cancelControl
      ) : run.canCancel ? (
        <Button
          className={cn("ui-button", prominent && "text-danger")}
          disabled={cancelLocked}
          onClick={() => void onCancel(run.id)}
          type="button"
        >
          {actionPending ? "Stopping…" : "Stop run"}
        </Button>
      ) : null}
      {run.canRetry && (isPrimary || isExpanded) ? (
        <Button
          aria-describedby={retryNote ? `wallie-retry-description-${run.id}` : undefined}
          className="ui-button"
          disabled={retryLocked}
          onClick={() => void onRetry(run.id)}
          type="button"
        >
          {actionPending ? "Retrying…" : retryStageName ? `Retry ${retryStageName}` : "Retry run"}
        </Button>
      ) : null}
    </div>
  );
  const toggle = (
    <button
      aria-controls={runDetailsId}
      aria-expanded={isExpanded}
      className={cn(
        "flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-content py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
        prominent ? "text-xs text-muted" : "grow basis-32 text-sm",
      )}
      onClick={() => onToggle(run.id)}
      type="button"
    >
      <ChevronDownIcon
        aria-hidden="true"
        className={cn(
          "size-3.5 shrink-0 text-muted transition-transform motion-reduce:transition-none",
          !isExpanded && "-rotate-90",
        )}
      />
      {prominent ? (
        isExpanded ? (
          "Hide transcript"
        ) : (
          "View transcript"
        )
      ) : (
        <>
          {status} {compact ? null : <span className="text-muted">{formatStageRunLabel(run)}</span>}{" "}
          <span className="text-muted">Attempt {run.attemptCount}</span>{" "}
          <TimeDisplay
            absoluteStyle="short"
            className="text-xs tabular-nums text-muted"
            initialNow={renderNow}
            value={run.createdAt}
          />{" "}
          {historyLabel ? <span className="text-xs text-muted">{historyLabel}</span> : null}{" "}
          {run.startedAt ? (
            <span className="type-annotation tabular-nums text-muted">
              ·{" "}
              <TimeDisplay
                active={run.isActive}
                endValue={run.finishedAt}
                initialNow={renderNow}
                value={run.startedAt}
                variant="elapsed"
              />
            </span>
          ) : null}
        </>
      )}
    </button>
  );

  return (
    <article
      id={`wallie-run-${run.id}`}
      tabIndex={-1}
      aria-label={
        isPrimary ? (run.isActive ? "Current Wallie run" : "Latest Wallie run") : undefined
      }
      className={cn(
        "min-w-0",
        prominent ? "py-1" : "py-3",
        !prominent && !isExpanded && !run.isActive && "run-history-group",
      )}
      data-run-id={run.id}
      data-wallie-summary={isPrimary ? "" : undefined}
    >
      {isPrimary ? (
        <p className="mb-2 text-xs font-medium text-muted">
          {run.isActive ? "Current" : "Latest"} {formatRunStageName(run)} attempt
        </p>
      ) : null}
      {prominent ? (
        <>
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-base font-semibold text-foreground">
                  {formatStageRunLabel(run)}
                </h2>
                {status}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums text-muted">
                <span>Attempt {run.attemptCount}</span>
                <span aria-hidden="true">·</span>
                <TimeDisplay initialNow={renderNow} value={run.createdAt} />
                {run.isActive ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {run.status === "queued" ? "Queued for " : "Elapsed "}
                      <TimeDisplay
                        active
                        initialNow={renderNow}
                        value={run.startedAt ?? run.createdAt}
                        variant="elapsed"
                      />
                    </span>
                  </>
                ) : run.startedAt && run.finishedAt ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Ran for{" "}
                      <TimeDisplay
                        endValue={run.finishedAt}
                        initialNow={renderNow}
                        value={run.startedAt}
                        variant="elapsed"
                      />
                    </span>
                  </>
                ) : null}
                {showLastActivity ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Last activity{" "}
                      <TimeDisplay
                        active
                        variant="relative"
                        initialNow={renderNow}
                        value={lastActivityTimestamp(run)}
                      />
                    </span>
                  </>
                ) : null}
              </div>
            </div>
            {controlsAfterActivity ? null : controls}
          </div>
          {usage ? <p className="mt-2 text-xs leading-5 text-muted">{usage}</p> : null}
          {!isExpanded && run.isActive ? (
            <div className="mt-4 min-w-0 space-y-2 rounded-content bg-control-muted p-3 sm:p-4">
              {latest?.kind === "tool_call" && working && !stalled ? (
                <p className="text-xs text-muted">{currentOperationLabel({ run, stalled })}</p>
              ) : progress ? (
                <p className="text-xs text-muted">Latest update</p>
              ) : null}
              {run.status === "queued" ? (
                <p className="text-sm text-foreground">
                  Waiting to start. Activity will appear here once the run begins.
                </p>
              ) : progress ? (
                <div className="text-sm leading-6 text-foreground">
                  <ActivityText text={progress.messageMd} />
                </div>
              ) : (
                <p className="text-sm text-foreground">
                  {latest
                    ? "Open the transcript for activity details."
                    : "Activity will appear here as the run progresses."}
                </p>
              )}
            </div>
          ) : null}
        </>
      ) : (
        <div className="flex min-w-0 flex-wrap items-start gap-3">
          {toggle}
          {controls}
        </div>
      )}

      {run.status === "error" ? (
        <div
          className={cn(
            "mt-3 break-words rounded-content text-sm text-danger [overflow-wrap:anywhere]",
            prominent ? "bg-danger-soft p-3" : "pl-6",
          )}
          role="status"
        >
          <p className="font-medium">
            {run.failure
              ? `${run.failure.categoryLabel}: ${run.failure.cause}`
              : "Failure cause wasn’t recorded"}
          </p>
          <p className="mt-1 text-xs leading-5 text-muted">
            {run.failure?.recovery ??
              (run.messages.length > 0 || !messagesLoaded
                ? "Check run activity before retrying."
                : "Ask a workspace admin before retrying.")}
          </p>
        </div>
      ) : null}
      {retryNote ? (
        <p
          className={cn("mt-2 text-xs leading-5 text-muted", !prominent && "pl-6")}
          id={`wallie-retry-description-${run.id}`}
        >
          {retryNote}
        </p>
      ) : null}
      {!prominent && isExpanded && usage ? (
        <p className="mt-2 pl-6 text-xs leading-5 text-muted">{usage}</p>
      ) : null}
      {isPrimary || isExpanded ? (
        <LiveConnectionNotice
          state={connectionState}
          onRetry={onReconnect}
          retryLabel="Reconnect"
          className={prominent ? undefined : "pl-6"}
        />
      ) : null}
      {stalled ? (
        <p className={cn("mt-2 text-sm text-warning", !prominent && "pl-6")} role="status">
          This run may be stalled.
          {!cancelLocked && canStop ? " Stop it before retrying." : ""}
        </p>
      ) : null}

      {prominent ? (
        <div className="mt-3 flex min-w-0 flex-wrap items-center justify-between gap-3">
          {toggle}
          {controlsAfterActivity && canStop ? controls : null}
        </div>
      ) : null}
      <div id={runDetailsId} hidden={!isExpanded}>
        {isExpanded ? (
          <div
            className={cn(
              "mt-3 min-w-0 space-y-3 border-t border-border/40 pt-3",
              !prominent && "sm:ml-6",
            )}
          >
            {workspaceId ? <SessionRunTranscript runId={run.id} workspaceId={workspaceId} /> : null}
            <WallieNotes messages={run.messages} />
            {messagesLoadFailed ? (
              <p className="text-sm text-danger" role="status">
                Couldn’t load this run’s messages. Close and reopen it to retry.
              </p>
            ) : null}
            <details className="min-w-0 border-t border-border/40 pt-2 type-annotation text-muted">
              <summary className="cursor-pointer py-1 focus-visible:outline-accent">
                Run details
              </summary>
              <MetadataList className="mt-1" variant="compact">
                {run.canRetry && retryConfiguration ? (
                  <MetadataItem
                    className="basis-full"
                    label="Retry configuration"
                    value={retryConfiguration}
                  />
                ) : null}
                <MetadataItem label="Agent" value={`${run.modelProvider}/${run.modelName}`} />
                {!prominent ? <MetadataItem label="Attempt" value={run.attemptCount} /> : null}
                <MetadataItem label="Requester" value={formatRequestedBy(run)} />
                <MetadataItem label="Connection" value={connectionStateCopy(connectionState)} />
                <MetadataItem
                  label={run.startedAt ? "Started" : "Created"}
                  value={
                    <TimeDisplay initialNow={renderNow} value={run.startedAt ?? run.createdAt} />
                  }
                />
                {run.finishedAt ? (
                  <MetadataItem
                    label="Ended"
                    value={<TimeDisplay initialNow={renderNow} value={run.finishedAt} />}
                  />
                ) : null}
                <MetadataItem
                  label="Last event"
                  value={<TimeDisplay initialNow={renderNow} value={lastActivityTimestamp(run)} />}
                />
              </MetadataList>
              <MetadataList className="mt-1" variant="compact">
                <MetadataItem label="Run ID" copyValue={run.id} />
                {branchName ? (
                  <MetadataItem label="Branch" copyValue={branchName} truncate="middle" />
                ) : null}
                {run.sandboxId ? (
                  <MetadataItem
                    label="Sandbox"
                    copyValue={`${run.sandboxProvider ? `${run.sandboxProvider}/` : ""}${run.sandboxId}`}
                    truncate="middle"
                  />
                ) : null}
              </MetadataList>
            </details>
          </div>
        ) : null}
      </div>
    </article>
  );
});

function ActivityText({ text }: { text: string }) {
  const compact = compactActivityText(text);
  if (text.trim().length <= 180 && !text.includes("\n")) {
    return <p className="break-words [overflow-wrap:anywhere]">{text}</p>;
  }
  return (
    <details className="min-w-0">
      <summary className="cursor-pointer break-words focus-visible:outline-accent [overflow-wrap:anywhere]">
        {compact}
      </summary>
      <p className="mt-2 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{text}</p>
    </details>
  );
}

/**
 * What Wallie itself recorded about the run, outside the agent's ordered
 * transcript: checkpoint and cleanup notes, and failure diagnostics.
 */
function WallieNotes({ messages }: { messages: WallieRunMessage[] }) {
  const headingId = useId();
  const notes = useMemo(
    () =>
      messages.filter(
        (message) =>
          message.sequence === undefined &&
          ["progress", "completion", "error"].includes(message.kind),
      ),
    [messages],
  );
  if (!notes.length) return null;
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <h3 className="text-sm font-semibold text-foreground" id={headingId}>
        Wallie notes
      </h3>
      <TranscriptList label="Wallie notes">
        {notes.map((note) => (
          <TranscriptRow
            createdAt={note.createdAt}
            key={note.id}
            label={note.kind === "error" ? "Error" : "Note"}
            text={
              note.kind === "error"
                ? sanitizeRunFailureDiagnostic(
                    note.messageMd.replace(/^\*\*Error:\*\*\s*/, ""),
                    VERCEL_SANDBOX_FAILURE_DIAGNOSTIC_MAX_LENGTH,
                  )
                : note.messageMd
            }
          />
        ))}
      </TranscriptList>
    </section>
  );
}

"use client";

import { memo, type ReactNode, useMemo, useState } from "react";

import { useSessionRunFocus } from "@/features/sessions/detail/session-activity-presentation";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import { ShimmerText } from "@/components/shared/shimmer-text";
import { TimeDisplay } from "@/components/shared/time-display";
import { agentRunStatusValue } from "@/components/ui/status";
import {
  compactActivityText,
  currentOperationLabel,
  connectionStateCopy,
  isConnectionInterrupted,
  runStatusLabel,
  groupActivityMessages,
  isRunActivityStalled,
  lastActivityTimestamp,
  messagesEmptyCopy,
  messagesFailedCopy,
  messagesLoadingCopy,
  type WallieRealtimeConnectionState,
} from "@/features/wallie/activity-summary";
import { formatToolPayload, summarizeToolUse } from "@/features/wallie/run-message-body";
import type { WallieRun, WallieRunMessage, WallieRunUsage } from "@/features/wallie/types";
import { LiveConnectionNotice } from "./live-connection-notice";
import { cn } from "@/lib/utils";
import {
  sanitizeRunFailureDiagnostic,
  VERCEL_SANDBOX_FAILURE_DIAGNOSTIC_MAX_LENGTH,
} from "@/lib/pipeline/failure-diagnostic";

function formatStageRunLabel(run: WallieRun) {
  if (run.stageName) return `${run.stageName} run`;
  const stage = run.stageSlug
    ?.split(/[-_\s]+/g)
    .filter(Boolean)
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ");
  return `${stage || "Session"} run`;
}

function formatUsageTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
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
  return run.requestedByMemberId ? "workspace member" : "Wallie";
}

export type WallieRunCardProps = {
  actionPending: boolean;
  branchName: string | null;
  cancelLocked: boolean;
  cancelControl?: ReactNode;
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
};

export const WallieRunCard = memo(function WallieRunCard({
  actionPending,
  branchName,
  cancelLocked,
  cancelControl,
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
}: WallieRunCardProps) {
  const focused = useSessionRunFocus();
  const prominent = isPrimary && focused;
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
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
  const controls = (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      {isPrimary && cancelControl !== undefined ? (
        cancelControl
      ) : run.canCancel ? (
        <button
          className={cn("ui-button", prominent && "text-danger")}
          disabled={cancelLocked}
          onClick={() => void onCancel(run.id)}
          type="button"
        >
          {actionPending ? "Stopping…" : "Stop run"}
        </button>
      ) : null}
      {run.canRetry && (isPrimary || isExpanded) ? (
        <button
          aria-describedby={retryNote ? `wallie-retry-description-${run.id}` : undefined}
          className="ui-button"
          disabled={retryLocked}
          onClick={() => void onRetry(run.id)}
          type="button"
        >
          {actionPending ? "Retrying…" : retryStageName ? `Retry ${retryStageName}` : "Retry run"}
        </button>
      ) : null}
    </div>
  );
  const toggle = (
    <button
      aria-controls={runDetailsId}
      aria-expanded={isExpanded}
      className={cn(
        "flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-[4px] py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
        prominent ? "text-xs text-muted" : "flex-1 text-sm",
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
          "Hide full log"
        ) : (
          "View full log"
        )
      ) : (
        <>
          {status} <span className="text-muted">{formatStageRunLabel(run)}</span>{" "}
          <span className="text-muted">Attempt {run.attemptCount}</span>{" "}
          <TimeDisplay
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
          {run.isActive ? "Current" : "Latest"} {formatStageRunLabel(run).replace(/ run$/, "")}{" "}
          attempt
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
            {controls}
          </div>
          {usage ? <p className="mt-2 text-xs leading-5 text-muted">{usage}</p> : null}
          {!isExpanded && run.isActive ? (
            <div className="mt-4 min-w-0 space-y-2 rounded-[6px] bg-control-muted p-3 sm:p-4">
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
                    ? "Open the full log for activity details."
                    : "Activity will appear here as the run progresses."}
                </p>
              )}
            </div>
          ) : null}
        </>
      ) : (
        <div className="flex min-w-0 items-start gap-3">
          {toggle}
          {controls}
        </div>
      )}

      {run.status === "error" ? (
        <div
          className={cn(
            "mt-3 break-words rounded-[6px] text-sm text-danger [overflow-wrap:anywhere]",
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
          {!cancelLocked &&
          (isPrimary && cancelControl !== undefined ? Boolean(cancelControl) : run.canCancel)
            ? " Stop it before retrying."
            : ""}
        </p>
      ) : null}

      {prominent ? <div className="mt-3">{toggle}</div> : null}
      <div id={runDetailsId} hidden={!isExpanded}>
        {isExpanded ? (
          <div
            className={cn(
              "mt-3 min-w-0 space-y-3 border-t border-border/40 pt-3",
              !prominent && "sm:ml-6",
            )}
          >
            <RunMessageTimeline messages={run.messages} renderNow={renderNow} />
            {messagesLoadFailed ? (
              <p className="text-sm text-danger" role="status">
                {messagesFailedCopy()}
              </p>
            ) : !messagesLoaded ? (
              <p className="text-sm text-muted" role="status">
                <ShimmerText>{messagesLoadingCopy()}</ShimmerText>
              </p>
            ) : run.messages.length === 0 ? (
              <p className="text-sm text-muted">
                {run.isActive ? "No activity recorded yet." : messagesEmptyCopy()}
              </p>
            ) : null}
            <details className="min-w-0 border-t border-border/40 pt-2 type-annotation text-muted">
              <summary className="cursor-pointer py-1 focus-visible:outline-accent">
                Run details
              </summary>
              <dl className="mt-2 grid min-w-0 gap-3 sm:grid-cols-2">
                {run.canRetry && retryConfiguration ? (
                  <div className="sm:col-span-2">
                    <dt>Retry configuration</dt>
                    <dd className="text-foreground">
                      Requires setup for this run’s {run.runType} mode. {retryConfiguration}
                    </dd>
                  </div>
                ) : null}
                <div>
                  <dt>Agent</dt>
                  <dd className="break-all text-foreground">
                    {run.modelProvider}/{run.modelName}
                  </dd>
                </div>
                {!prominent ? (
                  <div>
                    <dt>Attempt</dt>
                    <dd className="text-foreground">Attempt {run.attemptCount}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>Requester</dt>
                  <dd className="text-foreground">Requested by {formatRequestedBy(run)}</dd>
                </div>
                <div>
                  <dt>Connection</dt>
                  <dd className="text-foreground">{connectionStateCopy(connectionState)}</dd>
                </div>
                <div>
                  <dt>{run.startedAt ? "Started" : "Created"}</dt>
                  <dd className="text-foreground">
                    <TimeDisplay initialNow={renderNow} value={run.startedAt ?? run.createdAt} />
                  </dd>
                </div>
                {run.finishedAt ? (
                  <div>
                    <dt>Ended</dt>
                    <dd className="text-foreground">
                      <TimeDisplay initialNow={renderNow} value={run.finishedAt} />
                    </dd>
                  </div>
                ) : null}
                <div>
                  <dt>Last event</dt>
                  <dd className="text-foreground">
                    <TimeDisplay initialNow={renderNow} value={lastActivityTimestamp(run)} />
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt>Run ID</dt>
                  <dd>
                    <code className="select-all break-all text-foreground">{run.id}</code>
                    <button
                      className="block min-h-9 text-accent underline underline-offset-2"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(run.id);
                          setCopyStatus("Run ID copied.");
                        } catch {
                          setCopyStatus(
                            "Couldn’t copy. You can select the run ID and copy it manually.",
                          );
                        }
                      }}
                      type="button"
                    >
                      Copy run ID
                    </button>
                    <span role="status">{copyStatus}</span>
                  </dd>
                </div>
                {branchName ? (
                  <div className="min-w-0">
                    <dt>Branch</dt>
                    <dd className="break-all font-mono text-foreground">{branchName}</dd>
                  </div>
                ) : null}
                {run.sandboxId ? (
                  <div className="min-w-0">
                    <dt>Sandbox</dt>
                    <dd className="break-all font-mono text-foreground">
                      {run.sandboxProvider ? `${run.sandboxProvider}/` : ""}
                      {run.sandboxId}
                    </dd>
                  </div>
                ) : null}
              </dl>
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

const ActivityMessage = memo(function ActivityMessage({
  message,
  renderNow,
}: {
  message: WallieRunMessage;
  renderNow: string;
}) {
  const [open, setOpen] = useState(false);
  if (["text", "progress", "completion"].includes(message.kind)) {
    return (
      <div className="py-2 text-sm">
        <ActivityText text={message.messageMd} />
      </div>
    );
  }
  if (message.kind === "error") {
    return (
      <details className="min-w-0 text-sm">
        <summary className="cursor-pointer py-2 text-muted focus-visible:outline-accent">
          Activity error details
        </summary>
        <p className="whitespace-pre-wrap break-words py-2 text-sm [overflow-wrap:anywhere]">
          {sanitizeRunFailureDiagnostic(
            message.messageMd.replace(/^\*\*Error:\*\*\s*/, ""),
            VERCEL_SANDBOX_FAILURE_DIAGNOSTIC_MAX_LENGTH,
          )}
        </p>
      </details>
    );
  }
  if (message.kind !== "tool_call" && message.kind !== "tool_result") return null;

  const summary =
    message.kind === "tool_call"
      ? summarizeToolUse(message.tool, message.messageMd)
      : { title: `${message.tool} result`, target: message.outcome };

  return (
    <details className="min-w-0 text-sm" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer rounded-[4px] py-2 text-muted hover:text-foreground focus-visible:outline-accent">
        <span className="text-foreground">{summary.title}</span>{" "}
        <span className="ml-2 break-words [overflow-wrap:anywhere]">
          {compactActivityText(summary.target, 100)}
        </span>
      </summary>
      {open ? (
        <div className="min-w-0 pb-2 pl-4">
          <div className="mb-2 flex flex-wrap gap-3 type-annotation text-muted">
            <span>Tool: {message.tool} · Recorded payload</span>
            <TimeDisplay initialNow={renderNow} value={message.createdAt} />
          </div>
          <pre
            aria-label="Tool payload"
            className="artifact-pre max-h-80 overflow-auto"
            tabIndex={0}
          >
            <code className="artifact-code-block">{formatToolPayload(message.messageMd)}</code>
          </pre>
        </div>
      ) : null}
    </details>
  );
});

export function RunMessageTimeline({
  messages,
  renderNow,
}: {
  messages: WallieRunMessage[];
  renderNow: string;
}) {
  const groups = useMemo(
    () => groupActivityMessages(messages.filter((message) => message.kind !== "run_failure")),
    [messages],
  );
  return (
    <ol aria-label="Run activity" className="min-w-0">
      {groups.map((group) => (
        <li key={group.id} className="min-w-0">
          {group.summary ? (
            <details className="min-w-0 text-sm">
              <summary className="cursor-pointer rounded-[4px] py-2 focus-visible:outline-accent">
                Exploration <span className="ml-2 text-muted">{group.summary}</span>
              </summary>
              <div className="ml-2 min-w-0 border-l border-border/40 pl-3">
                {group.messages.map((message) => (
                  <ActivityMessage key={message.id} message={message} renderNow={renderNow} />
                ))}
              </div>
            </details>
          ) : (
            <ActivityMessage message={group.messages[0]} renderNow={renderNow} />
          )}
        </li>
      ))}
    </ol>
  );
}

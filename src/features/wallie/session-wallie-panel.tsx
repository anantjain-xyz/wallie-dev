"use client";

import Link from "next/link";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

import { Button } from "@/components/ui/button";
import {
  SessionActivityPlaceholder,
  SessionRunSurface,
  SessionRunHistory,
  useSessionRunFocus,
  type SessionActivityPresentation,
} from "@/features/sessions/detail/session-activity-presentation";

import { usePublishExecution } from "@/features/sessions/detail/execution-summary";
import {
  SessionWriteResponseError,
  isUnconfirmedSessionWrite,
  sessionWriteRejection,
} from "@/features/sessions/write-outcome";
import type { WorkspaceMember } from "@/features/workspace-members/types";
import type {
  AgentRunActionErrorResponse,
  AgentRunActionResponse,
  AgentRunCancelResponse,
  RunHistoryErrorResponse,
  RunHistoryResponse,
} from "@/features/wallie/contracts";
import { useRealtimeRecovery } from "./realtime-recovery-context";
import { formatRunStageName, WallieRunCard } from "@/features/wallie/run-activity";
import { ChevronDownIcon } from "@/components/shared/icons/chevron-down-icon";
import {
  mapAgentRunMessageRow,
  mapAgentRunRow,
  mergeWallieRuns,
  nextAttemptOrdinal,
  upsertWallieRun,
  upsertWallieRunMessages,
  WALLIE_RUN_MESSAGE_LIMIT,
  WORKER_RUN_MESSAGE_KINDS,
} from "@/features/wallie/data";
import {
  ACTIVITY_EVENT_KINDS,
  mapActivityEvent,
  mapRealtimeWorkerMessage,
} from "@/features/wallie/activity-events";
import type { WallieRun, WallieRunMessage, WallieSessionData } from "@/features/wallie/types";
import type { Database, Tables } from "@/lib/supabase/database.types";
import {
  loadSupabaseBrowserClient,
  subscribeDeferredAuthenticatedChannel,
} from "@/lib/supabase/deferred-browser";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";
import {
  buildWallieBlockingReasons,
  canRetryWallieRun,
  getWallieSessionRunBlock,
  isWallieRunActiveStatus,
} from "@/features/wallie/utils";
import { workspaceIntegrationsPath } from "@/lib/routes";
import { buildLegacyStageBranchName } from "@/lib/pipeline/branch-name";
import { cn } from "@/lib/utils";

const LINKED_RUN_UNAVAILABLE =
  "The linked run is unavailable in this session. Retry the link after refreshing run history.";

type FlashMessage = {
  kind: "error" | "info" | "success";
  reload?: boolean;
  text: string;
};

export type WalliePanelSession = {
  archivedAt: string | null;
  id: string;
  workspaceId: string;
};

type SessionWalliePanelProps = {
  initialData: WallieSessionData;
  initialNow?: string;
  presentation?: SessionActivityPresentation;
  reviewIdentityUnavailable?: boolean;
  session: WalliePanelSession;
  supabase?: SupabaseClient<Database>;
  workspaceSlug: string;
};

const interactiveLinkClass =
  "font-semibold text-foreground transition-colors duration-150 hover:text-accent focus-visible:rounded-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30";

function flashToneClass(kind: FlashMessage["kind"]) {
  switch (kind) {
    case "error":
      return "border-danger/20 bg-danger-soft text-danger";
    case "info":
      return "border-accent/20 bg-accent-soft text-accent";
    default:
      return "border-success/20 bg-success-soft text-success";
  }
}

function retryRejectionMessage(error: unknown) {
  const statusMessage = sessionWriteRejection(error);
  if (statusMessage) return statusMessage;
  switch (error instanceof SessionWriteResponseError ? error.code : undefined) {
    case "session_archived":
      return "This session is archived.";
    case "run_not_retryable":
    case "session_not_runnable":
      return "This run can’t be retried. Reload run history to check the latest attempt.";
    case "execution_budget_exhausted":
      return "The execution budget is exhausted. No new attempt was queued.";
    case "active_run":
      return "This session already has queued or running work.";
    case "repository_archived":
    case "repository_unavailable":
      return "The repository for this run isn’t available.";
    case "sandbox_connection_missing":
    case "sandbox_connection_invalid":
    case "sandbox_capability_check_stale":
      return "Check the sandbox connection before retrying.";
    case "factory_credential_unavailable":
    case "factory_profile_unavailable":
      return "Check the factory setup before retrying.";
    default:
      return "Couldn’t retry this run. Reload run history before trying again.";
  }
}

async function queueRun(endpoint: string, body: Record<string, string>) {
  const response = await fetch(endpoint, {
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
    },
    method: "POST",
  });
  const payload = (await response.json().catch(() => null)) as
    | AgentRunActionErrorResponse
    | AgentRunActionResponse
    | null;

  if (!response.ok) {
    throw new SessionWriteResponseError(response.status, payload?.code);
  }
  if (
    !payload ||
    !("created" in payload) ||
    typeof payload.created !== "boolean" ||
    (payload.run === null
      ? payload.code !== "active_job" || payload.created
      : typeof payload.run?.id !== "string" ||
        (payload.created && (typeof payload.jobId !== "string" || !payload.jobId)))
  ) {
    throw new Error("No run retry receipt.");
  }
  return payload;
}

function hydrateRequestedByMember(
  run: WallieRun,
  memberIndex: ReadonlyMap<string, WorkspaceMember>,
): WallieRun {
  if (run.requestedByMember || !run.requestedByMemberId) {
    return run;
  }

  return {
    ...run,
    requestedByMember: memberIndex.get(run.requestedByMemberId) ?? null,
  };
}

function subscribeRunActivity(
  getSupabase: Parameters<typeof subscribeDeferredAuthenticatedChannel>[0],
  channelName: string,
  runId: string,
  captureAttemptCount: number | null,
  onMessage: (message: WallieRunMessage | null) => void,
  onStatus: Parameters<typeof subscribeDeferredAuthenticatedChannel>[2],
  isCurrent: () => boolean,
) {
  const filter = `agent_run_id=eq.${runId}`;
  return subscribeDeferredAuthenticatedChannel(
    getSupabase,
    (supabase) =>
      supabase
        .channel(channelName)
        .on(
          "postgres_changes",
          { event: "INSERT", filter, schema: "public", table: "agent_run_events" },
          (payload) => {
            if (isCurrent()) onMessage(mapActivityEvent(payload.new, runId, captureAttemptCount));
          },
        )
        .on(
          "postgres_changes",
          { event: "INSERT", filter, schema: "public", table: "agent_run_messages" },
          (payload) => {
            if (isCurrent()) onMessage(mapRealtimeWorkerMessage(payload.new, runId));
          },
        ),
    onStatus,
    isCurrent,
  );
}

export function SessionWalliePanel(props: SessionWalliePanelProps) {
  return <SessionWalliePanelContent key={props.session.id} {...props} />;
}

function SessionWalliePanelContent({
  initialData,
  initialNow,
  presentation,
  reviewIdentityUnavailable = false,
  session,
  supabase: injectedSupabase,
  workspaceSlug,
}: SessionWalliePanelProps) {
  const focused = useSessionRunFocus();
  const supabaseConfig = useSupabasePublicConfig();
  const renderNow = initialNow ?? "1970-01-01T00:00:00.000Z";
  const getSupabase = useCallback(
    async () => injectedSupabase ?? loadSupabaseBrowserClient(supabaseConfig),
    [injectedSupabase, supabaseConfig],
  );
  const [runs, setRuns] = useState(initialData.runs);
  const [nextRunCursor, setNextRunCursor] = useState(initialData.nextRunCursor);
  const [flashMessage, setFlashMessage] = useState<FlashMessage | null>(null);
  const noticeAwaitingReload = useRef<FlashMessage | null>(null);
  const [pendingActionId, setPendingActionId] = useState<string | null>(null);
  const actionPendingRef = useRef(false);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [loadedMessageRunIds, setLoadedMessageRunIds] = useState<Set<string>>(
    () => new Set(initialData.loadedMessageRunIds),
  );
  const [messageLoadErrorRunIds, setMessageLoadErrorRunIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [isLoadingOlderRuns, setIsLoadingOlderRuns] = useState(false);
  const [olderRunsError, setOlderRunsError] = useState<string | null>(null);
  const [realtimeReady, setRealtimeReady] = useState(false);
  const { recovery, connection: connectionState, sources } = useRealtimeRecovery();
  const [nowMs, setNowMs] = useState(() => Date.parse(renderNow) || Date.now());
  const sessionIdRef = useRef(session.id);
  const reconcileGenerationRef = useRef(0);
  const messageGenerationRef = useRef(0);
  const appliedSessionIdRef = useRef(session.id);
  const pagedRunsRef = useRef(false);
  const messageRequestsRef = useRef(
    new Map<
      string,
      {
        promise: Promise<void>;
        controller: AbortController;
        liveMessages: Map<string, WallieRunMessage>;
      }
    >(),
  );
  sessionIdRef.current = session.id;
  const currentStageId = presentation?.currentStage.id;
  const hasActiveRun = runs.some((run) => isWallieRunActiveStatus(run.status));
  const sessionRunBlock = getWallieSessionRunBlock({
    archivedAt: session.archivedAt,
    phaseStatus: presentation?.currentStage.phaseStatus ?? "in_progress",
  });
  const retryUnavailableReason =
    presentation?.retryUnavailableReason ??
    sessionRunBlock?.message ??
    (!currentStageId
      ? "Refresh the session to load the current stage before retrying."
      : hasActiveRun
        ? "A run is already queued or running. Wait for it to finish before retrying."
        : null);
  // Each run card shows this beside a failed or stopped attempt that offers no retry. It is never
  // a page-level notice: an active or completed attempt has no retry to explain. Archived
  // sessions say so once, above the runs.
  const retryUnavailableNote =
    session.archivedAt || !retryUnavailableReason
      ? null
      : sessionRunBlock?.code === "session_not_runnable"
        ? `${retryUnavailableReason} Historical attempts are read-only.`
        : retryUnavailableReason;
  const displayRuns = useMemo(
    () =>
      runs.map((run) => ({
        ...run,
        canRetry: !retryUnavailableReason && canRetryWallieRun(run.status, hasActiveRun),
      })),
    [hasActiveRun, retryUnavailableReason, runs],
  );
  const summaryRun = useMemo(() => {
    const stageRuns = currentStageId
      ? displayRuns.filter((run) => run.stageId === currentStageId)
      : displayRuns;
    const latest = stageRuns.find((run) => run.isActive) ?? stageRuns[0] ?? null;
    // Legacy reviews with conflicting version labels need a fresh publication.
    // Retry the current stage through the existing authenticated run endpoint.
    if (
      latest?.status === "success" &&
      currentStageId &&
      reviewIdentityUnavailable &&
      presentation?.currentStage.phaseStatus === "awaiting_review" &&
      !retryUnavailableReason
    ) {
      return { ...latest, canRetry: true };
    }
    return latest;
  }, [
    currentStageId,
    presentation?.currentStage.phaseStatus,
    reviewIdentityUnavailable,
    displayRuns,
    retryUnavailableReason,
  ]);
  const summaryRunId = summaryRun?.id ?? null;
  const summaryRunIdRef = useRef(summaryRunId);
  summaryRunIdRef.current = summaryRunId;
  const summaryCaptureAttemptCount = summaryRun?.captureAttemptCount ?? null;
  const expandedCaptureAttemptCount =
    runs.find((run) => run.id === expandedRunId)?.captureAttemptCount ?? null;
  const linkedRunSequence = useRef(0);
  const linkedRunFocus = useRef<string | null>(null);
  usePublishExecution({
    sessionId: session.id,
    run: summaryRun ?? undefined,
    connection: connectionState,
    retryConnection: recovery.retry,
    nowMs,
    stallTimeoutMs: initialData.stallTimeoutMs,
  });
  const memberIndex = useMemo(() => {
    const nextIndex = new Map<string, WorkspaceMember>();

    for (const member of initialData.workspaceMembers) {
      nextIndex.set(member.id, member);
    }

    for (const run of initialData.runs) {
      if (run.requestedByMember) {
        nextIndex.set(run.requestedByMember.id, run.requestedByMember);
      }
    }

    return nextIndex;
  }, [initialData.runs, initialData.workspaceMembers]);
  useEffect(() => {
    if (appliedSessionIdRef.current === session.id) {
      setRuns((current) => mergeWallieRuns(current, initialData.runs));
      if (!pagedRunsRef.current) setNextRunCursor(initialData.nextRunCursor);
      setLoadedMessageRunIds(
        (current) => new Set([...current, ...initialData.loadedMessageRunIds]),
      );
      return;
    }
    appliedSessionIdRef.current = session.id;
    pagedRunsRef.current = false;
    reconcileGenerationRef.current += 1;
    messageGenerationRef.current += 1;
    messageRequestsRef.current.forEach(({ controller }) => controller.abort());
    messageRequestsRef.current.clear();
    noticeAwaitingReload.current = null;
    setRuns(initialData.runs);
    setNextRunCursor(initialData.nextRunCursor);
    setFlashMessage(null);
    setPendingActionId(null);
    setExpandedRunId(null);
    setLoadedMessageRunIds(new Set(initialData.loadedMessageRunIds));
    setMessageLoadErrorRunIds(new Set());
    setIsLoadingOlderRuns(false);
    setOlderRunsError(null);
  }, [initialData.loadedMessageRunIds, initialData.nextRunCursor, initialData.runs, session.id]);

  useEffect(() => {
    const active = runs.some((run) => run.isActive);
    if (!active) return;

    // Keep the first paint aligned with `initialNow` (hydration-safe / testable),
    // then follow the wall clock for live stall detection.
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => window.clearInterval(intervalId);
  }, [runs]);

  const loadRunMessages = useCallback(
    (runId: string, captureAttemptCount: number | null, signal?: AbortSignal): Promise<void> => {
      if (signal?.aborted) return Promise.resolve();
      const generation = messageGenerationRef.current;
      // Only the summary run shows agent activity outside its transcript (the latest
      // update and current operation). Any other run needs just Wallie's own notes.
      const forSummary = summaryRunIdRef.current === runId;
      const eventAttempt = forSummary ? captureAttemptCount : null;
      const key = `${generation}:${runId}:${captureAttemptCount}:${forSummary}`;
      const existing = messageRequestsRef.current.get(key);
      if (existing) {
        const abort = () => existing.controller.abort();
        signal?.addEventListener("abort", abort, { once: true });
        return existing.promise.finally(() => signal?.removeEventListener("abort", abort));
      }
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener("abort", abort, { once: true });
      const timeout = setTimeout(abort, 10_000);
      const liveMessages = new Map<string, WallieRunMessage>();
      const request = (async () => {
        setMessageLoadErrorRunIds((current) => {
          const next = new Set(current);
          next.delete(runId);
          return next;
        });
        const supabase = await getSupabase();
        if (generation !== messageGenerationRef.current || controller.signal.aborted) return;
        const events =
          eventAttempt === null
            ? Promise.resolve({ data: [], error: null })
            : supabase
                .from("agent_run_events")
                .select(
                  "agent_run_id, attempt_count, created_at, kind, payload, schema_version, sequence",
                )
                .eq("agent_run_id", runId)
                .eq("attempt_count", eventAttempt)
                .in("kind", ACTIVITY_EVENT_KINDS)
                .order("sequence", { ascending: false })
                .limit(WALLIE_RUN_MESSAGE_LIMIT)
                .abortSignal(controller.signal);
        const diagnostics = supabase
          .from("agent_run_messages")
          .select("created_at, id, kind, message_md")
          .eq("agent_run_id", runId)
          .in("kind", WORKER_RUN_MESSAGE_KINDS)
          .order("created_at", { ascending: false })
          .limit(WALLIE_RUN_MESSAGE_LIMIT)
          .abortSignal(controller.signal);
        const [eventResult, diagnosticResult] = await Promise.race([
          Promise.all([events, diagnostics]),
          new Promise<never>((_, reject) =>
            controller.signal.addEventListener(
              "abort",
              () => reject(new Error("Message refresh aborted")),
              { once: true },
            ),
          ),
        ]);
        if (generation !== messageGenerationRef.current || controller.signal.aborted) return;
        // The run became the summary run mid-read: its own read carries the activity,
        // which this history-card result would otherwise replace.
        if (!forSummary && summaryRunIdRef.current === runId) return;
        if (eventResult.error) throw eventResult.error;
        if (diagnosticResult.error) throw diagnosticResult.error;
        const messages = [
          ...(eventResult.data ?? []).map((row) =>
            mapActivityEvent(row, runId, captureAttemptCount),
          ),
          ...(diagnosticResult.data ?? []).map(mapAgentRunMessageRow),
          ...liveMessages.values(),
        ].filter((row) => row !== null);
        setRuns((currentRuns) =>
          upsertWallieRunMessages(currentRuns, {
            agentRunId: runId,
            captureAttemptCount,
            messages,
            replace: true,
          }),
        );
        setLoadedMessageRunIds((current) => new Set(current).add(runId));
      })()
        .catch((error: unknown) => {
          if (generation === messageGenerationRef.current && !controller.signal.aborted)
            setMessageLoadErrorRunIds((current) => new Set(current).add(runId));
          throw error;
        })
        .finally(() => {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          if (messageRequestsRef.current.get(key)?.promise === request)
            messageRequestsRef.current.delete(key);
        });
      messageRequestsRef.current.set(key, { promise: request, controller, liveMessages });
      return request;
    },
    [getSupabase],
  );

  const handleRunRealtimeUpdate = useEffectEvent((row: Tables<"agent_runs">) => {
    setRuns((currentRuns) => {
      const previousRun = currentRuns.find((run) => run.id === row.id);

      return mergeWallieRuns(currentRuns, [
        mapAgentRunRow(row, memberIndex, [], {
          attemptCount:
            previousRun?.attemptCount ??
            nextAttemptOrdinal(currentRuns, { id: row.id, stageId: row.stage_id }),
        }),
      ]);
    });
  });

  const applyRealtimeMessage = useEffectEvent(
    (runId: string, captureAttemptCount: number | null, message: WallieRunMessage | null) => {
      if (!message) return;
      const key = `${messageGenerationRef.current}:${runId}:${captureAttemptCount}`;
      for (const withEvents of [true, false])
        messageRequestsRef.current
          .get(`${key}:${withEvents}`)
          ?.liveMessages.set(message.id, message);
      setRuns((currentRuns) =>
        upsertWallieRunMessages(currentRuns, {
          agentRunId: runId,
          captureAttemptCount,
          messages: [message],
        }),
      );
    },
  );

  useEffect(() => {
    const invalidate = () => {
      reconcileGenerationRef.current += 1;
      messageGenerationRef.current += 1;
      linkedRunSequence.current += 1;
      messageRequestsRef.current.forEach(({ controller }) => controller.abort());
      messageRequestsRef.current.clear();
    };
    window.addEventListener("pagehide", invalidate);
    return () => {
      invalidate();
      window.removeEventListener("pagehide", invalidate);
    };
  }, [session.id]);

  const reconcileLatestRuns = useEffectEvent(async (signal: AbortSignal) => {
    const requestSessionId = session.id;
    const generation = ++reconcileGenerationRef.current;
    const notice = noticeAwaitingReload.current;
    const response = await fetch(`/api/sessions/${requestSessionId}/runs`, {
      signal,
      cache: "no-store",
    });
    const payload = (await response.json().catch(() => null)) as
      | RunHistoryResponse
      | RunHistoryErrorResponse
      | null;
    if (!response.ok || !payload || !("runs" in payload))
      throw new Error("Could not refresh run history.");
    if (
      signal.aborted ||
      sessionIdRef.current !== requestSessionId ||
      generation !== reconcileGenerationRef.current
    )
      return;
    setRuns((currentRuns) => mergeWallieRuns(currentRuns, payload.runs));
    if (!pagedRunsRef.current) setNextRunCursor(payload.nextCursor);
    if (notice && noticeAwaitingReload.current === notice) {
      noticeAwaitingReload.current = null;
      setFlashMessage((current) =>
        current === notice
          ? {
              kind: "info",
              reload: true,
              text: "Run history reloaded. Check the latest attempt before trying again.",
            }
          : current,
      );
    }
  });

  useEffect(() => {
    setRealtimeReady(false);
    let started = false;
    let idleId: number | null = null;
    const startRealtime = () => {
      if (started) return;
      started = true;
      setRealtimeReady(true);
    };
    const fallbackId = window.setTimeout(startRealtime, 500);

    if ("requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(startRealtime);
    }

    return () => {
      window.clearTimeout(fallbackId);
      if (idleId !== null && "cancelIdleCallback" in window) {
        window.cancelIdleCallback(idleId);
      }
    };
  }, [session.id]);

  useEffect(() => {
    if (!realtimeReady) return;
    return recovery.register({
      key: `runs:${session.id}`,
      role: "runs",
      required: true,
      refresh: (signal) => reconcileLatestRuns(signal),
      subscribe: (onStatus, isCurrent) => {
        return subscribeDeferredAuthenticatedChannel(
          getSupabase,
          (supabase) =>
            supabase.channel(`wallie-runs:${session.id}`).on(
              "postgres_changes",
              {
                event: "*",
                filter: `session_id=eq.${session.id}`,
                schema: "public",
                table: "agent_runs",
              },
              (payload) => {
                if (!isCurrent()) return;
                if (payload.eventType !== "DELETE")
                  handleRunRealtimeUpdate(payload.new as Tables<"agent_runs">);
              },
            ),
          onStatus,
          isCurrent,
        );
      },
    });
  }, [getSupabase, realtimeReady, recovery, session.id]);

  useEffect(() => {
    if (expandedRunId && !loadedMessageRunIds.has(expandedRunId)) {
      void loadRunMessages(expandedRunId, expandedCaptureAttemptCount).catch(() => {});
    }
  }, [expandedCaptureAttemptCount, expandedRunId, loadRunMessages, loadedMessageRunIds]);

  useEffect(() => {
    if (summaryRunId && !loadedMessageRunIds.has(summaryRunId)) {
      void loadRunMessages(summaryRunId, summaryCaptureAttemptCount).catch(() => {});
    }
  }, [loadRunMessages, loadedMessageRunIds, summaryCaptureAttemptCount, summaryRunId]);

  // The current stream does not depend on disclosure. Expanding the current run
  // reuses it; only an expanded historical run needs another subscription.
  useEffect(() => {
    if (!realtimeReady || !summaryRunId) return;
    const runId = summaryRunId;
    return recovery.register({
      key: `messages:${runId}`,
      role: "messages",
      required: true,
      refresh: (signal) => loadRunMessages(runId, summaryCaptureAttemptCount, signal),
      subscribe: (onStatus, isCurrent) =>
        subscribeRunActivity(
          getSupabase,
          `wallie-summary-messages:${runId}`,
          runId,
          summaryCaptureAttemptCount,
          (message) => applyRealtimeMessage(runId, summaryCaptureAttemptCount, message),
          onStatus,
          isCurrent,
        ),
    });
  }, [
    getSupabase,
    loadRunMessages,
    realtimeReady,
    recovery,
    summaryCaptureAttemptCount,
    summaryRunId,
  ]);

  const historyRunId = expandedRunId !== summaryRunId ? expandedRunId : null;
  useEffect(() => {
    if (!realtimeReady || !historyRunId) return;
    const runId = historyRunId;
    return recovery.register({
      key: `history:${runId}`,
      role: "history",
      required: false,
      refresh: (signal) => loadRunMessages(runId, expandedCaptureAttemptCount, signal),
      subscribe: (onStatus, isCurrent) =>
        subscribeRunActivity(
          getSupabase,
          `wallie-run-messages:${runId}`,
          runId,
          expandedCaptureAttemptCount,
          (message) => applyRealtimeMessage(runId, expandedCaptureAttemptCount, message),
          onStatus,
          isCurrent,
        ),
    });
  }, [
    expandedCaptureAttemptCount,
    getSupabase,
    historyRunId,
    loadRunMessages,
    realtimeReady,
    recovery,
  ]);

  const blockingReasons = buildWallieBlockingReasons({
    hasActiveRun,
    mode: initialData.mode,
    repository: initialData.repository,
    requiresVercelSandbox: initialData.requiresVercelSandbox,
    vercelSandboxConnection: initialData.vercelSandboxConnection,
  }).filter((reason) => reason.code !== "active_run");

  const runBlockingReasons = useCallback(
    (run: WallieRun) =>
      buildWallieBlockingReasons({
        hasActiveRun: false,
        mode: run.runType,
        repository: initialData.repository,
        requiresVercelSandbox: initialData.requiresVercelSandbox,
        vercelSandboxConnection: initialData.vercelSandboxConnection,
      }),
    [
      initialData.repository,
      initialData.requiresVercelSandbox,
      initialData.vercelSandboxConnection,
    ],
  );

  const isArchived = Boolean(session.archivedAt);
  const historicalRuns = useMemo(
    () => displayRuns.filter((run) => run.id !== summaryRunId),
    [displayRuns, summaryRunId],
  );
  // Each stage leads with its newest attempt; attempts it superseded fold beneath it.
  const historyGroups = useMemo(() => {
    const groups = new Map<
      string,
      { key: string; latest: WallieRun | null; superseded: WallieRun[] }
    >();
    for (const run of historicalRuns) {
      const key = run.stageId ?? `slug:${run.stageSlug ?? ""}`;
      const group = groups.get(key) ?? { key, latest: null, superseded: [] };
      groups.set(key, group);
      const superseded = runs.some(
        (later) =>
          later.stageId === run.stageId &&
          (later.createdAt > run.createdAt ||
            (later.createdAt === run.createdAt && later.id > run.id)),
      );
      if (superseded) group.superseded.push(run);
      else group.latest = run;
    }
    return [...groups.values()];
  }, [historicalRuns, runs]);
  const retryConfiguration = initialData.factoryPinned
    ? "Uses the session’s pinned factory configuration."
    : "Execution uses code mode if a repository is linked when the attempt starts, otherwise project mode.";
  const retryDescription = (run: WallieRun) => {
    // A disabled Retry explains what blocks it instead of describing an action it can't take.
    const blockers = runBlockingReasons(run);
    if (blockers.length > 0) {
      return `Retry is unavailable. ${blockers.map((reason) => reason.message).join(" ")}`;
    }
    return (
      (presentation?.currentStage.name
        ? `Queues another attempt for ${presentation.currentStage.name}.`
        : "Queues another attempt.") +
      " Earlier attempts stay in history. Completed stages won’t rerun." +
      (presentation?.currentStage.phaseStatus === "awaiting_review"
        ? " The current review closes when the retry starts. The new artifact will need review."
        : "")
    );
  };

  const handleRetryRun = useCallback(
    async (runId: string) => {
      const source =
        summaryRun?.id === runId ? summaryRun : displayRuns.find((run) => run.id === runId);
      if (
        actionPendingRef.current ||
        retryUnavailableReason ||
        !source?.canRetry ||
        runBlockingReasons(source).length > 0
      ) {
        return;
      }
      actionPendingRef.current = true;
      setPendingActionId(runId);
      setFlashMessage(null);

      try {
        const payload = await queueRun(`/api/agent-runs/${runId}/retry`, {
          workspaceId: session.workspaceId,
        });

        if (!payload.run) {
          setExpandedRunId(null);
          setFlashMessage({
            kind: "info",
            text: "Wallie already has queued or running work for this session.",
          });
          recovery.retry();
          return;
        }

        const run = hydrateRequestedByMember(payload.run, memberIndex);

        setRuns((currentRuns) =>
          upsertWallieRun(currentRuns, {
            ...run,
            attemptCount: Math.max(
              run.attemptCount,
              nextAttemptOrdinal(currentRuns, { id: run.id, stageId: run.stageId }),
            ),
          }),
        );
        setExpandedRunId(null);
        setFlashMessage(
          payload.created
            ? {
                kind: "success",
                text: "Retry queued.",
              }
            : {
                kind: "info",
                text: "Wallie already has an active run on this session.",
              },
        );
      } catch (error) {
        const unconfirmed = isUnconfirmedSessionWrite(error);
        setFlashMessage({
          kind: "error",
          reload:
            unconfirmed ||
            (error instanceof SessionWriteResponseError &&
              (error.code === "run_not_retryable" ||
                error.code === "session_not_runnable" ||
                (error.status === 409 && !error.code))),
          text: unconfirmed
            ? "Rerun not confirmed. Check run history before trying again."
            : retryRejectionMessage(error),
        });
      } finally {
        actionPendingRef.current = false;
        setPendingActionId(null);
      }
    },
    [
      displayRuns,
      memberIndex,
      recovery,
      retryUnavailableReason,
      runBlockingReasons,
      session.workspaceId,
      summaryRun,
    ],
  );

  const handleCancelRun = useCallback(
    async (runId: string) => {
      setPendingActionId(runId);
      setFlashMessage(null);

      try {
        const response = await fetch(`/api/agent-runs/${runId}/cancel`, {
          body: JSON.stringify({ workspaceId: session.workspaceId }),
          headers: {
            "content-type": "application/json",
          },
          method: "POST",
        });
        const payload = (await response.json().catch(() => null)) as
          | AgentRunCancelResponse
          | { code?: string }
          | null;

        if (!response.ok) {
          throw new SessionWriteResponseError(
            response.status,
            payload && "code" in payload ? payload.code : undefined,
          );
        }

        if (!payload || !("canceled" in payload) || payload.run?.id !== runId)
          throw new Error("No run stop receipt.");
        const run = hydrateRequestedByMember(payload.run, memberIndex);

        setRuns((currentRuns) => upsertWallieRun(currentRuns, run));
        setFlashMessage({
          kind: "info",
          text: payload.canceled ? "Run stopped." : "That run had already finished.",
        });
      } catch (error) {
        const unconfirmed = isUnconfirmedSessionWrite(error);
        setFlashMessage({
          kind: "error",
          reload: unconfirmed,
          text: unconfirmed
            ? "Run stop not confirmed. Check run history before trying again."
            : (sessionWriteRejection(error) ??
              "Couldn’t stop this run. Reload run history before trying again."),
        });
      } finally {
        setPendingActionId(null);
      }
    },
    [memberIndex, session.workspaceId],
  );

  const handleToggleRun = useCallback((runId: string) => {
    setExpandedRunId((currentRunId) => (currentRunId === runId ? null : runId));
  }, []);

  // Review provenance links may refer to an attempt outside the first history
  // page. Load that exact run through RLS, without scanning unrelated history.
  const openLinkedRun = useEffectEvent(async () => {
    const match = window.location.hash.match(
      /^#wallie-run-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i,
    );
    const sequence = ++linkedRunSequence.current;
    if (!match) return;
    const id = match[1]!;
    try {
      if (!runs.some((run) => run.id === id)) {
        const supabase = await getSupabase();
        if (sequence !== linkedRunSequence.current) return;
        const { data: row, error } = await supabase
          .from("agent_runs")
          .select(
            "id, branch_name, created_at, cost_provenance, finished_at, input_tokens, output_tokens, total_cost_usd, token_provenance, usage_finalized_at, last_activity_at, model_name, model_provider, run_type, sandbox_id, sandbox_provider, started_at, stage_id, stage_name, stage_slug, status, triggered_by_member_id, updated_at, attempt_count",
          )
          .eq("id", id)
          .eq("workspace_id", session.workspaceId)
          .eq("session_id", session.id)
          .maybeSingle();
        if (sequence !== linkedRunSequence.current) return;
        if (error || !row) throw new Error("The linked run is unavailable in this session.");
        // Runs are labelled by their ordinal within the stage. `attempt_count` is
        // the job's claim count, which restarts with every new job.
        const catalog = await supabase.rpc("list_workspace_run_catalog", {
          p_workspace_id: session.workspaceId,
          p_run_id: id,
          p_limit: 1,
        });
        if (sequence !== linkedRunSequence.current) return;
        const attemptCount = catalog.data?.[0]?.stage_ordinal;
        if (catalog.error || !attemptCount) throw new Error("The run's attempt is unavailable.");
        setRuns((current) =>
          mergeWallieRuns(current, [mapAgentRunRow(row, memberIndex, [], { attemptCount })]),
        );
      }
      if (sequence !== linkedRunSequence.current) return;
      setFlashMessage((current) => (current?.text === LINKED_RUN_UNAVAILABLE ? null : current));
      linkedRunFocus.current = id;
      setExpandedRunId(id);
    } catch {
      if (sequence === linkedRunSequence.current)
        setFlashMessage({
          kind: "error",
          text: LINKED_RUN_UNAVAILABLE,
        });
    }
  });
  useEffect(() => {
    const receive = () => {
      void openLinkedRun();
    };
    window.addEventListener("hashchange", receive);
    queueMicrotask(receive);
    return () => {
      linkedRunSequence.current += 1;
      window.removeEventListener("hashchange", receive);
    };
  }, [session.id]);
  useEffect(() => {
    if (!expandedRunId || linkedRunFocus.current !== expandedRunId) return;
    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(`wallie-run-${expandedRunId}`);
      if (target) {
        target.focus();
        target.scrollIntoView?.({ block: "start" });
        linkedRunFocus.current = null;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [expandedRunId, runs]);

  const handleLoadOlderRuns = useCallback(async () => {
    if (!nextRunCursor || isLoadingOlderRuns) return;

    const requestSessionId = session.id;
    const requestCursor = nextRunCursor;

    setIsLoadingOlderRuns(true);
    setOlderRunsError(null);

    try {
      const searchParams = new URLSearchParams({
        createdAt: requestCursor.createdAt,
        id: requestCursor.id,
      });
      const response = await fetch(`/api/sessions/${requestSessionId}/runs?${searchParams}`);
      const payload = (await response.json().catch(() => null)) as
        | RunHistoryResponse
        | RunHistoryErrorResponse
        | null;

      if (!response.ok || !payload || !("runs" in payload)) {
        throw new Error(
          payload && "error" in payload ? payload.error : "Could not load older runs.",
        );
      }

      if (sessionIdRef.current !== requestSessionId) {
        return;
      }

      setRuns((currentRuns) => mergeWallieRuns(currentRuns, payload.runs));
      pagedRunsRef.current = true;
      setNextRunCursor(payload.nextCursor);
    } catch (error) {
      if (sessionIdRef.current !== requestSessionId) {
        return;
      }

      setOlderRunsError(error instanceof Error ? error.message : "Could not load older runs.");
    } finally {
      if (sessionIdRef.current === requestSessionId) {
        setIsLoadingOlderRuns(false);
      }
    }
  }, [isLoadingOlderRuns, nextRunCursor, session.id]);

  const renderHistoryRun = (run: WallieRun, historyLabel?: string) => (
    <WallieRunCard
      key={run.id}
      actionPending={pendingActionId === run.id}
      branchName={
        run.sandboxId
          ? (run.branchName ??
            (run.stageSlug ? buildLegacyStageBranchName(session.id, run.stageSlug) : null))
          : null
      }
      cancelLocked={pendingActionId !== null}
      compact={!historyLabel}
      connectionState={sources[`history:${run.id}`] ?? "live"}
      isExpanded={expandedRunId === run.id}
      historyLabel={historyLabel}
      messagesLoaded={loadedMessageRunIds.has(run.id)}
      messagesLoadFailed={messageLoadErrorRunIds.has(run.id)}
      nowMs={nowMs}
      onCancel={handleCancelRun}
      onReconnect={recovery.retry}
      onRetry={handleRetryRun}
      onToggle={handleToggleRun}
      renderNow={renderNow}
      retryLocked={pendingActionId !== null || runBlockingReasons(run).length > 0}
      retryStageName={presentation?.currentStage.name}
      retryDescription={retryDescription(run)}
      retryConfiguration={retryConfiguration}
      retryUnavailableReason={retryUnavailableNote}
      run={run}
      stallTimeoutMs={initialData.stallTimeoutMs}
      workspaceId={session.workspaceId}
    />
  );

  return (
    <div className="-mx-4 min-w-0 space-y-5 overflow-x-clip px-4">
      {flashMessage ? (
        <div
          aria-live="polite"
          className={cn(
            "rounded-content border px-4 py-3 text-sm leading-6",
            flashToneClass(flashMessage.kind),
          )}
          role="status"
        >
          <p>{flashMessage.text}</p>
          {flashMessage.reload ? (
            <Button
              className="ui-button mt-2"
              onClick={() => {
                noticeAwaitingReload.current = flashMessage;
                recovery.retry();
                recovery.invalidate();
              }}
              type="button"
            >
              Reload run history
            </Button>
          ) : null}
        </div>
      ) : null}

      {isArchived ? (
        <div aria-live="polite" className="ui-sheet p-4 text-sm leading-5 text-muted" role="status">
          Wallie is inactive in this archived session.
        </div>
      ) : null}

      {runs.length === 0 && !sessionRunBlock && blockingReasons.length > 0 ? (
        <details
          className="ui-sheet p-4 text-sm leading-6 text-muted"
          open={runs.length === 0 || Boolean(summaryRun?.canRetry)}
        >
          <summary className="cursor-pointer font-medium text-foreground">
            Setup needed before {runs.length === 0 ? "the first run" : "another run"}
          </summary>
          <ul className="mt-3 space-y-2">
            {blockingReasons.map((reason) => (
              <li key={reason.code}>{reason.message}</li>
            ))}
          </ul>
          <div className="mt-4">
            <Link className={interactiveLinkClass} href={workspaceIntegrationsPath(workspaceSlug)}>
              Open Workspace integrations
            </Link>
          </div>
        </details>
      ) : null}

      <div
        className={cn(
          "min-w-0",
          focused ? "space-y-5" : "ui-sheet divide-y divide-border px-4 sm:px-5",
        )}
      >
        {summaryRun ? (
          <SessionRunSurface>
            <WallieRunCard
              key={summaryRun.id}
              actionPending={pendingActionId === summaryRun.id}
              branchName={
                summaryRun.sandboxId
                  ? (summaryRun.branchName ??
                    (summaryRun.stageSlug
                      ? buildLegacyStageBranchName(session.id, summaryRun.stageSlug)
                      : null))
                  : null
              }
              cancelLocked={pendingActionId !== null}
              cancelControl={presentation?.stopControl}
              connectionState={connectionState}
              isExpanded={expandedRunId === summaryRun.id}
              isPrimary
              messagesLoaded={loadedMessageRunIds.has(summaryRun.id)}
              messagesLoadFailed={messageLoadErrorRunIds.has(summaryRun.id)}
              nowMs={nowMs}
              onCancel={handleCancelRun}
              onReconnect={recovery.retry}
              onRetry={handleRetryRun}
              onToggle={handleToggleRun}
              renderNow={renderNow}
              retryLocked={pendingActionId !== null || runBlockingReasons(summaryRun).length > 0}
              retryStageName={presentation?.currentStage.name}
              retryDescription={retryDescription(summaryRun)}
              retryConfiguration={retryConfiguration}
              retryUnavailableReason={retryUnavailableNote}
              run={summaryRun}
              stallTimeoutMs={initialData.stallTimeoutMs}
              workspaceId={session.workspaceId}
            />
          </SessionRunSurface>
        ) : (
          <div className={cn(!focused && "pt-4 pb-1")}>
            <SessionActivityPlaceholder>
              <p className="py-3 text-sm text-muted" role="status">
                {presentation?.currentStage.phaseStatus === "in_progress"
                  ? "Waiting for this stage’s run to start."
                  : "No runs recorded for this stage yet."}
              </p>
            </SessionActivityPlaceholder>
          </div>
        )}

        {historicalRuns.length > 0 || nextRunCursor ? (
          <SessionRunHistory count={historicalRuns.length} hasMore={Boolean(nextRunCursor)}>
            <div
              className={cn("min-w-0 divide-y divide-border", focused && "ui-sheet px-4 sm:px-5")}
            >
              {historyGroups.map((group) => (
                <Fragment key={group.key}>
                  {group.latest ? renderHistoryRun(group.latest, "Earlier stage") : null}
                  {group.superseded.length > 0 ? (
                    <SupersededAttempts
                      expanded={group.superseded.some((run) => run.id === expandedRunId)}
                      runs={group.superseded}
                    >
                      {group.superseded.map((run) => renderHistoryRun(run))}
                    </SupersededAttempts>
                  ) : null}
                </Fragment>
              ))}
            </div>
            {olderRunsError ? (
              <p aria-live="polite" className="text-sm text-danger" role="status">
                {olderRunsError}
              </p>
            ) : null}

            {nextRunCursor ? (
              <Button
                className="ui-button"
                disabled={isLoadingOlderRuns}
                onClick={() => void handleLoadOlderRuns()}
                type="button"
              >
                {isLoadingOlderRuns ? "Loading older runs…" : "Load older runs"}
              </Button>
            ) : null}
          </SessionRunHistory>
        ) : null}
      </div>
    </div>
  );
}

/** Superseded attempts stay one tap away without weighing as much as the latest. */
function SupersededAttempts({
  children,
  expanded,
  runs,
}: {
  children: ReactNode;
  /** A run inside is expanded, e.g. from a provenance link. */
  expanded: boolean;
  runs: WallieRun[];
}) {
  const [open, setOpen] = useState(false);
  const stageName = formatRunStageName(runs[0]!);
  return (
    <details
      className="group/attempts min-w-0"
      data-superseded-attempts=""
      onToggle={(event) => setOpen(event.currentTarget.open)}
      open={open || expanded}
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-content py-1 text-sm text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
        <ChevronDownIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 -rotate-90 transition-transform group-open/attempts:rotate-0 motion-reduce:transition-none"
        />
        {runs.length} earlier {stageName} {runs.length === 1 ? "attempt" : "attempts"}
      </summary>
      <div className="min-w-0 divide-y divide-border border-t border-border pl-5">{children}</div>
    </details>
  );
}

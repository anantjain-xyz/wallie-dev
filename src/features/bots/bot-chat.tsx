"use client";

import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";

import { useRealtimeRecovery } from "@/features/wallie/realtime-recovery-context";
import {
  loadSupabaseBrowserClient,
  subscribeDeferredAuthenticatedChannel,
} from "@/lib/supabase/deferred-browser";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";

import {
  botCardOutcomeStore,
  confirmBotCardOnce,
  startedBotCardOutcome,
  recordBotCardResolution,
  type BotActionCard,
  type BotCardStoredOutcome,
} from "./bot-card-actions";
import { BotChatView, type BotOlderStatus } from "./bot-chat-view";
import { botImageUploadsFor, type BotSentImage } from "./bot-image-drafts";
import { deleteBotNote } from "./bot-memory-contracts";
import type { BotDetailsChange } from "./bot-details-panel";
import { BotDetailsPanel } from "./bot-details-panel-lazy";
import { useBotThreadPinnedOnResize } from "./bot-details-pin";
import { takeComposerFocus } from "./bot-focus-intent";
import { setBotArchivedFromClient } from "./bot-management-client";
import { botManagementErrorCopy } from "./bot-management-contracts";
import { createBotReadMarker, type BotReadMarker } from "./bot-read-marker";
import { subscribeBotReplyStream } from "./bot-reply-stream-subscription";
import { botSendErrorFromResponse } from "./bot-send-errors";
import { botRetryErrorFromResponse, botTurnRetryApiPath } from "./bot-settings-contracts";
import { useOptionalBotUnread } from "./bot-unread-context";
import {
  BOT_THREAD_MAX_REFRESHED_SESSIONS,
  BOT_THREAD_MAX_REFRESHED_TURNS,
  botMessagesApiPath,
  type BotThreadMessage,
  type BotThreadPage,
  type BotThreadWindow,
  type BotTurnView,
} from "./bot-thread-contracts";
import { botOpenEventSessionIds } from "./bot-thread-layout";
import {
  botStoppableTurnId,
  botThreadReducer,
  botThreadSyncedThrough,
  buildBotThreadRows,
  initialBotThreadState,
} from "./bot-thread-state";
import { botStopResultTurns, stopBotTurnFromClient } from "./bot-turn-stop-client";

type CardMessage = Extract<BotThreadMessage, { view: "card" }>;

/** Waits before each automatic retry of a failed recording; then the card offers a button. */
const RECORD_RETRY_DELAYS_MS = [1_000, 4_000];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class BotThreadFetchError extends Error {
  constructor(readonly status: number) {
    super(`Bot thread request failed with ${status}.`);
  }
}

async function fetchBotThread(botId: string, window: BotThreadWindow, signal?: AbortSignal) {
  const response = await fetch(botMessagesApiPath(botId, window), { cache: "no-store", signal });
  if (!response.ok) throw new BotThreadFetchError(response.status);
  // This same-origin endpoint only emits HTML from the canonical Markdown renderer.
  return (await response.json()) as BotThreadPage;
}

/**
 * The viewer's conversation with their bot. Realtime inserts and turn changes
 * only signal; every read goes through the messages endpoint, which renders
 * the bot's Markdown on the server. After a reconnect, recovery reads every
 * message after the last gapless sequence, so nothing is missed.
 */
export function BotChat({
  canManageWorkspace,
  initialNow,
  initialPage,
  workspaceId,
  workspaceSlug,
}: {
  canManageWorkspace: boolean;
  initialNow: string;
  initialPage: BotThreadPage;
  /** Session changes in this workspace re-check the notices still waiting. */
  workspaceId?: string;
  workspaceSlug: string;
}) {
  const router = useRouter();
  const [state, dispatch] = useReducer(botThreadReducer, initialPage, initialBotThreadState);
  const [olderStatus, setOlderStatus] = useState<BotOlderStatus>("idle");
  // Mounted on first open only, so its code loads when it is wanted.
  const [details, setDetails] = useState<"closed" | "open" | "unmounted">("unmounted");
  // The panel's own close, so the header's Details button closes it the same way.
  const closeDetailsRef = useRef<(() => void) | null>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  useBotThreadPinnedOnResize(chatRef);
  const config = useSupabasePublicConfig();
  const { recovery, connection } = useRealtimeRecovery();
  const botId = state.bot.id;
  const imageUploads = useMemo(() => botImageUploadsFor(botId), [botId]);
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Seeing the thread moves the read marker; the server's answer updates the sidebar's count.
  const unread = useOptionalBotUnread();
  const reportUnreadRef = useRef(unread?.reportVerifiedUnread);
  useLayoutEffect(() => {
    reportUnreadRef.current = unread?.reportVerifiedUnread;
  });
  const readMarkerRef = useRef<BotReadMarker | null>(null);
  // Created on first sight (a child's effect may report before this one runs).
  useEffect(
    () => () => {
      readMarkerRef.current?.dispose();
      readMarkerRef.current = null;
    },
    [botId],
  );
  function markSeen() {
    if (stateRef.current.unavailable) return;
    readMarkerRef.current ??= createBotReadMarker({
      botId,
      onRead: ({ unread: count }) => reportUnreadRef.current?.({ botId, unread: count }),
    });
    readMarkerRef.current.seen(botThreadSyncedThrough(stateRef.current));
  }

  useEffect(() => {
    const key = `bot-thread:${botId}`;
    let active = true;
    const unregister = recovery.register({
      key,
      role: "page",
      required: true,
      async refresh(signal) {
        let after = botThreadSyncedThrough(stateRef.current);
        // A turn this tab still holds as unfinished may have ended while it was
        // away, with no new message pointing at it: ask for it by id.
        const turnIds = Object.values(stateRef.current.turns)
          .filter(({ status }) => status === "queued" || status === "running")
          .map(({ id }) => id)
          .slice(0, BOT_THREAD_MAX_REFRESHED_TURNS);
        // A review or question still waiting may have been answered on the
        // session page: ask for those sessions' live state.
        const current = stateRef.current;
        const sessionIds = botOpenEventSessionIds({
          rows: buildBotThreadRows(current),
          cards: current.cards,
          closed: false,
          now: Date.now(),
          sessions: current.sessionStates,
        }).slice(0, BOT_THREAD_MAX_REFRESHED_SESSIONS);
        for (;;) {
          let page: BotThreadPage;
          const { botRevision } = stateRef.current;
          try {
            page = await fetchBotThread(
              botId,
              { direction: "after", sequence: after, turnIds, sessionIds },
              signal,
            );
          } catch (error) {
            if (
              active &&
              error instanceof BotThreadFetchError &&
              [403, 404].includes(error.status)
            ) {
              dispatch({ type: "unavailable" });
              return;
            }
            throw error;
          }
          if (!active || signal.aborted) return;
          dispatch({ type: "newer-loaded", page, botRevision });
          const next = page.messages.at(-1)?.sequence ?? after;
          if (!page.hasMoreNewer || next <= after) return;
          after = next;
        }
      },
      subscribe(onStatus, isCurrent) {
        if (!config) return () => {};
        function invalidate() {
          if (isCurrent()) recovery.invalidate(key);
        }
        const filter = `bot_id=eq.${botId}`;
        return subscribeDeferredAuthenticatedChannel(
          () => loadSupabaseBrowserClient(config),
          (supabase) => {
            const channel = supabase
              .channel(key)
              .on(
                "postgres_changes",
                { event: "INSERT", schema: "public", table: "bot_messages", filter },
                invalidate,
              )
              .on(
                "postgres_changes",
                { event: "*", schema: "public", table: "bot_turns", filter },
                invalidate,
              );
            // A session approved, rejected or archived anywhere: its notice may stop waiting.
            return workspaceId
              ? channel.on(
                  "postgres_changes",
                  {
                    event: "UPDATE",
                    schema: "public",
                    table: "sessions",
                    filter: `workspace_id=eq.${workspaceId}`,
                  },
                  invalidate,
                )
              : channel;
          },
          onStatus,
          isCurrent,
        );
      },
    });
    recovery.invalidate(key);
    return () => {
      active = false;
      unregister();
    };
  }, [botId, config, recovery, workspaceId]);

  // The reply while it is written: best effort, outside recovery (a channel
  // that fails is no outage; the stored answer arrives through the thread).
  useEffect(() => {
    if (!config) return;
    return subscribeBotReplyStream({
      botId,
      getClient: () => loadSupabaseBrowserClient(config),
      onDelta: (delta) => dispatch({ type: "reply-delta", delta }),
      onReset: (reset) => dispatch({ type: "reply-reset", reset }),
    });
  }, [botId, config]);

  async function send(
    text: string,
    requestId: string = crypto.randomUUID(),
    images: BotSentImage[] = [],
  ) {
    dispatch({ type: "send-started", requestId, text, images });
    try {
      const response = await fetch(botMessagesApiPath(botId), {
        body: JSON.stringify(
          images.length
            ? { body: text, requestId, imageIds: images.map(({ id }) => id) }
            : { body: text, requestId },
        ),
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const error = botSendErrorFromResponse(response.status, body);
        dispatch({ type: "send-failed", requestId, error });
        if (error === "unavailable") dispatch({ type: "unavailable" });
        return;
      }
      dispatch({
        type: "send-succeeded",
        message: (body as { message: BotThreadMessage }).message,
      });
      // Pick up the turn the message queued (and anything the bot said meanwhile).
      recovery.invalidate(`bot-thread:${botId}`);
    } catch {
      dispatch({ type: "send-failed", requestId, error: "network" });
    }
  }

  /**
   * Try again on a failed turn. A request that failed for a passing reason
   * keeps its request id, so pressing again cannot queue a second turn.
   */
  async function retryTurn(turnId: string) {
    const local = stateRef.current.retries[turnId];
    if (local?.phase === "pending") return;
    const requestId = local?.requestId ?? crypto.randomUUID();
    dispatch({ type: "retry-started", turnId, requestId });
    try {
      const response = await fetch(botTurnRetryApiPath(botId, turnId), {
        body: JSON.stringify({ requestId }),
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const error = botRetryErrorFromResponse(response.status, body);
        dispatch({ type: "retry-failed", turnId, requestId, error });
        if (error === "unavailable") dispatch({ type: "unavailable" });
        // A refusal means the thread moved on; catch up with it.
        recovery.invalidate(`bot-thread:${botId}`);
        return;
      }
      dispatch({ type: "retry-succeeded", turnId, turn: (body as { turn: BotTurnView }).turn });
      recovery.invalidate(`bot-thread:${botId}`);
    } catch {
      dispatch({ type: "retry-failed", turnId, requestId, error: "network" });
    }
  }

  /**
   * Stop on the reply in progress: stops that turn and every queued or running
   * turn before it. The route's answer is merged at once, so working ends
   * without waiting for Realtime; a failure shows under the composer.
   */
  async function stopTurn() {
    const turnId = botStoppableTurnId(stateRef.current);
    if (!turnId) return;
    dispatch({ type: "stop-started", turnId });
    const result = await stopBotTurnFromClient(botId, turnId);
    if (!result.ok) {
      dispatch({ type: "stop-failed", turnId, error: result.error });
      if (result.error === "unavailable") dispatch({ type: "unavailable" });
      return;
    }
    dispatch({ type: "stop-succeeded", turnId, turns: botStopResultTurns(result.value) });
    recovery.invalidate(`bot-thread:${botId}`);
  }

  const cardsInFlight = useRef(new Set<string>());

  /** Records a card's outcome, retrying the recording (never the action) a few times. */
  async function recordCard(messageId: string, result: BotCardStoredOutcome) {
    dispatch({ type: "card-local", messageId, local: { phase: "recording", ...result } });
    for (let attempt = 0; ; attempt++) {
      const recorded = await recordBotCardResolution(
        botId,
        messageId,
        result.outcome,
        result.resultCode,
        result.sentText,
      );
      if (recorded.ok) {
        botCardOutcomeStore.clear(messageId);
        dispatch({ type: "card-recorded", messageId, message: recorded.message });
        return;
      }
      if (recorded.error === "conflict") {
        // Another tab resolved it first; its notice wins once the thread catches up.
        botCardOutcomeStore.clear(messageId);
        recovery.invalidate(`bot-thread:${botId}`);
        return;
      }
      const delay = RECORD_RETRY_DELAYS_MS[attempt];
      if (recorded.error === "unavailable" || delay === undefined) {
        dispatch({ type: "card-local", messageId, local: { phase: "record_failed", ...result } });
        return;
      }
      await wait(delay);
    }
  }

  async function settleCard(messageId: string, run: () => Promise<BotCardStoredOutcome>) {
    if (cardsInFlight.current.has(messageId)) return;
    cardsInFlight.current.add(messageId);
    try {
      // An outcome stored by an earlier attempt means the action already ran.
      const result = botCardOutcomeStore.read(messageId) ?? {
        ...(await run()),
        // Where the thread stood when the action finished: a later session event is news.
        afterSequence: stateRef.current.messages.at(-1)?.sequence,
      };
      botCardOutcomeStore.write(messageId, result);
      await recordCard(messageId, result);
    } finally {
      cardsInFlight.current.delete(messageId);
    }
  }

  function confirmCard(message: CardMessage, card: BotActionCard, editedText?: string) {
    if (stateRef.current.cards[message.id]) return;
    void settleCard(message.id, async () => {
      dispatch({ type: "card-local", messageId: message.id, local: { phase: "confirming" } });
      // Expired or not, an action already started may have happened.
      const started = startedBotCardOutcome(message.id, card);
      if (started) return started;
      // The button may have been pressed just as the card expired: never act on it.
      if (Date.parse(card.expiresAt) <= Date.now()) {
        return { outcome: "failed", resultCode: "expired" };
      }
      return confirmBotCardOnce(message.id, card, { latestRun }, editedText);
    });
  }

  function dismissCard(message: CardMessage, card: BotActionCard) {
    if (stateRef.current.cards[message.id]) return;
    void settleCard(message.id, async () => {
      dispatch({ type: "card-local", messageId: message.id, local: { phase: "dismissing" } });
      // "Dismissed" says nothing happened, which a started action does not allow.
      return startedBotCardOutcome(message.id, card) ?? { outcome: "dismissed", resultCode: null };
    });
  }

  function retryCardRecord(message: CardMessage) {
    const local = stateRef.current.cards[message.id];
    if (local?.phase !== "record_failed" || cardsInFlight.current.has(message.id)) return;
    cardsInFlight.current.add(message.id);
    const { outcome, resultCode, sentText, afterSequence } = local;
    void recordCard(message.id, { outcome, resultCode, sentText, afterSequence }).finally(() =>
      cardsInFlight.current.delete(message.id),
    );
  }

  /** The session's newest run through RLS, so a stale retry card is refused. */
  async function latestRun(sessionId: string) {
    if (!config) throw new Error("Supabase is not configured.");
    const supabase = await loadSupabaseBrowserClient(config);
    const { data, error } = await supabase
      .from("agent_runs")
      .select("id, status")
      .eq("session_id", sessionId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  // A reload between an action and its recording: finish the recording only.
  const recordOutstanding = useRef<(messageId: string) => void>(() => {});
  useLayoutEffect(() => {
    recordOutstanding.current = (messageId) => {
      const stored = botCardOutcomeStore.read(messageId);
      if (stored) void settleCard(messageId, async () => stored);
    };
  });
  const unresolvedCards = buildBotThreadRows(state)
    .flatMap((row) => (row.type === "card" && !row.resolution ? [row.message.id] : []))
    .join(",");
  useEffect(() => {
    if (!unresolvedCards) return;
    for (const messageId of unresolvedCards.split(",")) {
      if (!stateRef.current.cards[messageId]) recordOutstanding.current(messageId);
    }
  }, [unresolvedCards]);

  /**
   * Forget on a saved-note notice: deletes the note through the member's own
   * route. A repeat or a note already gone is harmless; the thread then
   * catches up with the notice.
   */
  async function forgetNote(noteId: string) {
    if (stateRef.current.notes[noteId]?.phase === "forgetting") return;
    dispatch({ type: "note-local", noteId, local: { phase: "forgetting" } });
    const deleted = await deleteBotNote(botId, noteId);
    if (!deleted.ok) {
      dispatch({ type: "note-local", noteId, local: { phase: "failed", error: deleted.error } });
      if (deleted.error === "not_found") dispatch({ type: "unavailable" });
      return;
    }
    dispatch({ type: "note-forgotten", noteId, message: deleted.result.message });
    recovery.invalidate(`bot-thread:${botId}`);
  }

  async function loadOlder() {
    const first = state.messages[0]?.sequence;
    if (first === undefined || olderStatus === "loading") return;
    setOlderStatus("loading");
    const { botRevision } = stateRef.current;
    try {
      const page = await fetchBotThread(botId, { direction: "before", sequence: first });
      dispatch({ type: "older-loaded", page, botRevision });
      setOlderStatus("idle");
    } catch {
      setOlderStatus("error");
    }
  }

  // Changes saved from Details go into the thread's summary, so a later read
  // (an edit made in another tab) replaces them rather than being masked. A
  // read already in flight may carry the bot as it was: its summary is dropped
  // and the thread is read again.
  const currentBot = state.bot;

  function botChanged(change: BotDetailsChange) {
    const bot = Object.fromEntries(
      Object.entries(change).filter(([, value]) => value !== undefined),
    ) as BotDetailsChange;
    dispatch({ type: "bot-updated", bot });
    recovery.invalidate(`bot-thread:${botId}`);
    if (bot.name !== undefined || bot.status !== undefined) router.refresh();
    void unread?.refresh();
  }

  return (
    <div className="contents" ref={chatRef}>
      <BotChatView
        canManageWorkspace={canManageWorkspace}
        className="h-full"
        connection={connection}
        detailsOpen={details === "open"}
        initialNow={initialNow}
        olderStatus={olderStatus}
        onConfirmCard={confirmCard}
        onDismissCard={dismissCard}
        onDismissPending={(requestId) => dispatch({ type: "pending-dismissed", requestId })}
        onForgetNote={(noteId) => void forgetNote(noteId)}
        onLoadOlder={() => void loadOlder()}
        onRetryCardRecord={retryCardRecord}
        onRetryTurn={(turnId) => void retryTurn(turnId)}
        onSeen={markSeen}
        imageUploads={imageUploads}
        onSend={(text, requestId, images) => void send(text, requestId, images)}
        onStop={() => void stopTurn()}
        onToggleDetails={
          state.unavailable
            ? undefined
            : () => {
                if (details !== "open") setDetails("open");
                else if (closeDetailsRef.current) closeDetailsRef.current();
                else setDetails("closed");
              }
        }
        onUnarchive={async () => {
          const result = await setBotArchivedFromClient(botId, false);
          if (!result.ok) return botManagementErrorCopy(result.error);
          botChanged({ status: result.value });
          return null;
        }}
        state={state}
        takeComposerFocus={() => takeComposerFocus(botId)}
        workspaceSlug={workspaceSlug}
      />
      {details === "unmounted" ? null : (
        <BotDetailsPanel
          bot={currentBot}
          closeRef={closeDetailsRef}
          onBotChanged={botChanged}
          onOpenChange={(open) => setDetails(open ? "open" : "closed")}
          open={details === "open"}
        />
      )}
    </div>
  );
}

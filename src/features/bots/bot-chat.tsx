"use client";

import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

import { useRealtimeRecovery } from "@/features/wallie/realtime-recovery-context";
import {
  loadSupabaseBrowserClient,
  subscribeDeferredAuthenticatedChannel,
} from "@/lib/supabase/deferred-browser";
import { useSupabasePublicConfig } from "@/lib/supabase/public-config-provider";

import { BotChatView, type BotOlderStatus } from "./bot-chat-view";
import { botSendErrorFromResponse } from "./bot-send-errors";
import {
  BOT_THREAD_MAX_REFRESHED_TURNS,
  botMessagesApiPath,
  type BotThreadMessage,
  type BotThreadPage,
  type BotThreadWindow,
} from "./bot-thread-contracts";
import {
  botThreadReducer,
  botThreadSyncedThrough,
  initialBotThreadState,
} from "./bot-thread-state";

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
  workspaceSlug,
}: {
  canManageWorkspace: boolean;
  initialNow: string;
  initialPage: BotThreadPage;
  workspaceSlug: string;
}) {
  const [state, dispatch] = useReducer(botThreadReducer, initialPage, initialBotThreadState);
  const [olderStatus, setOlderStatus] = useState<BotOlderStatus>("idle");
  const config = useSupabasePublicConfig();
  const { recovery, connection } = useRealtimeRecovery();
  const botId = state.bot.id;
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  }, [state]);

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
        for (;;) {
          let page: BotThreadPage;
          try {
            page = await fetchBotThread(
              botId,
              { direction: "after", sequence: after, turnIds },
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
          dispatch({ type: "newer-loaded", page });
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
          (supabase) =>
            supabase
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
              ),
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
  }, [botId, config, recovery]);

  async function send(text: string, requestId: string = crypto.randomUUID()) {
    dispatch({ type: "send-started", requestId, text });
    try {
      const response = await fetch(botMessagesApiPath(botId), {
        body: JSON.stringify({ body: text, requestId }),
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

  async function loadOlder() {
    const first = state.messages[0]?.sequence;
    if (first === undefined || olderStatus === "loading") return;
    setOlderStatus("loading");
    try {
      const page = await fetchBotThread(botId, { direction: "before", sequence: first });
      dispatch({ type: "older-loaded", page });
      setOlderStatus("idle");
    } catch {
      setOlderStatus("error");
    }
  }

  return (
    <BotChatView
      canManageWorkspace={canManageWorkspace}
      className="h-full"
      connection={connection}
      initialNow={initialNow}
      olderStatus={olderStatus}
      onDismissPending={(requestId) => dispatch({ type: "pending-dismissed", requestId })}
      onLoadOlder={() => void loadOlder()}
      onSend={(text, requestId) => void send(text, requestId)}
      state={state}
      workspaceSlug={workspaceSlug}
    />
  );
}

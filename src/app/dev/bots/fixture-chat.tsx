"use client";

import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { BotChatView } from "@/features/bots/bot-chat-view";
import type { BotImageDraft, BotImageUploads } from "@/features/bots/bot-image-drafts";
import type { BotThreadPage, BotTurnView } from "@/features/bots/bot-thread-contracts";
import {
  botStoppableTurnId,
  botThreadReducer,
  initialBotThreadState,
  type BotCardLocalState,
  type BotNoteLocal,
  type BotThreadAction,
  type BotThreadState,
  type BotTurnRetryLocal,
  type BotTurnStopLocal,
  type PendingBotMessage,
} from "@/features/bots/bot-thread-state";
import { BOT_TURN_STOPPED_ERROR_CODE } from "@/lib/bots/contracts";

/** How long the fixture's Stop, Unarchive and (with `resolveCards`) cards take to "answer". */
const FIXTURE_LATENCY_MS = 600;

/** Uploads that succeed after a moment, with no server behind them. */
const FIXTURE_IMAGE_UPLOADS: BotImageUploads = {
  upload: (file) =>
    new Promise((resolve) =>
      window.setTimeout(
        () =>
          resolve({
            ok: true,
            image: {
              id: crypto.randomUUID(),
              fileName: file.name,
              contentType: "image/png",
              sizeBytes: file.size,
            },
          }),
        FIXTURE_LATENCY_MS,
      ),
    ),
  remove: () => undefined,
};

/**
 * The real chat view over fixture data. Sending appends an optimistic message
 * that stays "Sending…", and pressing a card's buttons leaves it confirming or
 * dismissing (with `resolveCards`, the card is resolved after a moment, as the
 * recorded outcome would arrive), Try again stays pending, and Forget stays
 * forgetting: there is no server behind the fixture.
 * Stop and Unarchive answer after a moment as the routes would. With `arrival`,
 * a fixture control delivers that page as a catch-up read would. With
 * `script`, the actions play through the thread's reducer as Realtime and
 * reads would deliver them (a reply streaming), and a control plays them again.
 */
export function FixtureChat({
  arrival,
  canManageWorkspace = true,
  cardEdits,
  cards = {},
  createdSessions = {},
  imageDrafts,
  imageError,
  initialActions = [],
  initialDraft,
  initialNow = "2026-12-19T16:00:00.000Z",
  notes = {},
  page,
  pending = [],
  resolveCards = false,
  retries = {},
  script,
  stops = {},
  toolStepsOpen,
}: {
  /** Messages and turns a "Deliver the reply" control merges in. */
  arrival?: BotThreadPage | null;
  canManageWorkspace?: boolean;
  /** The member's edits of cards' drafted text, by card message id. */
  cardEdits?: Record<string, string>;
  /** This tab's card states, by card message id. */
  cards?: Record<string, BotCardLocalState>;
  /** Sessions this tab started from new-session cards, by card message id. */
  createdSessions?: Record<string, string>;
  /** Composer images to start with; uploads "finish" after a moment. */
  imageDrafts?: BotImageDraft[];
  imageError?: string;
  /** Applied through the reducer before the first render (a reply mid-stream). */
  initialActions?: BotThreadAction[];
  initialDraft?: string;
  initialNow?: string;
  /** This tab's Forget requests, by note id. */
  notes?: Record<string, BotNoteLocal>;
  page: BotThreadPage;
  pending?: PendingBotMessage[];
  /** Confirm and Dismiss settle the card after a moment instead of staying in flight. */
  resolveCards?: boolean;
  /** This tab's Try again requests, by failed turn id. */
  retries?: Record<string, BotTurnRetryLocal>;
  /** Played after the page opens, each action `afterMs` after the one before. */
  script?: { afterMs: number; action: BotThreadAction }[];
  /** This tab's Stop requests, by turn id. */
  stops?: Record<string, BotTurnStopLocal>;
  toolStepsOpen?: boolean;
}) {
  const initial = (): BotThreadState =>
    initialActions.reduce(botThreadReducer, {
      ...initialBotThreadState(page),
      pending,
      cards,
      createdSessions,
      retries,
      notes,
      stops,
    });
  const [state, dispatch] = useReducer(
    (
      current: BotThreadState,
      action: BotThreadAction | { type: "fixture-restart"; state: BotThreadState },
    ) => (action.type === "fixture-restart" ? action.state : botThreadReducer(current, action)),
    null,
    initial,
  );
  const [run, setRun] = useState(0);
  // A stopped reply sends nothing more, as the worker does after a Stop.
  const haltedRef = useRef(false);
  useEffect(() => {
    if (!script?.length) return;
    haltedRef.current = false;
    const timers: number[] = [];
    let at = 0;
    for (const { afterMs, action } of script) {
      at += afterMs;
      timers.push(
        window.setTimeout(() => {
          if (!haltedRef.current) dispatch(action);
        }, at),
      );
    }
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [run, script]);
  // No panel here (see /dev/bots/details): Details only toggles its pressed state.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const stateRef = useRef<BotThreadState>(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  });

  function stop() {
    const turnId = botStoppableTurnId(stateRef.current);
    if (!turnId) return;
    haltedRef.current = true;
    dispatch({ type: "stop-started", turnId });
    window.setTimeout(() => {
      const at = new Date().toISOString();
      const known = stateRef.current.turns[turnId];
      const stopped: BotTurnView = {
        id: turnId,
        queuedAt: known?.queuedAt ?? at,
        retryOfTurnId: known?.retryOfTurnId ?? null,
        status: "canceled",
        errorCode: BOT_TURN_STOPPED_ERROR_CODE,
        errorDetail: "You stopped this reply.",
        updatedAt: at,
      };
      dispatch({ type: "stop-succeeded", turnId, turns: [stopped] });
    }, FIXTURE_LATENCY_MS);
  }

  function settleCard(
    messageId: string,
    outcome: "confirmed" | "dismissed",
    sentText: string | null = null,
  ) {
    window.setTimeout(() => {
      const sequence = (stateRef.current.messages.at(-1)?.sequence ?? 0) + 1;
      dispatch({
        type: "card-recorded",
        messageId,
        message: {
          id: crypto.randomUUID(),
          sequence,
          requestId: crypto.randomUUID(),
          turnId: null,
          createdAt: new Date().toISOString(),
          view: "card_resolution",
          resolution: {
            cardMessageId: messageId,
            outcome,
            resultCode: null,
            sentText,
            sessionPath: null,
            sessionNumber: null,
          },
        },
      });
    }, FIXTURE_LATENCY_MS);
  }

  const view = (
    <BotChatView
      canManageWorkspace={canManageWorkspace}
      className="h-full min-h-0 flex-1"
      detailsOpen={detailsOpen}
      initialCardEdits={cardEdits}
      imageUploads={FIXTURE_IMAGE_UPLOADS}
      initialDraft={initialDraft}
      initialImageDrafts={imageDrafts}
      initialImageError={imageError}
      initialNow={initialNow}
      olderStatus="idle"
      onConfirmCard={(message, _card, editedText) => {
        dispatch({ type: "card-local", messageId: message.id, local: { phase: "confirming" } });
        if (resolveCards) settleCard(message.id, "confirmed", editedText ?? null);
      }}
      onDismissCard={(message) => {
        dispatch({ type: "card-local", messageId: message.id, local: { phase: "dismissing" } });
        if (resolveCards) settleCard(message.id, "dismissed");
      }}
      onDismissPending={(requestId) => dispatch({ type: "pending-dismissed", requestId })}
      onForgetNote={(noteId) =>
        dispatch({ type: "note-local", noteId, local: { phase: "forgetting" } })
      }
      onLoadOlder={() => undefined}
      onRetryCardRecord={(message) => {
        const local = state.cards[message.id];
        if (local?.phase === "record_failed") {
          dispatch({
            type: "card-local",
            messageId: message.id,
            local: { ...local, phase: "recording" },
          });
        }
      }}
      onRetryTurn={(turnId) =>
        dispatch({ type: "retry-started", turnId, requestId: crypto.randomUUID() })
      }
      onSend={(text, requestId, images) =>
        dispatch({
          type: "send-started",
          requestId: requestId ?? crypto.randomUUID(),
          text,
          images,
        })
      }
      onStop={stop}
      onToggleDetails={() => setDetailsOpen((open) => !open)}
      onUnarchive={() =>
        new Promise((resolve) =>
          window.setTimeout(() => {
            dispatch({ type: "bot-updated", bot: { status: "active" } });
            resolve(null);
          }, FIXTURE_LATENCY_MS),
        )
      }
      state={state}
      toolStepsOpen={toolStepsOpen}
      workspaceSlug="acme"
    />
  );
  if (!arrival && !script?.length) return view;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-dashed border-border-strong px-4 py-1.5 type-annotation font-mono tracking-[0.04em] text-muted uppercase">
        Fixture
        {arrival ? (
          <Button
            className="ui-button min-h-7 px-2 py-0.5 text-xs normal-case"
            data-fixture-arrive=""
            onClick={() => dispatch({ type: "newer-loaded", page: arrival })}
            type="button"
          >
            Deliver the reply
          </Button>
        ) : null}
        {script?.length ? (
          <Button
            className="ui-button min-h-7 px-2 py-0.5 text-xs normal-case"
            data-fixture-replay=""
            onClick={() => {
              dispatch({ type: "fixture-restart", state: initial() });
              setRun((value) => value + 1);
            }}
            type="button"
          >
            Play again
          </Button>
        ) : null}
      </div>
      {view}
    </div>
  );
}

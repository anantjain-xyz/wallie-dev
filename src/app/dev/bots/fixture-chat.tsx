"use client";

import { useReducer, type ReactNode } from "react";

import { BotChatView } from "@/features/bots/bot-chat-view";
import type { BotThreadPage } from "@/features/bots/bot-thread-contracts";
import {
  botThreadReducer,
  initialBotThreadState,
  type BotCardLocalState,
  type BotNoteLocal,
  type BotTurnRetryLocal,
  type PendingBotMessage,
} from "@/features/bots/bot-thread-state";

/**
 * The real chat view over fixture data. Sending appends an optimistic message
 * that stays "Sending…", and pressing a card's buttons leaves it confirming or
 * dismissing, Try again stays pending, and Forget stays forgetting: there is no server behind the fixture.
 */
export function FixtureChat({
  canManageWorkspace = true,
  cards = {},
  createdSessions = {},
  headerActions,
  initialDraft,
  notes = {},
  page,
  pending = [],
  retries = {},
  toolStepsOpen,
}: {
  canManageWorkspace?: boolean;
  /** This tab's card states, by card message id. */
  cards?: Record<string, BotCardLocalState>;
  /** Sessions this tab started from new-session cards, by card message id. */
  createdSessions?: Record<string, string>;
  /** Shown before Settings: the bot switcher. */
  headerActions?: ReactNode;
  initialDraft?: string;
  /** This tab's Forget requests, by note id. */
  notes?: Record<string, BotNoteLocal>;
  page: BotThreadPage;
  pending?: PendingBotMessage[];
  /** This tab's Try again requests, by failed turn id. */
  retries?: Record<string, BotTurnRetryLocal>;
  toolStepsOpen?: boolean;
}) {
  const [state, dispatch] = useReducer(botThreadReducer, page, (initial) => ({
    ...initialBotThreadState(initial),
    pending,
    cards,
    createdSessions,
    retries,
    notes,
  }));
  return (
    <BotChatView
      canManageWorkspace={canManageWorkspace}
      className="h-full"
      headerActions={headerActions}
      initialDraft={initialDraft}
      initialNow="2026-12-19T16:00:00.000Z"
      olderStatus="idle"
      onConfirmCard={(message) =>
        dispatch({ type: "card-local", messageId: message.id, local: { phase: "confirming" } })
      }
      onDismissCard={(message) =>
        dispatch({ type: "card-local", messageId: message.id, local: { phase: "dismissing" } })
      }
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
      onOpenSettings={() => undefined}
      onRetryTurn={(turnId) =>
        dispatch({ type: "retry-started", turnId, requestId: crypto.randomUUID() })
      }
      onSend={(text, requestId) =>
        dispatch({ type: "send-started", requestId: requestId ?? crypto.randomUUID(), text })
      }
      state={state}
      toolStepsOpen={toolStepsOpen}
      workspaceSlug="acme"
    />
  );
}

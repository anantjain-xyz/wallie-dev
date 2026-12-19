"use client";

import { useReducer } from "react";

import { BotChatView } from "@/features/bots/bot-chat-view";
import type { BotThreadPage } from "@/features/bots/bot-thread-contracts";
import {
  botThreadReducer,
  initialBotThreadState,
  type PendingBotMessage,
} from "@/features/bots/bot-thread-state";

/**
 * The real chat view over fixture data. Sending appends an optimistic message
 * that stays "Sending…": there is no server behind the fixture.
 */
export function FixtureChat({
  canManageWorkspace = true,
  initialDraft,
  page,
  pending = [],
  toolStepsOpen,
}: {
  canManageWorkspace?: boolean;
  initialDraft?: string;
  page: BotThreadPage;
  pending?: PendingBotMessage[];
  toolStepsOpen?: boolean;
}) {
  const [state, dispatch] = useReducer(botThreadReducer, page, (initial) => ({
    ...initialBotThreadState(initial),
    pending,
  }));
  return (
    <BotChatView
      canManageWorkspace={canManageWorkspace}
      className="h-full"
      initialDraft={initialDraft}
      initialNow="2026-12-19T16:00:00.000Z"
      olderStatus="idle"
      onDismissPending={(requestId) => dispatch({ type: "pending-dismissed", requestId })}
      onLoadOlder={() => undefined}
      onSend={(text, requestId) =>
        dispatch({ type: "send-started", requestId: requestId ?? crypto.randomUUID(), text })
      }
      state={state}
      toolStepsOpen={toolStepsOpen}
      workspaceSlug="acme"
    />
  );
}

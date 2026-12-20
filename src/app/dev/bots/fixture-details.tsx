"use client";

import { useEffect, useReducer, useRef, useState } from "react";

import { BotChatView } from "@/features/bots/bot-chat-view";
import { BotCreateDialog } from "@/features/bots/bot-create-dialog";
import {
  BotDetailsPanel,
  type BotDetailsChange,
  type BotDetailsTab,
} from "@/features/bots/bot-details-panel";
import { useBotThreadPinnedOnResize } from "@/features/bots/bot-details-pin";
import type { BotThreadPage } from "@/features/bots/bot-thread-contracts";
import { botThreadReducer, initialBotThreadState } from "@/features/bots/bot-thread-state";

import { FixtureModelCatalog } from "../model-catalog/fixture-catalog";
import { installBotFixtureApi } from "./fixture-api";

/** Runs the real components against the fixture routes while mounted. */
function useFixtureApi(bots: Parameters<typeof installBotFixtureApi>[0]["bots"]) {
  const [ready, setReady] = useState(false);
  const seed = useRef(bots);
  useEffect(() => {
    const restore = installBotFixtureApi({ bots: seed.current });
    // The components fetch on mount, so they mount once the stand-in is in place.
    const frame = requestAnimationFrame(() => setReady(true));
    return () => {
      cancelAnimationFrame(frame);
      restore();
    };
  }, []);
  return ready;
}

/**
 * A bot's conversation with the real Details panel beside it, as the Wallie
 * tab lays them out. Settings in the header opens the panel; every save goes
 * to `fixture-api.ts`, so the header and the panel update as they would.
 */
export function FixtureDetails({
  defaultTab = "profile",
  open: initiallyOpen = true,
  page,
}: {
  defaultTab?: BotDetailsTab;
  open?: boolean;
  page: BotThreadPage;
}) {
  const ready = useFixtureApi([page.bot]);
  const [state, dispatch] = useReducer(botThreadReducer, page, initialBotThreadState);
  const [profile, setProfile] = useState<Pick<BotDetailsChange, "job" | "look" | "color">>({});
  const [open, setOpen] = useState(initiallyOpen);
  const chatRef = useRef<HTMLDivElement>(null);
  useBotThreadPinnedOnResize(chatRef);
  const bot = { ...state.bot, ...profile };

  function botChanged({ name, status, ...appearance }: BotDetailsChange) {
    setProfile((current) => ({ ...current, ...appearance }));
    if (name !== undefined || status !== undefined) {
      dispatch({
        type: "bot-updated",
        bot: { ...(name === undefined ? {} : { name }), ...(status ? { status } : {}) },
      });
    }
  }

  return (
    <FixtureModelCatalog>
      <div
        className="mx-auto flex h-dvh w-full max-w-3xl flex-col px-4 sm:px-8"
        data-fixture-details={ready ? "ready" : "starting"}
        ref={chatRef}
      >
        <BotChatView
          canManageWorkspace
          className="h-full"
          initialNow="2026-12-19T16:00:00.000Z"
          olderStatus="idle"
          onConfirmCard={() => undefined}
          onDismissCard={() => undefined}
          onDismissPending={(requestId) => dispatch({ type: "pending-dismissed", requestId })}
          onLoadOlder={() => undefined}
          onOpenSettings={() => setOpen(true)}
          onRetryCardRecord={() => undefined}
          onSend={(text, requestId) =>
            dispatch({ type: "send-started", requestId: requestId ?? crypto.randomUUID(), text })
          }
          state={state}
          workspaceSlug="acme"
        />
      </div>
      {ready ? (
        <BotDetailsPanel
          bot={bot}
          defaultTab={defaultTab}
          onBotChanged={botChanged}
          onOpenChange={setOpen}
          open={open}
        />
      ) : null}
    </FixtureModelCatalog>
  );
}

/**
 * The real New bot dialog, open, with `fixture-api.ts` behind it. "Research"
 * and "Wallie" are refused as taken; any other name is created, and the
 * dialog then navigates to the new bot's (fixture-less) page.
 */
export function FixtureCreateDialog({ activeCount = 3 }: { activeCount?: number }) {
  const ready = useFixtureApi([]);
  const [open, setOpen] = useState(true);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <main className="mx-auto grid w-full max-w-3xl gap-4 px-4 py-8">
      <h1 className="type-title">New bot</h1>
      <div>
        <button
          className="ui-button min-h-9 text-sm"
          data-fixture-new-bot=""
          onClick={() => setOpen(true)}
          ref={triggerRef}
          type="button"
        >
          New bot
        </button>
      </div>
      {ready ? (
        <BotCreateDialog
          activeCount={activeCount}
          onOpenChange={setOpen}
          open={open}
          restoreFocusRef={triggerRef}
          workspaceId="00000000-0000-4000-8000-0000000000aa"
          workspaceSlug="acme"
        />
      ) : null}
    </main>
  );
}

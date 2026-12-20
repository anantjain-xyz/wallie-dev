"use client";

import { useReducer } from "react";

import type { BotThreadSummaryPayload } from "@/features/bots/bot-summary-contracts";
import { BotSummaryPanel } from "@/features/bots/bot-summary-panel";
import {
  botThreadSummaryReducer,
  initialBotThreadSummaryState,
  type BotThreadSummaryAction,
} from "@/features/bots/bot-summary-state";

/**
 * The settings dialog's Summary section over fixture data, laid out as the
 * dialog shows it. `then` replays actions after loading; a confirmed clear
 * stays "Clearing…": there is no server behind the fixture.
 */
export function FixtureSummary({
  botName = "Wallie",
  payload,
  then = [],
}: {
  botName?: string;
  /** Null shows the section still loading. */
  payload: BotThreadSummaryPayload | null;
  then?: BotThreadSummaryAction[];
}) {
  const [state, dispatch] = useReducer(botThreadSummaryReducer, null, () =>
    [...(payload ? [{ type: "loaded", payload } as const] : []), ...then].reduce(
      botThreadSummaryReducer,
      initialBotThreadSummaryState,
    ),
  );
  return (
    <div className="mx-auto w-full max-w-[40rem] rounded-content border border-border bg-sheet p-5 shadow-sm">
      <BotSummaryPanel
        botName={botName}
        initialNow="2026-12-19T16:00:00.000Z"
        onAskClear={() => dispatch({ type: "clear-asked" })}
        onCancelClear={() => dispatch({ type: "clear-cancelled" })}
        onConfirmClear={() => dispatch({ type: "clear-started" })}
        onReload={() => dispatch({ type: "load-started" })}
        state={state}
      />
    </div>
  );
}

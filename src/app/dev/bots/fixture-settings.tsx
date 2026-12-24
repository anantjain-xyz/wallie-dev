"use client";

import { useReducer } from "react";

import type { BotSettingsPayload } from "@/features/bots/bot-settings-contracts";
import { BotSettingsPanel } from "@/features/bots/bot-settings-panel";
import {
  botSettingsReducer,
  initialBotSettingsState,
  type BotSettingsAction,
} from "@/features/bots/bot-settings-state";

/**
 * The Details panel's Instructions and Usage tabs over fixture data, side by
 * side as the panel shows each. `then` replays actions after loading (an
 * edit, a save that failed…); Save stays "Saving…": there is no server
 * behind the fixture.
 */
export function FixtureSettings({
  archived = false,
  payload,
  then = [],
}: {
  archived?: boolean;
  /** Null shows the panel still loading. */
  payload: BotSettingsPayload | null;
  then?: BotSettingsAction[];
}) {
  const [state, dispatch] = useReducer(botSettingsReducer, null, () =>
    [...(payload ? [{ type: "loaded", payload } as const] : []), ...then].reduce(
      botSettingsReducer,
      initialBotSettingsState,
    ),
  );
  const props = {
    archived,
    botName: "Wallie",
    onCancel: () => dispatch({ type: "cancelled" }),
    onChange: (text: string) => dispatch({ type: "edited", text }),
    onReload: () => dispatch({ type: "load-started" }),
    onSave: () => dispatch({ type: "save-started" }),
    state,
  };
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {(["instructions", "usage"] as const).map((part) => (
        <div
          className="w-full min-w-0 rounded-overlay border border-(--panel-edge) bg-overlay shadow-[var(--shadow-elevated)] p-5"
          key={part}
        >
          <p className="mb-4 text-xs font-semibold tracking-wide text-muted uppercase">
            {part === "instructions" ? "Instructions tab" : "Usage tab"}
          </p>
          <BotSettingsPanel {...props} part={part} />
        </div>
      ))}
    </div>
  );
}

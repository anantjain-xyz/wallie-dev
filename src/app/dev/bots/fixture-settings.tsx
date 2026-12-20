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
 * The settings dialog's body over fixture data, laid out as the dialog shows
 * it. `then` replays actions after loading (an edit, a save that failed…);
 * Save stays "Saving…": there is no server behind the fixture.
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
  return (
    <div className="mx-auto w-full max-w-[40rem] rounded-content border border-border bg-sheet p-5 shadow-sm">
      <header className="space-y-1.5">
        <h3 className="text-base font-semibold text-foreground">Wallie settings</h3>
        <p className="text-sm leading-6 text-muted">
          Only you can see or change Wallie’s settings.
        </p>
      </header>
      <div className="mt-5">
        <BotSettingsPanel
          archived={archived}
          botName="Wallie"
          onCancel={() => dispatch({ type: "cancelled" })}
          onChange={(text) => dispatch({ type: "edited", text })}
          onReload={() => dispatch({ type: "load-started" })}
          onSave={() => dispatch({ type: "save-started" })}
          state={state}
        />
      </div>
    </div>
  );
}

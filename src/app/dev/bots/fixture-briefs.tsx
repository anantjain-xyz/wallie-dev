"use client";

import type { BotBriefsErrorCode } from "@/features/bots/bot-briefs-contracts";
import { BotBriefsPanel, type BotBriefsLoad } from "@/features/bots/bot-briefs-section";

/**
 * The settings dialog's Briefs section (default bot only) over fixture data,
 * laid out as the dialog shows it. There is no server behind it: the switch
 * does not change.
 */
export function FixtureBriefs({
  loaded,
  saveError = null,
  saving = false,
}: {
  loaded: BotBriefsLoad;
  saveError?: BotBriefsErrorCode | null;
  saving?: boolean;
}) {
  return (
    <div className="ui-sheet mx-auto w-full max-w-[40rem] p-5">
      <BotBriefsPanel
        botName="Wallie"
        loaded={loaded}
        onChange={() => {}}
        onReload={() => {}}
        saveError={saveError}
        saving={saving}
      />
    </div>
  );
}

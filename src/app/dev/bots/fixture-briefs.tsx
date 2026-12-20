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
    <div className="mx-auto w-full max-w-[40rem] rounded-content border border-border bg-sheet p-5 shadow-sm">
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

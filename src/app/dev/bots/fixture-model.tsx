"use client";

import { useState } from "react";

import type { BotModelErrorCode } from "@/features/bots/bot-model-contracts";
import {
  BotModelPanel,
  type BotModelChoosing,
  type BotModelLoad,
} from "@/features/bots/bot-model-section";
import type { ProviderModelCatalogState } from "@/features/settings/model-catalog-picker";

import { fixtureModelCatalog } from "../model-catalog/fixture-catalog";

const readyCatalog: ProviderModelCatalogState = { status: "ready", models: fixtureModelCatalog };

/**
 * The settings dialog's Model section over fixture data, laid out as the
 * dialog shows it. There is no server behind it: picking works, saving does
 * not store anything.
 */
export function FixtureModel({
  archived = false,
  catalog = readyCatalog,
  choosing: initialChoosing = null,
  loaded,
  saveError = null,
  saving = false,
}: {
  archived?: boolean;
  catalog?: ProviderModelCatalogState;
  choosing?: BotModelChoosing;
  loaded: BotModelLoad;
  saveError?: BotModelErrorCode | null;
  saving?: boolean;
}) {
  const [choosing, setChoosing] = useState<BotModelChoosing>(initialChoosing);
  return (
    <div className="mx-auto w-full max-w-[40rem] rounded-content border border-border bg-sheet p-5 shadow-sm">
      <BotModelPanel
        archived={archived}
        botName="Wallie"
        catalog={catalog}
        choosing={choosing}
        loaded={loaded}
        onCancel={() => setChoosing(null)}
        onPick={(draft) => setChoosing({ draft })}
        onReload={() => {}}
        onSave={() => {}}
        onStart={() => setChoosing({ draft: loaded.phase === "ready" ? loaded.saved.model : null })}
        saveError={saveError}
        saving={saving}
      />
    </div>
  );
}

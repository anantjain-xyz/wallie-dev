"use client";

import { useState } from "react";

import { workspaceBotModelErrorCopy } from "@/features/settings/bot-model-workspace-contracts";
import type { ProviderModelCatalogState } from "@/features/settings/model-catalog-picker";
import type { FlashMessage } from "@/features/settings/settings-types";
import {
  WorkspaceBotModelSectionView,
  type WorkspaceBotModelChoosing,
  type WorkspaceBotModelSectionViewProps,
} from "@/features/settings/workspace-bot-model-section";
import type { WorkspaceBotModel } from "@/lib/bots/workspace-model-contracts";

import { fixtureModelCatalog } from "../model-catalog/fixture-catalog";

const readyCatalog: ProviderModelCatalogState = { status: "ready", models: fixtureModelCatalog };

const botModel = (fields: Partial<WorkspaceBotModel> = {}): WorkspaceBotModel => ({
  model: null,
  revision: 0,
  updatedAt: null,
  canManage: true,
  ...fields,
});

const chosen = botModel({
  model: "anthropic/claude-sonnet-5.5",
  revision: 2,
  updatedAt: "2026-12-23T09:00:00.000Z",
});

/**
 * One Bot model section over fixture data. Picking works; saving stores
 * nothing, as there is no server behind it.
 */
export function WorkspaceBotModelFixture({
  catalog = readyCatalog,
  choosing: initialChoosing = null,
  load = "ready",
  message = null,
  saving = false,
  title,
  value,
}: {
  catalog?: ProviderModelCatalogState;
  choosing?: WorkspaceBotModelChoosing;
  load?: WorkspaceBotModelSectionViewProps["load"];
  message?: FlashMessage | null;
  saving?: boolean;
  title?: string;
  value: WorkspaceBotModel | null;
}) {
  const [choosing, setChoosing] = useState<WorkspaceBotModelChoosing>(initialChoosing);
  const view = (
    <WorkspaceBotModelSectionView
      botModel={value}
      catalog={catalog}
      choosing={choosing}
      load={load}
      message={message}
      onCancel={() => setChoosing(null)}
      onPick={(draft) => setChoosing({ draft })}
      onReload={() => undefined}
      onSave={() => undefined}
      onStart={() => setChoosing({ draft: value?.model ?? null })}
      saving={saving}
    />
  );
  if (!title) return view;
  return (
    <section aria-label={title} className="space-y-2" data-bot-model-fixture={title}>
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h2>
      {view}
    </section>
  );
}

/** Workspace → General → Bot model in each state, over fixture data. */
export function WorkspaceBotModelFixtures() {
  return (
    <div className="space-y-10" data-bot-model-fixtures="">
      <WorkspaceBotModelFixture title="Owner: Wallie’s default" value={botModel()} />
      <WorkspaceBotModelFixture title="Owner: chosen model" value={chosen} />
      <WorkspaceBotModelFixture
        choosing={{ draft: "openai/gpt-6.2-sol" }}
        title="Owner: picking a model"
        value={chosen}
      />
      <WorkspaceBotModelFixture
        choosing={{ draft: "openai/gpt-6.2-sol" }}
        saving
        title="Owner: saving"
        value={chosen}
      />
      <WorkspaceBotModelFixture
        message={{
          kind: "success",
          text: "Bot model saved. Bots without their own model answer with anthropic/claude-sonnet-5.5 from their next reply.",
        }}
        title="Owner: saved"
        value={chosen}
      />
      <WorkspaceBotModelFixture
        choosing={{ draft: "openai/gpt-6.2-sol" }}
        message={{ kind: "error", text: workspaceBotModelErrorCopy("invalid_model", "save") }}
        title="Owner: model refused"
        value={chosen}
      />
      <WorkspaceBotModelFixture
        message={{ kind: "error", text: workspaceBotModelErrorCopy("stale", "save") }}
        title="Owner: changed by someone else"
        value={botModel({ model: "google/gemini-3.5-pro", revision: 3 })}
      />
      <WorkspaceBotModelFixture
        title="Owner: OpenRouter dropped the model"
        value={botModel({ model: "acme/retired-model", revision: 1 })}
      />
      <WorkspaceBotModelFixture
        catalog={{ status: "unavailable" }}
        choosing={{ draft: null }}
        title="Owner: model list unavailable"
        value={botModel()}
      />
      <WorkspaceBotModelFixture title="Member: read only" value={{ ...chosen, canManage: false }} />
      <WorkspaceBotModelFixture load="loading" title="Loading" value={null} />
      <WorkspaceBotModelFixture
        load="failed"
        message={{ kind: "error", text: workspaceBotModelErrorCopy("network", "load") }}
        title="Could not load"
        value={null}
      />
    </div>
  );
}

"use client";

import { useEffect, useReducer, useRef, useState } from "react";

import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useDiscardChangesDialog } from "@/components/ui/discard-changes-dialog";
import { useOptionalLiveRegion } from "@/components/ui/live-region";

import {
  botSettingsApiPath,
  botSettingsErrorFromResponse,
  type BotInstructionsSaved,
  type BotSettingsPayload,
} from "./bot-settings-contracts";
import { BotBriefsSection } from "./bot-briefs-section";
import { BotMemorySection } from "./bot-memory-section";
import { BotModelSection } from "./bot-model-section";
import {
  BotIdentityPanel,
  initialBotIdentityState,
  type BotIdentityState,
} from "./bot-identity-panel";
import { renameBotFromClient, setBotArchivedFromClient } from "./bot-management-client";
import { botManagementErrorCopy } from "./bot-management-contracts";
import { BotSettingsPanel } from "./bot-settings-panel";
import { BotSummarySection } from "./bot-summary-section";
import {
  botSettingsDirty,
  botSettingsReducer,
  botSettingsSaveErrorCopy,
  initialBotSettingsState,
} from "./bot-settings-state";

/**
 * The bot's settings, opened from the chat header: its name and archive state
 * (`rename_bot`, `archive_bot`, `unarchive_bot`; not for the default bot), its
 * model (`set_bot_model`), the owner's instructions (`set_bot_instructions`,
 * guarded by the revision it read) and usage (`get_bot_usage`), briefs on the
 * default bot (`set_bot_briefs`) and memory. Closing with unsaved text asks
 * first.
 */
export function BotSettingsDialog({
  archived,
  botId,
  botName,
  isDefault,
  onBotChanged,
  onOpenChange,
  open,
}: {
  archived: boolean;
  botId: string;
  botName: string;
  isDefault: boolean;
  /** The bot's new name or status, once the server stored it. */
  onBotChanged: (change: { name?: string; status?: "active" | "archived" }) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const [state, dispatch] = useReducer(botSettingsReducer, initialBotSettingsState);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const { announce } = useOptionalLiveRegion();
  const { confirmDiscard, dialog: discardDialog } = useDiscardChangesDialog();
  const loadRef = useRef<AbortController | null>(null);
  const [identity, setIdentity] = useState<BotIdentityState>(() =>
    initialBotIdentityState(botName),
  );
  const patchIdentity = (patch: Partial<BotIdentityState>) =>
    setIdentity((current) => ({ ...current, ...patch }));
  const [confirmArchive, setConfirmArchive] = useState(false);
  const archiveButtonRef = useRef<HTMLButtonElement>(null);

  async function rename() {
    const name = identity.draft;
    patchIdentity({ renaming: true, renameError: null, renamed: false });
    const result = await renameBotFromClient(botId, name);
    if (!result.ok) {
      patchIdentity({ renaming: false, renameError: result.error });
      announce(botManagementErrorCopy(result.error));
      return;
    }
    patchIdentity({ renaming: false, renamed: true, draft: result.value });
    onBotChanged({ name: result.value });
    announce(`Renamed to ${result.value}.`);
  }

  async function setArchived(next: boolean) {
    patchIdentity({ archiving: true, archiveError: null });
    const result = await setBotArchivedFromClient(botId, next);
    if (!result.ok) {
      patchIdentity({ archiving: false, archiveError: result.error });
      announce(botManagementErrorCopy(result.error));
      return;
    }
    patchIdentity({ archiving: false });
    setConfirmArchive(false);
    onBotChanged({ status: result.value });
    announce(next ? `${botName} is archived.` : `${botName} is active again.`);
  }

  async function load() {
    loadRef.current?.abort();
    const controller = new AbortController();
    loadRef.current = controller;
    dispatch({ type: "load-started" });
    try {
      const response = await fetch(botSettingsApiPath(botId), {
        cache: "no-store",
        signal: controller.signal,
      });
      const body: unknown = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      if (!response.ok) {
        dispatch({
          type: "load-failed",
          error: botSettingsErrorFromResponse(response.status, body),
        });
        return;
      }
      dispatch({ type: "loaded", payload: body as BotSettingsPayload });
    } catch {
      if (!controller.signal.aborted) dispatch({ type: "load-failed", error: "network" });
    }
  }

  // Each opening reads fresh usage; an edit in progress is kept.
  const loadOnOpen = useRef(load);
  useEffect(() => {
    loadOnOpen.current = load;
  });
  useEffect(() => {
    if (!open) return;
    void loadOnOpen.current();
    return () => loadRef.current?.abort();
  }, [open]);

  async function save() {
    const current = stateRef.current;
    if (current.saving || !current.saved) return;
    dispatch({ type: "save-started" });
    try {
      const response = await fetch(botSettingsApiPath(botId), {
        body: JSON.stringify({
          instructions: current.draft,
          expectedRevision: current.saved.revision,
        }),
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        method: "PUT",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const error = botSettingsErrorFromResponse(response.status, body);
        dispatch({ type: "save-failed", error });
        announce(botSettingsSaveErrorCopy(error, botName));
        return;
      }
      dispatch({ type: "save-succeeded", saved: body as BotInstructionsSaved });
      announce(`Instructions saved. ${botName} uses them from your next message.`);
    } catch {
      dispatch({ type: "save-failed", error: "network" });
      announce(botSettingsSaveErrorCopy("network", botName));
    }
  }

  function requestOpenChange(next: boolean) {
    if (next || !botSettingsDirty(stateRef.current) || archived) {
      onOpenChange(next);
      return;
    }
    confirmDiscard({
      actionLabel: "Discard and close",
      description: "Your edits to the instructions haven’t been saved.",
      onDiscard: () => {
        dispatch({ type: "cancelled" });
        onOpenChange(false);
      },
      title: "Close without saving?",
    });
  }

  return (
    <>
      <Dialog onOpenChange={requestOpenChange} open={open}>
        <DialogContent
          className="sm:w-[min(40rem,calc(100vw_-_2rem))]"
          description={`Only you can see or change ${botName}’s settings.`}
          title={`${botName} settings`}
          variant="sheet"
        >
          <div className="mb-8">
            <BotIdentityPanel
              archiveButtonRef={archiveButtonRef}
              archived={archived}
              botName={botName}
              isDefault={isDefault}
              onDraftChange={(draft) => patchIdentity({ draft, renameError: null, renamed: false })}
              onRename={() => void rename()}
              onRequestArchive={() => setConfirmArchive(true)}
              onUnarchive={() => void setArchived(false)}
              state={identity}
            />
          </div>
          <BotModelSection archived={archived} botId={botId} botName={botName} className="mb-8" />
          <BotSettingsPanel
            archived={archived}
            botName={botName}
            onCancel={() => dispatch({ type: "cancelled" })}
            onChange={(text) => dispatch({ type: "edited", text })}
            onReload={() => void load()}
            onSave={() => void save()}
            state={state}
          />
          {/* Only the default bot writes briefs; other bots do not show the switch. */}
          {isDefault ? <BotBriefsSection botId={botId} botName={botName} className="mt-8" /> : null}
          <BotMemorySection botId={botId} botName={botName} className="mt-8" />
          <BotSummarySection botId={botId} botName={botName} className="mt-8" />
        </DialogContent>
      </Dialog>
      {discardDialog}
      <DestructiveConfirmationDialog
        actionLabel={`Archive ${botName}`}
        actionTone="primary"
        description={`${botName} stops any reply it is writing and can’t take new messages. Its conversation and usage stay; it moves to Archived in the Bots menu, where you can open it and unarchive it.`}
        errorMessage={identity.archiveError ? botManagementErrorCopy(identity.archiveError) : null}
        onConfirm={() => void setArchived(true)}
        onOpenChange={setConfirmArchive}
        open={confirmArchive}
        pending={identity.archiving}
        pendingLabel="Archiving…"
        restoreFocusRef={archiveButtonRef}
        title={`Archive ${botName}?`}
      />
    </>
  );
}

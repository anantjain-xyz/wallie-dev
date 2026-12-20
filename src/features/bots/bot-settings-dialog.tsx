"use client";

import { useEffect, useReducer, useRef } from "react";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useDiscardChangesDialog } from "@/components/ui/discard-changes-dialog";
import { useOptionalLiveRegion } from "@/components/ui/live-region";

import {
  botSettingsApiPath,
  botSettingsErrorFromResponse,
  type BotInstructionsSaved,
  type BotSettingsPayload,
} from "./bot-settings-contracts";
import { BotMemorySection } from "./bot-memory-section";
import { BotSettingsPanel } from "./bot-settings-panel";
import {
  botSettingsDirty,
  botSettingsReducer,
  botSettingsSaveErrorCopy,
  initialBotSettingsState,
} from "./bot-settings-state";

/**
 * The bot's settings, opened from the chat header: the owner's instructions
 * (`set_bot_instructions`, guarded by the revision it read) and usage
 * (`get_bot_usage`). Closing with unsaved text asks first.
 */
export function BotSettingsDialog({
  archived,
  botId,
  botName,
  onOpenChange,
  open,
}: {
  archived: boolean;
  botId: string;
  botName: string;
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
          <BotSettingsPanel
            archived={archived}
            botName={botName}
            onCancel={() => dispatch({ type: "cancelled" })}
            onChange={(text) => dispatch({ type: "edited", text })}
            onReload={() => void load()}
            onSave={() => void save()}
            state={state}
          />
          <BotMemorySection botId={botId} botName={botName} className="mt-8" />
        </DialogContent>
      </Dialog>
      {discardDialog}
    </>
  );
}

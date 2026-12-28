"use client";

import { useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { ConnectionEvidence, quietConnectionAction } from "@/features/settings/connection-evidence";
import type { FlashMessage } from "@/features/settings/settings-types";
import { dateFormatter, InlineActionMessage } from "@/features/settings/settings-ui";
import { useApiAction } from "@/features/settings/use-api-action";
import {
  LINEAR_KEY_ACCEPTED,
  useLinearKeyActions,
} from "@/features/settings/use-linear-key-actions";
import type {
  DeleteWorkspaceSecretResponse,
  WorkspaceSecretPreview,
} from "@/lib/secrets/contracts";

type LinearKeyControlsProps = {
  canManage: boolean;
  linearSecret: WorkspaceSecretPreview | null;
  onSecretDeleted?: (deletedKey: string) => Promise<void> | void;
  onSecretSaved?: (secret: WorkspaceSecretPreview) => Promise<void> | void;
  workspaceId: string;
};

export function LinearKeyControls({
  canManage,
  linearSecret,
  onSecretDeleted,
  onSecretSaved,
  workspaceId,
}: LinearKeyControlsProps) {
  const [linearApiKeyDraft, setLinearApiKeyDraft] = useState("");
  const [feedbackMessage, setFeedbackMessage] = useState<FlashMessage | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const { saveKey: saveLinearKey, testKey: testLinearConnection } = useLinearKeyActions({
    onSaved: async (secret) => {
      setLinearApiKeyDraft("");
      await onSecretSaved?.(secret);
    },
    setFeedback: setFeedbackMessage,
    workspaceId,
  });

  const deleteLinearKey = useApiAction<DeleteWorkspaceSecretResponse, [], boolean>({
    call: () =>
      fetch(
        `/api/secrets/${encodeURIComponent("LINEAR_API_KEY")}?workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: "DELETE" },
      ),
    errorText: "Couldn’t remove the Linear API key. Try again.",
    safeError: {
      unconfirmed: "Couldn’t confirm the key was removed. Refresh and check before trying again.",
    },
    onError: (message) => {
      setDeleteError(message);
      return false;
    },
    onSuccess: async (payload) => {
      if (payload.deletedKey !== "LINEAR_API_KEY")
        throw new Error("Missing Linear key removal receipt");
      await onSecretDeleted?.(payload.deletedKey);
      return true;
    },
    setFlashMessage: (message) => {
      if (message.kind === "success") setFeedbackMessage(message);
    },
    successText: "Linear API key removed.",
  });

  const isSavingLinearKey = saveLinearKey.isBusy || testLinearConnection.isBusy;
  const busy = isSavingLinearKey || deleteLinearKey.isBusy;
  const dirty = Boolean(linearApiKeyDraft);
  const saveLinearKeyLabel = testLinearConnection.isBusy ? "Testing…" : "Saving…";

  function handleSaveLinearKey() {
    const value = linearApiKeyDraft.trim();
    if (!value) {
      setFeedbackMessage({ kind: "error", text: "Paste a Linear API key first." });
      return;
    }

    setFeedbackMessage(null);
    void saveLinearKey.run(value);
  }

  async function handleDeleteLinearKey() {
    setFeedbackMessage(null);
    setDeleteError(null);
    if (await deleteLinearKey.run()) setDeleteOpen(false);
  }

  function handleDraftChange(value: string) {
    setFeedbackMessage(null);
    setLinearApiKeyDraft(value);
  }

  if (!canManage) {
    return (
      <p className="text-[13px] leading-6 text-muted">
        Ask a workspace owner or admin to manage this key.
      </p>
    );
  }

  if (linearSecret) {
    const keyEvidence = (
      <>
        <span className="font-mono [overflow-wrap:anywhere]">
          {linearSecret.valuePreview ?? "Preview unavailable"}
        </span>
        <time dateTime={linearSecret.updatedAt}>
          Updated {dateFormatter.format(new Date(linearSecret.updatedAt))}
        </time>
      </>
    );
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="type-secondary flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-muted">
            <ConnectionEvidence label="Key saved" state="saved" />
            {keyEvidence}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              className={dirty ? "ui-button" : "ui-button-primary"}
              disabled={busy}
              onClick={() => {
                setFeedbackMessage(null);
                void testLinearConnection.run(false);
              }}
              type="button"
            >
              <ActionButtonLabel
                idle="Test key"
                pending={testLinearConnection.isBusy}
                pendingLabel="Testing…"
              />
            </Button>
            <DestructiveConfirmationDialog
              actionLabel="Remove Linear API key"
              description="Wallie can’t read or sync Linear issues that use this key until you save a working replacement."
              errorMessage={deleteError}
              onConfirm={() => void handleDeleteLinearKey()}
              onOpenChange={(open) => {
                setDeleteOpen(open);
                setDeleteError(null);
              }}
              open={deleteOpen}
              pending={deleteLinearKey.isBusy}
              pendingLabel="Removing…"
              title="Remove Linear API key?"
              trigger={
                <button
                  aria-label="Remove Linear API key"
                  className={quietConnectionAction}
                  disabled={busy}
                  type="button"
                >
                  Remove
                </button>
              }
            />
          </div>
        </div>
        {feedbackMessage?.kind === "success" && feedbackMessage.text === LINEAR_KEY_ACCEPTED ? (
          <div
            className="type-secondary flex flex-wrap items-center gap-2 rounded-content bg-success-soft p-2 text-success"
            role="status"
          >
            <ConnectionEvidence label="Test passed" state="checked" />
            <span>{LINEAR_KEY_ACCEPTED}</span>
          </div>
        ) : (
          <InlineActionMessage message={feedbackMessage} />
        )}

        <div className="space-y-3 border-t border-border pt-3">
          <label className="block space-y-1.5">
            <span className="text-[13px] font-medium text-foreground">Replace Linear API key</span>
            <input
              autoComplete="off"
              className="ui-input font-mono"
              disabled={busy}
              name="linearApiKey"
              onChange={(event) => handleDraftChange(event.target.value)}
              placeholder="lin_api_…"
              spellCheck={false}
              type="password"
              value={linearApiKeyDraft}
            />
          </label>
          <div className="space-y-2">
            <div className="flex justify-end">
              <Button
                className="ui-button-primary"
                disabled={busy || !linearApiKeyDraft.trim()}
                onClick={handleSaveLinearKey}
                type="button"
              >
                <ActionButtonLabel
                  idle="Replace and test key"
                  pending={isSavingLinearKey}
                  pendingLabel={saveLinearKeyLabel}
                />
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <ConnectionEvidence label="No key saved" state="neutral" />
      <label className="block space-y-1.5">
        <span className="text-[13px] font-medium text-foreground">Linear API key</span>
        <input
          autoComplete="off"
          className="ui-input font-mono"
          disabled={busy}
          name="linearApiKey"
          onChange={(event) => handleDraftChange(event.target.value)}
          placeholder="lin_api_…"
          spellCheck={false}
          type="password"
          value={linearApiKeyDraft}
        />
      </label>
      <div className="space-y-2">
        <div className="flex justify-end">
          <Button
            className="ui-button-primary"
            disabled={busy || !linearApiKeyDraft.trim()}
            onClick={handleSaveLinearKey}
            type="button"
          >
            <ActionButtonLabel
              idle="Save and test key"
              pending={isSavingLinearKey}
              pendingLabel={saveLinearKeyLabel}
            />
          </Button>
        </div>
        <InlineActionMessage className="sm:ml-auto sm:max-w-md" message={feedbackMessage} />
      </div>
    </div>
  );
}

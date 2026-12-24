"use client";

import type { Dispatch, SetStateAction } from "react";
import { useId, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { EmptyState } from "@/components/ui/page-sections";
import { upsertSecretPreview } from "@/features/settings/secret-previews";
import type { FlashMessage } from "@/features/settings/settings-types";
import { useApiAction } from "@/features/settings/use-api-action";
import type {
  DeleteWorkspaceSecretResponse,
  UpsertWorkspaceSecretResponse,
  WorkspaceSecretPreview,
} from "@/lib/secrets/contracts";
import { LINEAR_API_KEY_NAME, normalizeWorkspaceSecretKey } from "@/lib/secrets/keys";
import { isRunEnvironmentName } from "@/lib/secrets/run-environment-policy";

/** Workspace secrets are shared dev-environment variables; say so where they are managed. */
const WORKSPACE_SECRETS_RUN_NOTE =
  "Every run in this workspace gets these as environment variables, whoever started it: the agent, the setup commands it runs and validation commands. Values of 8 or more characters are redacted from run output. Reserved names, such as PATH, GITHUB_TOKEN and agent provider keys, are never passed.";

type SecretsSectionProps = {
  canManage: boolean;
  isLoadingSecrets: boolean;
  secrets: WorkspaceSecretPreview[];
  setFlashMessage: (message: FlashMessage) => void;
  setSecrets: Dispatch<SetStateAction<WorkspaceSecretPreview[]>>;
  workspaceId: string;
};

export function WorkspaceSecretsPanel({
  canManage,
  isLoadingSecrets,
  secrets,
  setFlashMessage,
  setSecrets,
  workspaceId,
}: SecretsSectionProps) {
  const [secretKey, setSecretKey] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [secretPendingDeletion, setSecretPendingDeletion] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const secretNameErrorId = useId();
  const normalizedKey = normalizeWorkspaceSecretKey(secretKey);
  const isLinearKey = normalizedKey === LINEAR_API_KEY_NAME;
  const otherSecrets = secrets.filter((secret) => secret.key !== LINEAR_API_KEY_NAME);

  const saveSecret = useApiAction<UpsertWorkspaceSecretResponse, [string, string]>({
    call: (key, value) =>
      fetch("/api/secrets", {
        body: JSON.stringify({
          key,
          value,
          workspaceId,
        }),
        headers: {
          "Content-Type": "application/json",
        },
        method: "POST",
      }),
    errorText: "Couldn’t save the secret. Check its name and value, then try again.",
    safeError: {
      unconfirmed:
        "Couldn’t confirm the secret was saved. Refresh and check Workspace secrets before trying again.",
    },
    onSuccess: (payload, [key]) => {
      if (payload.secret?.key !== key) throw new Error("Missing workspace secret receipt");
      setSecrets((currentSecrets) => upsertSecretPreview(currentSecrets, payload.secret));
      setSecretKey("");
      setSecretValue("");
    },
    setFlashMessage,
    successText: (payload) => `Saved ${payload.secret.key}.`,
  });

  const deleteSecret = useApiAction<DeleteWorkspaceSecretResponse, [string], boolean>({
    call: (key) =>
      fetch(
        `/api/secrets/${encodeURIComponent(key)}?workspaceId=${encodeURIComponent(workspaceId)}`,
        {
          method: "DELETE",
        },
      ),
    errorText: "Couldn’t delete the secret. Try again.",
    safeError: {
      unconfirmed:
        "Couldn’t confirm deletion. Refresh and check Workspace secrets before trying again.",
    },
    onError: (message) => {
      setDeleteError(message);
      return false;
    },
    onSuccess: (payload, [key]) => {
      if (payload.deletedKey !== key) throw new Error("Missing deletion receipt");
      setSecrets((currentSecrets) =>
        currentSecrets.filter((secret) => secret.key !== payload.deletedKey),
      );
      return true;
    },
    setFlashMessage: (message) => {
      if (message.kind === "success") setFlashMessage(message);
    },
    successText: (payload) => `Deleted ${payload.deletedKey}.`,
  });

  const isBusy = saveSecret.isBusy || deleteSecret.isBusy;

  function handleSaveSecret() {
    if (isLinearKey) return;
    if (!normalizedKey || !secretValue.trim()) {
      setFlashMessage({
        kind: "error",
        text: "Enter a secret name and value.",
      });
      return;
    }

    void saveSecret.run(normalizedKey, secretValue);
  }

  async function handleDeleteSecret(key: string) {
    setDeleteError(null);
    if (await deleteSecret.run(key)) setSecretPendingDeletion(null);
  }

  return canManage ? (
    <div className="space-y-4">
      <p className="type-secondary max-w-2xl text-muted">{WORKSPACE_SECRETS_RUN_NOTE}</p>
      <form
        className="space-y-1.5"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          handleSaveSecret();
        }}
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
          <label className="block sm:w-1/3 sm:shrink-0">
            <span className="sr-only">Secret name</span>
            <input
              aria-describedby={isLinearKey ? secretNameErrorId : undefined}
              aria-invalid={isLinearKey || undefined}
              autoCapitalize="characters"
              autoComplete="off"
              className="ui-input h-10 py-2 font-mono text-[13px]"
              disabled={isBusy}
              name="secretKey"
              onChange={(event) => setSecretKey(event.target.value)}
              placeholder="SERVICE_API_KEY…"
              spellCheck={false}
              value={secretKey}
            />
          </label>
          <label className="block min-w-0 flex-1">
            <span className="sr-only">Secret value</span>
            <textarea
              autoComplete="off"
              className="ui-textarea block max-h-40 min-h-10 resize-y py-2 font-mono text-[13px] [field-sizing:content]"
              disabled={isBusy}
              name="secretValue"
              onChange={(event) => setSecretValue(event.target.value)}
              placeholder="Paste the secret value…"
              rows={1}
              spellCheck={false}
              value={secretValue}
            />
          </label>
          <Button
            className="ui-button-primary h-10 shrink-0"
            disabled={isBusy || isLinearKey}
            type="submit"
          >
            <ActionButtonLabel
              idle="Save secret"
              pending={saveSecret.isBusy}
              pendingLabel="Saving…"
            />
          </Button>
        </div>
        {isLinearKey ? (
          <p className="text-[13px] text-danger" id={secretNameErrorId} role="alert">
            Save the Linear API key in{" "}
            <a className="underline underline-offset-2" href="#linear">
              Integrations → Linear
            </a>
            .
          </p>
        ) : null}
      </form>

      {isLoadingSecrets ? (
        <p className="text-[13px] text-muted">Loading secret previews…</p>
      ) : otherSecrets.length === 0 ? (
        <EmptyState
          density="compact"
          description={
            secrets.length
              ? "Only the Linear API key is saved. Add a key above when your dev setup, a connector or a factory binding needs one."
              : "Add a key above when your dev setup, a connector or a factory binding needs one. Wallie keeps it encrypted for this workspace."
          }
          illustration="shield-idle"
          surface="embedded"
          title={secrets.length ? "No other workspace secrets yet" : "No workspace secrets yet"}
        />
      ) : (
        <ul className="divide-y divide-border rounded-content border border-border bg-sheet">
          {otherSecrets.map((secret) => (
            <li
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"
              key={secret.id}
            >
              <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
                <p className="text-[13px] font-medium text-foreground">{secret.key}</p>
                <p className="font-mono text-xs text-muted">
                  {secret.valuePreview ?? "preview unavailable"}
                </p>
                {isRunEnvironmentName(secret.key) ? null : (
                  <p className="text-xs text-muted">Reserved name, not passed to runs</p>
                )}
              </div>
              <DestructiveConfirmationDialog
                actionLabel="Delete secret"
                cancelLabel="Keep secret"
                description="This permanently removes the saved value. Runs, integrations and factory bindings that use it stop working until you save it again."
                errorMessage={secretPendingDeletion === secret.key ? deleteError : null}
                onConfirm={() => void handleDeleteSecret(secret.key)}
                onOpenChange={(open) => {
                  setDeleteError(null);
                  setSecretPendingDeletion(open ? secret.key : null);
                }}
                open={secretPendingDeletion === secret.key}
                pending={deleteSecret.isBusy && secretPendingDeletion === secret.key}
                pendingLabel="Deleting…"
                title={<span className="[overflow-wrap:anywhere]">Delete {secret.key}?</span>}
                trigger={
                  <Button
                    aria-label={`Delete ${secret.key}`}
                    className="ui-button-danger"
                    disabled={deleteSecret.isBusy}
                    type="button"
                  >
                    Delete
                  </Button>
                }
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  ) : (
    <div className="space-y-2">
      <p className="type-secondary max-w-2xl text-muted">{WORKSPACE_SECRETS_RUN_NOTE}</p>
      <p className="text-[13px] leading-6 text-muted">
        Workspace owners and admins can manage secrets.
      </p>
    </div>
  );
}

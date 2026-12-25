"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { EditableCombobox } from "@/components/ui/editable-combobox";
import { EmptyState } from "@/components/ui/page-sections";
import { withAccessDeadline } from "@/features/settings/access-request-deadline";
import { ConnectionEvidence, CredentialSummary } from "@/features/settings/connection-evidence";
import {
  ProviderAccessStatusFeedback,
  providerActionError,
  readProviderJson,
  useProviderAccessStatus,
} from "@/features/settings/provider-access-status";
import {
  ProviderKeyTestButton,
  ProviderKeyVerificationNotice,
  savedKeyNotice,
  useProviderKeyTest,
} from "@/features/settings/provider-key-verification";
import { ProviderRemovalMenu, useProviderRemoval } from "@/features/settings/provider-removal";
import { providerKeyServiceFor } from "@/lib/agent-credentials/provider-key-check-contracts";
import {
  OPENCODE_ZEN_PROVIDER_ID,
  parseOpenCodeModelId,
  parseOpenCodeProviderId,
} from "@/lib/agent-config/contracts";

const endpoint = "/api/opencode/connection";

const namedProviders: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  "opencode-go": "OpenCode Go",
  openrouter: "OpenRouter",
};

const providerOptions = Object.entries(namedProviders).map(([value, label]) => ({
  label: `${label} · ${value}`,
  value,
}));

export interface OpenCodeProviderCredentialStatus {
  credentialTag?: string;
  providerId: string;
  updatedAt: string;
}

export interface OpenCodeConnectionStatus {
  checkedAt: string;
  connected: boolean;
  credentialTag?: string;
  providers?: OpenCodeProviderCredentialStatus[];
  updatedAt?: string | null;
}

export type OpenCodeDraftState = {
  dirty: boolean;
  pending: boolean;
  unsavedCredential: boolean;
};

interface OpenCodeConnectionPanelProps {
  initialStatus?: OpenCodeConnectionStatus;
  selectedModel?: string;
  /**
   * `dirty` covers any edit, a changed provider ID included; `unsavedCredential` only a typed
   * key that hasn't been saved, which is what a caller must not drop.
   */
  onDraftStateChange?: (state: OpenCodeDraftState) => void;
  /** Called whenever the panel learns a new connection status (refresh, save, disconnect). */
  onStatusChange?: (status: OpenCodeConnectionStatus) => void;
}

export function OpenCodeConnectionPanel({
  initialStatus,
  onDraftStateChange,
  onStatusChange,
  selectedModel,
}: OpenCodeConnectionPanelProps = {}) {
  const { applyStatus, check, refresh, status, updateStatus } = useProviderAccessStatus(
    endpoint,
    initialStatus,
    onStatusChange,
  );
  const [credential, setCredential] = useState("");
  const [providerOverride, setProviderOverride] = useState<string | null>(null);
  const modelProviderId = parseOpenCodeModelId(selectedModel ?? "")?.providerId;
  const defaultProviderId =
    (modelProviderId !== OPENCODE_ZEN_PROVIDER_ID ? modelProviderId : undefined) ?? "";
  const providerId = providerOverride ?? defaultProviderId;
  const trimmedProviderId = providerId.trim();
  const [providerDraft, setProviderDraft] = useState({ providerId: trimmedProviderId, value: "" });
  const sameProvider = providerDraft.providerId === trimmedProviderId;
  if (!sameProvider) setProviderDraft({ providerId: trimmedProviderId, value: "" });
  const providerCredential = sameProvider ? providerDraft.value : "";
  const [saving, setSaving] = useState<"provider" | "zen" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const saveInFlight = useRef(false);
  const zenInputRef = useRef<HTMLInputElement>(null);
  const providerInputRef = useRef<HTMLInputElement>(null);
  const removal = useProviderRemoval("OpenCode", status, refresh, saveInFlight);
  const keyTest = useProviderKeyTest();
  // Which saved key the verification notice belongs to: the Zen key or a provider id.
  const [verifiedKey, setVerifiedKey] = useState<string | null>(null);
  const isBusy = saving !== null || removal.pending || keyTest.testing;
  const providerCheckable =
    providerKeyServiceFor({
      kind: "opencode_provider_api_key",
      providerId: trimmedProviderId,
    }) !== null;
  const saveProviderDisabled =
    isBusy ||
    removal.checking ||
    trimmedProviderId.length === 0 ||
    providerCredential.trim().length === 0;
  const unsavedCredential = Boolean(credential.trim() || providerCredential.trim());
  const dirty = Boolean(credential || providerCredential) || providerOverride !== null;

  useEffect(() => {
    onDraftStateChange?.({ dirty, pending: isBusy, unsavedCredential });
  }, [dirty, isBusy, onDraftStateChange, unsavedCredential]);

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saveInFlight.current || isBusy || !status || !credential.trim()) return;
    saveInFlight.current = true;
    setSaving("zen");
    setError(null);
    setNotice(null);
    keyTest.setNotice(null);
    try {
      const data = await withAccessDeadline(async (signal) =>
        readProviderJson<OpenCodeConnectionStatus>(
          await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ credential }),
            signal,
          }),
        ),
      );
      if (data.connected !== true || typeof data.checkedAt !== "string") throw new Error();
      applyStatus({ ...data, providers: data.providers ?? status.providers });
      setCredential("");
      setNotice("OpenCode Zen API key saved.");
      setVerifiedKey(OPENCODE_ZEN_PROVIDER_ID);
      keyTest.setNotice(savedKeyNotice(data));
    } catch (err) {
      setError(
        providerActionError(
          err,
          "OpenCode",
          "Wallie couldn’t confirm the Zen key was saved. Try again.",
          "Enter an OpenCode Zen API key with 20–4096 characters.",
        ),
      );
    } finally {
      saveInFlight.current = false;
      setSaving(null);
    }
  };

  const handleSaveProvider = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saveInFlight.current || saveProviderDisabled || !status) return;
    const id = parseOpenCodeProviderId(trimmedProviderId);
    setError(null);
    setNotice(null);
    keyTest.setNotice(null);
    if (!id.ok) {
      setError(
        trimmedProviderId === OPENCODE_ZEN_PROVIDER_ID
          ? "Use the OpenCode Zen API key field for the opencode provider."
          : "Enter the provider ID using lowercase letters, numbers, dots, dashes or underscores.",
      );
      return;
    }
    saveInFlight.current = true;
    setSaving("provider");
    try {
      const data = await withAccessDeadline(async (signal) =>
        readProviderJson<{
          checkedAt: string;
          providerId: string;
          providers: OpenCodeProviderCredentialStatus[];
          verification?: unknown;
        }>(
          await fetch(`/api/opencode/providers/${encodeURIComponent(id.value)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ credential: providerCredential }),
            signal,
          }),
        ),
      );
      if (
        data.providerId !== id.value ||
        typeof data.checkedAt !== "string" ||
        !data.providers?.some(({ providerId }) => providerId === id.value)
      ) {
        throw new Error();
      }
      updateStatus((current) => ({ ...current, providers: data.providers }));
      setProviderOverride(null);
      setProviderDraft({ providerId: trimmedProviderId, value: "" });
      setNotice(`API key saved for ${id.value}.`);
      setVerifiedKey(id.value);
      keyTest.setNotice(savedKeyNotice(data));
      void refresh(true);
    } catch (err) {
      setError(
        providerActionError(
          err,
          "OpenCode",
          `Wallie couldn’t confirm the key for ${id.value} was saved. Try again.`,
          "Enter a provider API key with 20–4096 characters.",
        ),
      );
    } finally {
      saveInFlight.current = false;
      setSaving(null);
    }
  };

  const saveNotice = notice ? (
    <p className="text-[13px] leading-5 text-success [overflow-wrap:anywhere]" role="status">
      {notice}
    </p>
  ) : null;

  if (!status) {
    return (
      <div className="space-y-3">
        {saveNotice}
        <ProviderAccessStatusFeedback
          check={check}
          provider="OpenCode"
          retry={() => void refresh()}
          retryFocusRef={removal.retryFocusRef}
        />
      </div>
    );
  }

  const saveDisabled = isBusy || removal.checking || credential.trim().length === 0;
  const providers = status.providers ?? [];
  const replacesProvider = providers.some(({ providerId }) => providerId === trimmedProviderId);
  const providerQuery = trimmedProviderId.toLowerCase();
  const providerSuggestions =
    providerOverride === null || Object.hasOwn(namedProviders, trimmedProviderId)
      ? providerOptions
      : providerOptions.filter(({ label }) => label.toLowerCase().includes(providerQuery));

  return (
    <div className="space-y-6">
      {saveNotice}
      {error ? (
        <p className="text-[13px] leading-5 text-danger [overflow-wrap:anywhere]" role="alert">
          {error}
        </p>
      ) : null}

      <div className="space-y-4">
        {status.connected ? (
          <CredentialSummary
            label="Key saved"
            meta={
              status.updatedAt ? (
                <time dateTime={status.updatedAt}>Updated {formatDate(status.updatedAt)}</time>
              ) : null
            }
            state="saved"
            title="OpenCode Zen API key"
            actions={
              <ProviderRemovalMenu
                action="key"
                disabled={isBusy}
                label="OpenCode Zen credential actions"
                onRequest={removal.request}
                removal={(current) =>
                  current.connected
                    ? {
                        action: "key",
                        description: (
                          <>
                            This removes the key from your Wallie account. New sessions using
                            personal access for <code translate="no">opencode/</code> models will
                            need another Zen key.
                          </>
                        ),
                        endpoint,
                        fallbackFocusRef: zenInputRef,
                        tag: current.credentialTag,
                        onRemoved: () => {
                          updateStatus((latest) =>
                            latest.credentialTag === current.credentialTag
                              ? {
                                  ...latest,
                                  connected: false,
                                  credentialTag: undefined,
                                  updatedAt: null,
                                }
                              : latest,
                          );
                          void refresh(true);
                          setCredential("");
                          setError(null);
                          setNotice(null);
                          if (verifiedKey === OPENCODE_ZEN_PROVIDER_ID) keyTest.setNotice(null);
                        },
                        successMessage: "OpenCode Zen API key removed.",
                        subject: current.updatedAt ? (
                          <time dateTime={current.updatedAt}>
                            Updated {formatDate(current.updatedAt)}
                          </time>
                        ) : undefined,
                        title: "Remove your OpenCode Zen API key?",
                      }
                    : null
                }
              />
            }
          />
        ) : (
          <ConnectionEvidence label="No Zen key saved" state="neutral" />
        )}
        {status.connected && verifiedKey === OPENCODE_ZEN_PROVIDER_ID ? (
          <ProviderKeyVerificationNotice notice={keyTest.notice} />
        ) : null}

        <form
          className={status.connected ? "space-y-3 border-t border-border pt-3" : "space-y-3"}
          onSubmit={handleSave}
        >
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-foreground">OpenCode Zen API key</span>
            <input
              autoComplete="off"
              className="ui-input font-mono text-[13px]"
              disabled={isBusy}
              name="zenCredential"
              onChange={(event) => setCredential(event.target.value)}
              placeholder="sk-…"
              ref={zenInputRef}
              spellCheck={false}
              type="password"
              value={credential}
            />
          </label>

          <div className="flex">
            <Button className="ui-button-primary" disabled={saveDisabled} type="submit">
              <ActionButtonLabel
                idle={status.connected ? "Replace API key" : "Save API key"}
                pending={saving === "zen"}
                pendingLabel="Saving…"
              />
            </Button>
          </div>
        </form>
      </div>

      <div className="space-y-4 border-t border-border pt-4">
        <div className="space-y-1">
          <p className="text-[13px] font-medium text-foreground">Provider API keys</p>
          <p className="text-xs leading-5 text-muted">
            Use the part before the slash as the provider ID. For{" "}
            <code translate="no">opencode-go/glm-5.3</code>, enter{" "}
            <code translate="no">opencode-go</code>. Models starting with{" "}
            <code translate="no">opencode/</code> use the Zen key above.
          </p>
        </div>

        {providers.length === 0 ? (
          <EmptyState
            density="compact"
            description="Save a provider key below to use models from that provider."
            illustration="shield-idle"
            surface="embedded"
            title="No provider API keys saved yet"
          />
        ) : (
          <ul className="divide-y divide-border rounded-content border border-border">
            {providers.map(({ providerId: id, updatedAt }) => {
              const name = Object.hasOwn(namedProviders, id) ? namedProviders[id] : null;
              const identity = name ? `${name} (${id})` : id;
              return (
                <li className="px-3 py-2.5" key={id}>
                  <CredentialSummary
                    label="Key saved"
                    meta={
                      <>
                        {name ? <code translate="no">{id}</code> : null}{" "}
                        <time dateTime={updatedAt}>Updated {formatDate(updatedAt)}</time>
                      </>
                    }
                    state="saved"
                    title={<span translate="no">{name ?? id}</span>}
                    actions={
                      <div className="flex flex-wrap items-center gap-2">
                        {providerKeyServiceFor({
                          kind: "opencode_provider_api_key",
                          providerId: id,
                        }) ? (
                          <ProviderKeyTestButton
                            disabled={isBusy || removal.checking}
                            onClick={() => {
                              setVerifiedKey(id);
                              void keyTest.test({ provider: "opencode", providerId: id });
                            }}
                            pending={keyTest.testing && verifiedKey === id}
                          />
                        ) : null}
                        <ProviderRemovalMenu
                          action="key"
                          disabled={isBusy}
                          label={`${identity} credential actions`}
                          onRequest={removal.request}
                          removal={(current) => {
                            const selected = current.providers?.find(
                              ({ providerId }) => providerId === id,
                            );
                            if (!selected) return null;
                            return {
                              action: "key",
                              description: (
                                <>
                                  This removes the key from your Wallie account. New sessions using
                                  personal access for <code translate="no">{id}/</code> models will
                                  need another provider key.
                                </>
                              ),
                              endpoint: `/api/opencode/providers/${encodeURIComponent(id)}`,
                              fallbackFocusRef: providerInputRef,
                              tag: selected.credentialTag,
                              onRemoved: () => {
                                updateStatus((latest) => ({
                                  ...latest,
                                  providers: latest.providers?.filter(
                                    (key) =>
                                      key.providerId !== id ||
                                      key.credentialTag !== selected.credentialTag,
                                  ),
                                }));
                                void refresh(true);
                                setError(null);
                                setNotice(null);
                                if (verifiedKey === id) keyTest.setNotice(null);
                              },
                              successMessage: `API key removed for ${id}.`,
                              subject: (
                                <time dateTime={selected.updatedAt}>
                                  Updated {formatDate(selected.updatedAt)}
                                </time>
                              ),
                              title: (
                                <>
                                  Remove your <span translate="no">{identity}</span> API key?
                                </>
                              ),
                            };
                          }}
                        />
                      </div>
                    }
                  />
                  {verifiedKey === id ? (
                    <div className="mt-2">
                      <ProviderKeyVerificationNotice notice={keyTest.notice} />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        <form className="space-y-3" onSubmit={handleSaveProvider}>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-foreground">Provider ID</span>
            <EditableCombobox
              autoComplete="off"
              className="font-mono text-[13px]"
              disabled={isBusy}
              listboxLabel="Provider suggestions"
              name="providerId"
              onValueChange={(value) => {
                // Restoring the model's provider ID is not an edit.
                if (value !== providerId) {
                  setProviderOverride(value === defaultProviderId ? null : value);
                }
              }}
              options={providerSuggestions}
              placeholder="opencode-go"
              selectedValue={trimmedProviderId}
              spellCheck={false}
              value={providerId}
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-foreground">Provider API key</span>
            <input
              autoComplete="off"
              className="ui-input font-mono text-[13px]"
              disabled={isBusy}
              name="providerCredential"
              onChange={(event) =>
                setProviderDraft({ providerId: trimmedProviderId, value: event.target.value })
              }
              placeholder="sk-…"
              ref={providerInputRef}
              spellCheck={false}
              type="password"
              value={providerCredential}
            />
          </label>
          <div className="flex justify-end">
            <Button className="ui-button-primary" disabled={saveProviderDisabled} type="submit">
              <ActionButtonLabel
                idle={replacesProvider ? "Replace provider key" : "Save provider key"}
                pending={saving === "provider"}
                pendingLabel={providerCheckable ? "Saving and checking…" : "Saving…"}
              />
            </Button>
          </div>
        </form>
      </div>
      {removal.feedback}
      {removal.dialog}
    </div>
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

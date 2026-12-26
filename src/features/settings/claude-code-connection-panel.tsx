"use client";

import { type FormEvent, useRef, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { useOptionalToast } from "@/components/ui/toast";
import { withAccessDeadline } from "@/features/settings/access-request-deadline";
import { ConnectionEvidence, CredentialSummary } from "@/features/settings/connection-evidence";
import {
  type CredentialDraftState,
  ProviderAccessStatusFeedback,
  providerActionError,
  readProviderJson,
  useProviderAccessStatus,
  useReportCredentialDraft,
} from "@/features/settings/provider-access-status";
import {
  ProviderKeyTestButton,
  ProviderKeyVerificationNotice,
  savedKeyNotice,
  useProviderKeyTest,
} from "@/features/settings/provider-key-verification";
import { ProviderRemovalMenu, useProviderRemoval } from "@/features/settings/provider-removal";

const endpoint = "/api/claude-code/connection";

export interface ClaudeCodeConnectionStatus {
  checkedAt: string;
  connected: boolean;
  credentialTag?: string;
  updatedAt?: string | null;
}

interface ClaudeCodeConnectionPanelProps {
  /** Server-loaded status used immediately and revalidated only after its freshness window. */
  initialStatus?: ClaudeCodeConnectionStatus;
  /** Called whenever the credential typed here, or whether it is being sent, changes. */
  onDraftStateChange?: (state: CredentialDraftState) => void;
  /** Called whenever the panel learns a new connection status (refresh, save, disconnect). */
  onStatusChange?: (status: ClaudeCodeConnectionStatus) => void;
}

export function ClaudeCodeConnectionPanel({
  initialStatus,
  onDraftStateChange,
  onStatusChange,
}: ClaudeCodeConnectionPanelProps = {}) {
  const { applyStatus, check, refresh, status, updateStatus } = useProviderAccessStatus(
    endpoint,
    initialStatus,
    onStatusChange,
  );
  const [credential, setCredential] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const actionInFlightRef = useRef(false);
  const keyInputRef = useRef<HTMLInputElement>(null);
  const { pushToast } = useOptionalToast();
  const removal = useProviderRemoval("Claude Code", status, refresh, actionInFlightRef);
  const keyTest = useProviderKeyTest();
  const isBusy = saving || removal.pending || keyTest.testing;
  useReportCredentialDraft(onDraftStateChange, {
    dirty: Boolean(credential),
    pending: isBusy,
    unsavedCredential: Boolean(credential.trim()),
  });

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (actionInFlightRef.current || isBusy || !status || !credential.trim()) return;
    actionInFlightRef.current = true;
    setSaving(true);
    setError(null);
    keyTest.setNotice(null);
    try {
      const data = await withAccessDeadline(async (signal) =>
        readProviderJson<ClaudeCodeConnectionStatus>(
          await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ credential }),
            signal,
          }),
        ),
      );
      if (data.connected !== true || typeof data.checkedAt !== "string") throw new Error();
      applyStatus(data);
      setCredential("");
      const notice = savedKeyNotice(data);
      keyTest.setNotice(notice);
      pushToast({
        priority: "polite",
        title:
          notice?.status === "verified"
            ? "Anthropic API key saved and verified."
            : "Anthropic API key saved.",
        tone: "success",
      });
    } catch (err) {
      setError(
        providerActionError(
          err,
          "Claude Code",
          "Wallie couldn’t confirm the key was saved. Try again.",
          "Enter an Anthropic API key that starts with sk-ant- and has 20–4096 characters.",
        ),
      );
    } finally {
      actionInFlightRef.current = false;
      setSaving(false);
    }
  };

  if (!status) {
    return (
      <ProviderAccessStatusFeedback
        check={check}
        provider="Claude Code"
        retry={() => void refresh()}
        retryFocusRef={removal.retryFocusRef}
      />
    );
  }

  return (
    <div className="space-y-4">
      {error ? (
        <p className="text-[13px] leading-5 text-danger" role="alert">
          {error}
        </p>
      ) : null}

      {status.connected ? (
        <CredentialSummary
          label="Key saved"
          meta={
            status.updatedAt ? (
              <time dateTime={status.updatedAt}>Updated {formatDate(status.updatedAt)}</time>
            ) : null
          }
          state="saved"
          title="Anthropic API key"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <ProviderKeyTestButton
                disabled={isBusy || removal.checking}
                onClick={() => void keyTest.test({ provider: "claude-code" })}
                pending={keyTest.testing}
              />
              <ProviderRemovalMenu
                action="key"
                disabled={isBusy}
                label="Claude Code credential actions"
                onRequest={removal.request}
                removal={(current) =>
                  current.connected
                    ? {
                        action: "key",
                        description:
                          "This removes the key from your Wallie account. Claude Code sessions you start with personal access will need another key.",
                        endpoint,
                        fallbackFocusRef: keyInputRef,
                        tag: current.credentialTag,
                        onRemoved: () => {
                          updateStatus((latest) =>
                            latest.credentialTag === current.credentialTag
                              ? { checkedAt: new Date().toISOString(), connected: false }
                              : latest,
                          );
                          setCredential("");
                          setError(null);
                          keyTest.setNotice(null);
                        },
                        successMessage: "Anthropic API key removed.",
                        subject: current.updatedAt ? (
                          <time dateTime={current.updatedAt}>
                            Updated {formatDate(current.updatedAt)}
                          </time>
                        ) : undefined,
                        title: "Remove your Anthropic API key?",
                      }
                    : null
                }
              />
            </div>
          }
        />
      ) : (
        <ConnectionEvidence label="No key saved" state="neutral" />
      )}
      {status.connected ? <ProviderKeyVerificationNotice notice={keyTest.notice} /> : null}

      <form
        className={status.connected ? "space-y-3 border-t border-border pt-3" : "space-y-3"}
        onSubmit={handleSave}
      >
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-foreground">Anthropic API key</span>
          <input
            autoComplete="off"
            className="ui-input font-mono text-[13px]"
            disabled={isBusy}
            name="credential"
            onChange={(event) => setCredential(event.target.value)}
            placeholder="sk-ant-…"
            ref={keyInputRef}
            spellCheck={false}
            type="password"
            value={credential}
          />
        </label>

        <div className="flex">
          <Button
            className="ui-button-primary"
            disabled={isBusy || removal.checking || !credential.trim()}
            type="submit"
          >
            <ActionButtonLabel
              idle={status.connected ? "Replace API key" : "Save API key"}
              pending={saving}
              pendingLabel="Saving and checking…"
            />
          </Button>
        </div>
      </form>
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

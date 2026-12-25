"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useRef, useState, useTransition } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { GlassLens } from "@/components/ui/glass-lens";
import { Status, type StatusValue } from "@/components/ui/status";
import { useOptionalToast } from "@/components/ui/toast";
import {
  LONGEST_ROUTE_TIMEOUT_MS,
  withAccessDeadline,
} from "@/features/settings/access-request-deadline";
import { ConnectionEvidence, CredentialSummary } from "@/features/settings/connection-evidence";
import {
  type CredentialDraftState,
  isUnconfirmedRequest,
  ProviderAccessStatusFeedback,
  providerActionError,
  ProviderRequestError,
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
import {
  CHATGPT_CODEX_PAYMENT_REQUIRED_MESSAGE,
  codexCredentialTypeLabel,
  SANDBOX_PAYMENT_REQUIRED_MESSAGE,
  SANDBOX_TIMEOUT_MESSAGE,
  type CodexCredentialType,
} from "@/lib/codex/contracts";

const endpoint = "/api/codex/connection";
const cancellationUnconfirmed = "Wallie couldn’t confirm that ChatGPT sign-in was canceled.";

export interface CodexConnectionStatus {
  accountEmail?: string | null;
  authCacheLastRefresh?: string | null;
  connected: boolean;
  credentialType?: CodexCredentialType | null;
  credentialTag?: string;
  checkedAt: string;
  expired?: boolean;
  expiresAt?: string | null;
  reconnectReason?: string | null;
  reconnectRequired?: boolean;
  updatedAt?: string | null;
}

interface CodexDeviceFlow {
  error: string | null;
  expiresAt: string;
  flowId: string;
  instructions: string | null;
  status: "starting" | "prompted" | "authenticated" | "canceled" | "error" | "expired";
  userCode: string | null;
  verificationUri: string | null;
}

interface CodexConnectionPanelProps {
  /** Preserved for callers that already pass a return target for older OAuth flashes. */
  returnTo?: string;
  /** Banner to surface when the query string reports codex_connect=... */
  connectFlash?: string | null;
  /** Server-loaded status used immediately and revalidated only after its freshness window. */
  initialStatus?: CodexConnectionStatus;
  /** Called whenever the credential typed here, or whether it is being sent, changes. */
  onDraftStateChange?: (state: CredentialDraftState) => void;
  /** Called whenever the panel learns a new connection status (refresh, save, disconnect). */
  onStatusChange?: (status: CodexConnectionStatus) => void;
  onSandboxConnectionSelect?: () => void;
  sandboxConnectionHref?: string;
  sandboxConnectionReady?: boolean;
  sandboxConnectionUnavailable?: boolean;
  workspaceId?: string;
}

const codexDeviceFlowStatusValues = {
  authenticated: "complete",
  canceled: "canceled",
  error: "failed",
  expired: "failed",
  prompted: "running",
  starting: "running",
} satisfies Record<CodexDeviceFlow["status"], StatusValue>;

const CREDENTIAL_TYPES: CodexCredentialType[] = [
  "chatgpt_auth_json",
  "codex_access_token",
  "platform_api_key",
];

function deviceFlowMessage(deviceFlow: CodexDeviceFlow) {
  switch (deviceFlow.status) {
    case "starting":
      return "Waiting for sign-in code…";
    case "prompted":
      return deviceFlow.userCode ? "Enter this code in ChatGPT" : "Waiting for sign-in code…";
    case "authenticated":
      return "ChatGPT sign-in isn’t confirmed yet. Check your connection.";
    case "canceled":
      return "ChatGPT sign-in was canceled.";
    case "error":
      return codexSignInDetail(deviceFlow.error) ?? "ChatGPT sign-in didn’t finish. Start again.";
    case "expired":
      return "ChatGPT sign-in expired. Start again.";
  }
}

export function ChatGptSubscriptionControls({
  blocked,
  deviceFlow,
  isBusy,
  onCancel,
  onSandboxConnectionSelect,
  onStart,
  pendingAction = null,
  sandboxConnectionHref,
  sandboxConnectionUnavailable,
}: {
  blocked: boolean;
  deviceFlow: CodexDeviceFlow | null;
  isBusy: boolean;
  onCancel: () => void;
  onSandboxConnectionSelect?: () => void;
  onStart: () => void;
  pendingAction?: "cancel" | "save" | "start" | null;
  sandboxConnectionHref?: string;
  sandboxConnectionUnavailable?: boolean;
}) {
  const active = deviceFlow?.status === "starting" || deviceFlow?.status === "prompted";
  return (
    <div className="space-y-3">
      {sandboxConnectionUnavailable ? (
        <SandboxStatusUnavailable />
      ) : blocked ? (
        sandboxConnectionHref ? (
          <p className="text-xs leading-5 text-warning">
            Connect{" "}
            <a
              className="underline underline-offset-2"
              href={sandboxConnectionHref}
              onClick={(event) => {
                if (!onSandboxConnectionSelect) return;
                event.preventDefault();
                onSandboxConnectionSelect();
              }}
            >
              a sandbox provider
            </a>{" "}
            for this workspace before signing in with ChatGPT. A Codex access token or OpenAI API
            key doesn’t need a sandbox.
          </p>
        ) : (
          <p className="text-xs leading-5 text-warning">
            Ask a workspace owner or admin to connect a sandbox provider, or use a Codex access
            token or OpenAI API key, which don’t need a sandbox.
          </p>
        )
      ) : null}
      <Button
        className="ui-button-primary"
        disabled={blocked || isBusy || active}
        onClick={onStart}
        type="button"
      >
        <ActionButtonLabel
          idle="Sign in with ChatGPT"
          pending={pendingAction === "start"}
          pendingLabel="Starting…"
        />
      </Button>

      {deviceFlow ? (
        <div className="ui-sheet space-y-2 p-3">
          <Status compact value={codexDeviceFlowStatusValues[deviceFlow.status]} />
          <p className="text-xs font-medium text-foreground" role="status">
            {deviceFlowMessage(deviceFlow)}
          </p>
          {active && deviceFlow.userCode ? (
            <p className="font-mono text-[22px] font-semibold tracking-normal text-foreground">
              {deviceFlow.userCode}
            </p>
          ) : null}
          {active && deviceFlow.verificationUri ? (
            <a
              className="type-label text-accent underline underline-offset-2 hover:text-foreground"
              href={deviceFlow.verificationUri}
              rel="noreferrer"
              target="_blank"
            >
              Open ChatGPT sign-in
            </a>
          ) : null}
          {active ? (
            <div>
              <button
                className="text-xs font-medium text-danger underline-offset-2 transition-colors hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                disabled={isBusy}
                onClick={onCancel}
                type="button"
              >
                <ActionButtonLabel
                  idle="Cancel sign-in"
                  pending={pendingAction === "cancel"}
                  pendingLabel="Canceling…"
                />
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SandboxStatusUnavailable() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-xs leading-5 text-danger" role="alert">
        Couldn’t check the workspace sandbox connection.
      </p>
      <Button
        className="ui-button min-h-9"
        disabled={pending}
        onClick={() => startTransition(() => router.refresh())}
        type="button"
      >
        <ActionButtonLabel idle="Retry sandbox check" pending={pending} pendingLabel="Checking…" />
      </Button>
    </div>
  );
}

export function CodexConnectionPanel({
  connectFlash,
  initialStatus,
  onDraftStateChange,
  onSandboxConnectionSelect,
  onStatusChange,
  returnTo,
  sandboxConnectionHref,
  sandboxConnectionReady,
  sandboxConnectionUnavailable,
  workspaceId,
}: CodexConnectionPanelProps) {
  const { applyStatus, check, refresh, status, updateStatus } = useProviderAccessStatus(
    endpoint,
    initialStatus,
    onStatusChange,
  );
  const [methodOverride, setMethodOverride] = useState<CodexCredentialType | null>(null);
  const credentialType = methodOverride ?? status?.credentialType ?? "chatgpt_auth_json";
  const [credential, setCredential] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [deviceFlow, setDeviceFlow] = useState<CodexDeviceFlow | null>(null);
  const activeFlowRef = useRef<string | null>(null);
  const cancelingFlow = useRef(false);
  const currentPoll = useRef<Promise<void> | null>(null);
  const activeFlow =
    deviceFlow?.status === "starting" || deviceFlow?.status === "prompted" ? deviceFlow : null;
  const activeFlowId = activeFlow?.flowId ?? null;
  const activeFlowExpiresAt = activeFlow?.expiresAt;
  const [pendingAction, setPendingAction] = useState<"cancel" | "save" | "start" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const actionInFlightRef = useRef(false);
  const methodRef = useRef<HTMLButtonElement>(null);
  const { pushToast } = useOptionalToast();
  const removal = useProviderRemoval("Codex", status, refresh, actionInFlightRef);
  const keyTest = useProviderKeyTest();
  const isBusy = pendingAction !== null || removal.pending || keyTest.testing;
  // A connected account hides the form, so what it holds can’t be sent or lost.
  const formShown = status?.connected === false;
  useReportCredentialDraft(onDraftStateChange, {
    dirty: formShown && Boolean(credential || expiresOn),
    // Starting a sign-in can take minutes, and leaving loses nothing that was typed.
    pending: isBusy && pendingAction !== "start",
    unsavedCredential: formShown && Boolean(credential.trim()),
  });

  const deviceFlowCallbackUrl = useCallback(
    (flowId: string) => {
      const params = new URLSearchParams({ flowId });
      if (workspaceId) {
        params.set("workspaceId", workspaceId);
      }
      return `/auth/callback/codex?${params.toString()}`;
    },
    [workspaceId],
  );

  const pollDeviceFlow = useCallback(
    async (flowId: string, expiresAt?: string, signal?: AbortSignal) => {
      const finish = () => {
        activeFlowRef.current = null;
        setDeviceFlow(null);
        setError(null);
        pushToast({ priority: "polite", title: "ChatGPT connected for Codex.", tone: "success" });
      };
      const superseded = () =>
        signal?.aborted || cancelingFlow.current || activeFlowRef.current !== flowId;
      try {
        const data = await withAccessDeadline(async (deadlineSignal) =>
          readProviderJson<
            (Omit<CodexConnectionStatus, "checkedAt"> & { connected: true }) | CodexDeviceFlow
          >(
            await fetch(deviceFlowCallbackUrl(flowId), {
              cache: "no-store",
              headers: { Accept: "application/json" },
              signal: signal ? AbortSignal.any([signal, deadlineSignal]) : deadlineSignal,
            }),
          ),
        );
        if (signal?.aborted || activeFlowRef.current !== flowId) return;
        if ("connected" in data && data.connected && data.credentialType === "chatgpt_auth_json") {
          applyStatus({ ...data, checkedAt: new Date().toISOString() });
          finish();
          return;
        }
        if (!("status" in data) || data.flowId !== flowId || data.status === "authenticated") {
          throw new Error();
        }
        if (data.status !== "starting" && data.status !== "prompted") {
          activeFlowRef.current = null;
        }
        setError(null);
        setDeviceFlow(data);
      } catch (err) {
        if (superseded()) return;
        // A lost answer doesn’t end the sign-in, so the next poll asks again.
        if (expiresAt && isUnconfirmedRequest(err) && Date.now() < Date.parse(expiresAt)) return;
        // The sign-in is gone. An earlier poll may have saved it and lost the answer.
        const current = await refresh(true);
        if (superseded()) return;
        if (current?.connected && current.credentialType === "chatgpt_auth_json") {
          finish();
          return;
        }
        activeFlowRef.current = null;
        setDeviceFlow(null);
        setError(providerActionError(err, "Codex", "Couldn’t check ChatGPT sign-in. Start again."));
      }
    },
    [applyStatus, deviceFlowCallbackUrl, pushToast, refresh],
  );

  useEffect(() => {
    if (!activeFlowId) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      if (currentPoll.current || cancelingFlow.current) return;
      const poll = pollDeviceFlow(activeFlowId, activeFlowExpiresAt, controller.signal);
      currentPoll.current = poll;
      void poll.finally(() => {
        if (currentPoll.current === poll) currentPoll.current = null;
      });
    }, 2000);

    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [activeFlowExpiresAt, activeFlowId, pollDeviceFlow]);

  const handleStartChatGptSignIn = async () => {
    if (actionInFlightRef.current || isBusy || activeFlowRef.current) return;
    actionInFlightRef.current = true;
    setPendingAction("start");
    setError(null);
    setDeviceFlow(null);
    try {
      const next =
        returnTo ??
        (typeof window !== "undefined"
          ? `${window.location.pathname}${window.location.search}`
          : "");
      const params = new URLSearchParams({ next });
      if (workspaceId) {
        params.set("workspaceId", workspaceId);
      }
      // Starting creates a sandbox, which can take far longer than an access check.
      const { data, response } = await withAccessDeadline(async (signal) => {
        const response = await fetch(`/auth/codex?${params.toString()}`, {
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal,
        });
        const data = (await response.json().catch(() => null)) as CodexDeviceFlow | null;
        return { data, response };
      }, LONGEST_ROUTE_TIMEOUT_MS);
      if (!response.ok || !data?.flowId || data.status === "error") {
        setError(
          codexSignInDetail(data?.error) ??
            providerActionError(
              new ProviderRequestError(response.status),
              "Codex",
              "Couldn’t start ChatGPT sign-in. Try again.",
              "Check the workspace sandbox connection, then start ChatGPT sign-in again.",
            ),
        );
        return;
      }
      if (data.status === "authenticated") {
        activeFlowRef.current = data.flowId;
        await pollDeviceFlow(data.flowId);
        return;
      }
      if (data.status === "starting" || data.status === "prompted") {
        activeFlowRef.current = data.flowId;
      }
      setDeviceFlow(data);
    } catch {
      setError("Wallie couldn’t confirm that ChatGPT sign-in started. Try again.");
    } finally {
      actionInFlightRef.current = false;
      setPendingAction(null);
    }
  };

  const handleCancelChatGptSignIn = async () => {
    const flowId = activeFlowRef.current;
    if (!flowId || actionInFlightRef.current || isBusy) return;
    actionInFlightRef.current = true;
    cancelingFlow.current = true;
    setPendingAction("cancel");
    setError(null);
    try {
      const data = await withAccessDeadline(async (signal) =>
        readProviderJson<{ canceled: boolean }>(
          await fetch(deviceFlowCallbackUrl(flowId), { method: "DELETE", signal }),
        ),
      );
      if (activeFlowRef.current !== flowId) return;
      if (data.canceled !== true) throw new Error();
      activeFlowRef.current = null;
      setDeviceFlow(null);
      pushToast({ priority: "polite", title: "ChatGPT sign-in canceled.", tone: "neutral" });
    } catch (err) {
      await currentPoll.current;
      if (activeFlowRef.current !== flowId) return;
      activeFlowRef.current = null;
      setDeviceFlow(null);
      setError(providerActionError(err, "Codex", cancellationUnconfirmed));
      await refresh();
    } finally {
      cancelingFlow.current = false;
      actionInFlightRef.current = false;
      setPendingAction(null);
    }
  };

  const cancelDeviceFlowQuietly = useCallback(
    async (flowId: string) => {
      try {
        await fetch(deviceFlowCallbackUrl(flowId), {
          method: "DELETE",
        });
      } catch {
        // Leaving ChatGPT mode should stop local polling even if backend cleanup fails.
      }
    },
    [deviceFlowCallbackUrl],
  );

  const handleCredentialTypeChange = (type: CodexCredentialType) => {
    if (type !== "chatgpt_auth_json" && deviceFlow) {
      const flowId = activeFlowRef.current;
      activeFlowRef.current = null;
      setDeviceFlow(null);
      if (flowId) void cancelDeviceFlowQuietly(flowId);
    }
    // A typed credential belongs to the method it was typed for.
    if (type !== credentialType) {
      setCredential("");
      setExpiresOn("");
    }
    setMethodOverride(type);
    setError(null);
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      credentialType === "chatgpt_auth_json" ||
      actionInFlightRef.current ||
      isBusy ||
      !status ||
      !credential.trim()
    ) {
      return;
    }

    actionInFlightRef.current = true;
    setPendingAction("save");
    setError(null);
    keyTest.setNotice(null);
    try {
      const data = await withAccessDeadline(async (signal) =>
        readProviderJson<CodexConnectionStatus>(
          await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              credential,
              credentialType,
              expiresAt:
                credentialType === "codex_access_token" && expiresOn
                  ? new Date(`${expiresOn}T23:59:59.000Z`).toISOString()
                  : null,
            }),
            signal,
          }),
        ),
      );
      if (data.credentialType !== credentialType || typeof data.checkedAt !== "string") {
        throw new Error();
      }
      applyStatus(data);
      setCredential("");
      const notice = savedKeyNotice(data);
      keyTest.setNotice(notice);
      pushToast({
        priority: "polite",
        title:
          credentialType === "platform_api_key"
            ? notice?.status === "verified"
              ? "OpenAI API key saved and verified."
              : "OpenAI API key saved."
            : "Codex access token saved.",
        tone: "success",
      });
    } catch (err) {
      const isKey = credentialType === "platform_api_key";
      setError(
        providerActionError(
          err,
          "Codex",
          `Wallie couldn’t confirm the ${isKey ? "key" : "token"} was saved. Try again.`,
          isKey
            ? "Enter an OpenAI API key that starts with sk- and has 20–4096 characters."
            : "Enter a Codex access token with 20–4096 characters. Use a future expiration date or leave it blank.",
        ),
      );
    } finally {
      actionInFlightRef.current = false;
      setPendingAction(null);
    }
  };

  const activeType = status?.credentialType;
  const flashText = codexFlashMessage(
    connectFlash,
    activeType === "chatgpt_auth_json" && status?.connected === true,
  );
  const saveDisabled = isBusy || removal.checking || credential.trim().length === 0;
  const chatGptBlocked =
    !workspaceId || !sandboxConnectionReady || sandboxConnectionUnavailable === true;

  const hasCredential = status && (status.connected || status.expired || status.reconnectRequired);

  return (
    <div className="space-y-4">
      {flashText ? (
        <p className="text-[13px] leading-5 text-muted" role="status">
          {flashText}
        </p>
      ) : null}
      {error ? (
        <p className="text-[13px] leading-5 text-danger" role="alert">
          {error}
        </p>
      ) : null}
      {error === cancellationUnconfirmed && status ? (
        <Button className="ui-button min-h-9" onClick={() => void refresh()} type="button">
          Check Codex access
        </Button>
      ) : null}

      {!status ? (
        <ProviderAccessStatusFeedback
          check={check}
          provider="Codex"
          retry={() => void refresh()}
          retryFocusRef={removal.retryFocusRef}
        />
      ) : null}

      {status && !hasCredential ? (
        <ConnectionEvidence label="No credential saved" state="neutral" />
      ) : null}

      {hasCredential ? (
        <CredentialSummary
          title={activeType ? codexCredentialTypeLabel(activeType) : "Codex credential"}
          label={
            status.reconnectRequired
              ? "Reconnect required"
              : status.expired
                ? "Expired"
                : activeType === "chatgpt_auth_json"
                  ? "Connected"
                  : activeType === "codex_access_token"
                    ? "Token saved"
                    : activeType === "platform_api_key"
                      ? "Key saved"
                      : "Credential saved"
          }
          state={
            status.reconnectRequired || status.expired
              ? "attention"
              : activeType === "chatgpt_auth_json"
                ? "linked"
                : "saved"
          }
          meta={statusSecondary(status)}
          actions={
            activeType ? (
              <div className="flex flex-wrap items-center gap-2">
                {activeType === "platform_api_key" && status.connected ? (
                  <ProviderKeyTestButton
                    disabled={isBusy || removal.checking || !!activeFlowId}
                    onClick={() => void keyTest.test({ provider: "codex" })}
                    pending={keyTest.testing}
                  />
                ) : null}
                <ProviderRemovalMenu
                  action={codexRemovalAction(activeType)}
                  disabled={isBusy || !!activeFlowId}
                  label="Codex credential actions"
                  onRequest={removal.request}
                  removal={(current) => {
                    if (!current.credentialType) return null;
                    const type = current.credentialType;
                    const activeAction = codexRemovalAction(type);
                    return {
                      action: activeAction,
                      description:
                        activeAction === "chatgpt"
                          ? "This removes your ChatGPT sign-in from your Wallie account. Sign in again or save another Codex credential to use personal access in new sessions."
                          : `This removes the ${activeAction === "key" ? "key" : "token"} from your Wallie account. Codex sessions you start with personal access will need another credential.`,
                      endpoint,
                      fallbackFocusRef: methodRef,
                      tag: current.credentialTag,
                      onRemoved: () => {
                        setMethodOverride(type);
                        updateStatus((latest) =>
                          latest.credentialTag === current.credentialTag
                            ? { checkedAt: new Date().toISOString(), connected: false }
                            : latest,
                        );
                        setCredential("");
                        setExpiresOn("");
                        setDeviceFlow(null);
                        setError(null);
                        keyTest.setNotice(null);
                      },
                      successMessage:
                        activeAction === "chatgpt"
                          ? "Saved ChatGPT sign-in removed."
                          : activeAction === "key"
                            ? "OpenAI API key removed."
                            : "Codex access token removed.",
                      subject:
                        activeAction === "chatgpt" && current.accountEmail ? (
                          <>
                            <span className="type-secondary block text-muted">ChatGPT sign-in</span>
                            <strong className="block font-semibold text-foreground">
                              {current.accountEmail}
                            </strong>
                          </>
                        ) : undefined,
                      title:
                        activeAction === "chatgpt"
                          ? "Disconnect ChatGPT?"
                          : activeAction === "key"
                            ? "Remove your OpenAI API key?"
                            : "Remove your Codex access token?",
                    };
                  }}
                />
              </div>
            ) : null
          }
        />
      ) : null}
      {hasCredential && activeType !== "chatgpt_auth_json" ? (
        <ProviderKeyVerificationNotice notice={keyTest.notice} />
      ) : null}

      {status && !status.connected ? (
        <>
          <div
            aria-label="Codex credential method"
            className="ui-segmented w-fit flex-wrap"
            role="group"
          >
            <GlassLens value={credentialType} />
            {CREDENTIAL_TYPES.map((type) => (
              <button
                aria-pressed={credentialType === type}
                className="ui-segment"
                disabled={isBusy || removal.checking}
                key={type}
                onClick={() => handleCredentialTypeChange(type)}
                ref={credentialType === type ? methodRef : undefined}
                type="button"
              >
                {credentialType === type ? <span data-glass-highlight="" /> : null}
                {codexCredentialTypeLabel(type)}
              </button>
            ))}
          </div>

          {credentialType === "chatgpt_auth_json" ? (
            <ChatGptSubscriptionControls
              blocked={chatGptBlocked}
              deviceFlow={deviceFlow}
              isBusy={isBusy || removal.checking}
              onCancel={handleCancelChatGptSignIn}
              onSandboxConnectionSelect={onSandboxConnectionSelect}
              onStart={handleStartChatGptSignIn}
              pendingAction={pendingAction}
              sandboxConnectionHref={sandboxConnectionHref}
              sandboxConnectionUnavailable={sandboxConnectionUnavailable}
            />
          ) : (
            <form className="space-y-3" onSubmit={handleSave}>
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-foreground">
                  {codexCredentialTypeLabel(credentialType)}
                </span>
                <input
                  autoComplete="off"
                  className="ui-input font-mono text-[13px]"
                  disabled={isBusy}
                  name="credential"
                  onChange={(event) => setCredential(event.target.value)}
                  placeholder={
                    credentialType === "platform_api_key" ? "sk-…" : "Paste access token…"
                  }
                  spellCheck={false}
                  type="password"
                  value={credential}
                />
              </label>

              {credentialType === "codex_access_token" ? (
                <label className="block max-w-[220px] space-y-1.5">
                  <span className="text-xs font-medium text-foreground">
                    Expiration date (optional)
                  </span>
                  <input
                    className="ui-input"
                    disabled={isBusy}
                    name="expiresOn"
                    onChange={(event) => setExpiresOn(event.target.value)}
                    type="date"
                    value={expiresOn}
                  />
                </label>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs leading-5 text-muted">
                  {credentialType === "codex_access_token" ? (
                    <a
                      className="underline underline-offset-2"
                      href="https://developers.openai.com/codex/enterprise/access-tokens"
                      rel="noreferrer"
                      target="_blank"
                    >
                      Create a Codex access token
                    </a>
                  ) : (
                    <a
                      className="underline underline-offset-2"
                      href="https://platform.openai.com/api-keys"
                      rel="noreferrer"
                      target="_blank"
                    >
                      Create an OpenAI API key
                    </a>
                  )}
                </p>
                <Button className="ui-button-primary" disabled={saveDisabled} type="submit">
                  <ActionButtonLabel
                    idle={`${activeType ? "Replace" : "Save"} ${credentialType === "platform_api_key" ? "API key" : "access token"}`}
                    pending={pendingAction === "save"}
                    pendingLabel={
                      credentialType === "platform_api_key" ? "Saving and checking…" : "Saving…"
                    }
                  />
                </Button>
              </div>
            </form>
          )}
        </>
      ) : null}
      {removal.feedback}
      {removal.dialog}
    </div>
  );
}

function codexRemovalAction(type: CodexCredentialType) {
  return type === "chatgpt_auth_json" ? "chatgpt" : type === "codex_access_token" ? "token" : "key";
}

function statusSecondary(status: CodexConnectionStatus) {
  const isChatGPT = status.credentialType === "chatgpt_auth_json";
  return (
    <>
      {isChatGPT && status.accountEmail ? <span>Signed in as {status.accountEmail}</span> : null}
      {status.expiresAt ? (
        <time className="block" dateTime={status.expiresAt}>
          {status.expired ? "Expired" : "Expires"} {formatDate(status.expiresAt)}
        </time>
      ) : !status.accountEmail && status.updatedAt ? (
        <time dateTime={status.updatedAt}>
          {isChatGPT ? "Connected" : "Saved"} {formatDate(status.updatedAt)}
        </time>
      ) : null}
      {status.reconnectRequired ? (
        <span className="block">Reconnect ChatGPT or choose another Codex credential.</span>
      ) : null}
    </>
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

function codexSignInDetail(message: string | null | undefined) {
  switch (message) {
    case CHATGPT_CODEX_PAYMENT_REQUIRED_MESSAGE:
      return "ChatGPT needs a plan with Codex access. Use an eligible account, a Codex access token or an OpenAI API key.";
    case SANDBOX_PAYMENT_REQUIRED_MESSAGE:
      return "The workspace sandbox provider reported a billing issue. Ask a workspace owner or admin to check it, or use a Codex access token or OpenAI API key.";
    case SANDBOX_TIMEOUT_MESSAGE:
      return "The sign-in sandbox didn’t respond in time. Start ChatGPT sign-in again.";
    default:
      return null;
  }
}

function codexFlashMessage(
  flash: string | null | undefined,
  chatGptConnected: boolean,
): string | null {
  if (!flash) return null;
  switch (flash) {
    case "success":
      return chatGptConnected ? "ChatGPT connected for Codex." : null;
    case "unauthenticated":
      return "Sign in to Wallie, then try connecting Codex again.";
    case "chatgpt_device_required":
      return "Start ChatGPT subscription sign-in from this panel.";
    case "pending":
      return "ChatGPT sign-in isn’t confirmed yet. Check your connection below.";
    case "oauth_unsupported":
      return "Use ChatGPT subscription sign-in, a Codex access token, or an OpenAI API key.";
    default:
      return "Couldn’t complete Codex sign-in. Try again from Provider access.";
  }
}

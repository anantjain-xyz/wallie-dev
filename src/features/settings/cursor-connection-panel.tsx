"use client";

import { useEffect, useRef, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button, ButtonAnchor } from "@/components/ui/button";
import { useOptionalToast } from "@/components/ui/toast";
import { withAccessDeadline } from "@/features/settings/access-request-deadline";
import { ConnectionEvidence, CredentialSummary } from "@/features/settings/connection-evidence";
import {
  isUnconfirmedRequest,
  ProviderAccessStatusFeedback,
  providerActionError,
  readProviderJson,
  useProviderAccessStatus,
} from "@/features/settings/provider-access-status";
import { ProviderRemovalMenu, useProviderRemoval } from "@/features/settings/provider-removal";
import type { CursorAuthFlowStatus, CursorConnectionStatus } from "@/lib/cursor/contracts";

export type { CursorConnectionStatus } from "@/lib/cursor/contracts";

const endpoint = "/api/cursor/connection";
const activeStatuses: CursorAuthFlowStatus[] = ["starting", "processing", "prompted"];

type FlowResponse = {
  expiresAt: string;
  flowId: string;
  loginUrl?: string | null;
  status: CursorAuthFlowStatus;
};

export function CursorConnectionPanel({
  initialStatus,
  onStatusChange,
  workspaceId,
}: {
  initialStatus?: CursorConnectionStatus;
  onStatusChange?: (status: CursorConnectionStatus) => void;
  workspaceId?: string;
}) {
  const { check, receiveExternalStatus, refresh, status, updateStatus } = useProviderAccessStatus(
    endpoint,
    initialStatus,
    onStatusChange,
  );
  const [flow, setFlow] = useState<FlowResponse | null>(null);
  const activeFlow = flow && activeStatuses.includes(flow.status) ? flow : null;
  const activeFlowId = activeFlow?.flowId ?? null;
  const activeFlowExpiresAt = activeFlow?.expiresAt;
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const connectInFlight = useRef(false);
  const popupRef = useRef<Window | null>(null);
  const navigatedTargetRef = useRef<string | null>(null);
  const signInRef = useRef<HTMLButtonElement>(null);
  const receivedStatus = useRef(initialStatus);
  const { pushToast } = useOptionalToast();
  const removal = useProviderRemoval("Cursor", status, refresh, connectInFlight);
  const isBusy = connecting || removal.pending;

  useEffect(() => {
    if (initialStatus && initialStatus !== receivedStatus.current) {
      receiveExternalStatus(initialStatus);
    }
    receivedStatus.current = initialStatus;
  }, [initialStatus, receiveExternalStatus]);

  useEffect(() => () => popupRef.current?.close(), []);

  useEffect(() => {
    if (!activeFlowId) return;
    const controller = new AbortController();
    let checking = false;
    const timer = window.setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const next = await withAccessDeadline(async (signal) =>
          readProviderJson<FlowResponse>(
            await fetch(`${endpoint}?flowId=${encodeURIComponent(activeFlowId)}`, {
              cache: "no-store",
              signal: AbortSignal.any([controller.signal, signal]),
            }),
          ),
        );
        if (controller.signal.aborted) return;
        if (next.flowId !== activeFlowId) throw new Error();
        setFlow(next);
        if (
          activeStatuses.includes(next.status) &&
          next.loginUrl &&
          navigatedTargetRef.current !== `${next.flowId}:${next.loginUrl}` &&
          popupRef.current &&
          !popupRef.current.closed
        ) {
          popupRef.current.location.href = next.loginUrl;
          navigatedTargetRef.current = `${next.flowId}:${next.loginUrl}`;
        }
        if (!activeStatuses.includes(next.status)) {
          window.clearInterval(timer);
          popupRef.current?.close();
          setConnecting(false);
          if (next.status === "authenticated") {
            void refresh();
            pushToast({ priority: "polite", title: "Cursor sign-in completed.", tone: "success" });
          } else if (next.status === "canceled") {
            setNotice("Cursor sign-in was canceled.");
          } else {
            setError(
              next.status === "expired"
                ? "Cursor sign-in expired. Start again."
                : "Cursor sign-in didn’t finish. Start again.",
            );
          }
        }
      } catch (reason) {
        if (controller.signal.aborted) return;
        // A lost answer doesn’t end the sign-in, so the next poll asks again.
        if (
          activeFlowExpiresAt &&
          isUnconfirmedRequest(reason) &&
          Date.now() < Date.parse(activeFlowExpiresAt)
        )
          return;
        window.clearInterval(timer);
        // The sign-in is gone. It may still have saved the credential.
        const current = await refresh(true);
        if (controller.signal.aborted) return;
        popupRef.current?.close();
        setFlow(null);
        setConnecting(false);
        if (current?.connected) {
          pushToast({ priority: "polite", title: "Cursor sign-in completed.", tone: "success" });
          return;
        }
        setError(
          providerActionError(reason, "Cursor", "Couldn’t check Cursor sign-in. Start again."),
        );
      } finally {
        checking = false;
      }
    }, 1_000);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [activeFlowExpiresAt, activeFlowId, pushToast, refresh]);

  const connect = async () => {
    if (isBusy || connectInFlight.current || !status) return;
    connectInFlight.current = true;
    navigatedTargetRef.current = null;
    popupRef.current = window.open(
      "about:blank",
      "wallie-cursor-login",
      "popup,width=720,height=760",
    );
    setConnecting(true);
    setFlow(null);
    setError(null);
    setNotice(null);
    try {
      const data = await withAccessDeadline(async (signal) =>
        readProviderJson<FlowResponse>(
          await fetch(endpoint, {
            body: JSON.stringify({ workspaceId }),
            headers: { "Content-Type": "application/json" },
            method: "POST",
            signal,
          }),
        ),
      );
      if (!data.flowId || !activeStatuses.includes(data.status)) throw new Error();
      setFlow(data);
    } catch (reason) {
      popupRef.current?.close();
      setConnecting(false);
      setError(
        providerActionError(
          reason,
          "Cursor",
          isUnconfirmedRequest(reason)
            ? "Wallie couldn’t confirm that Cursor sign-in started. Try again."
            : "Couldn’t start Cursor sign-in. Try again.",
        ),
      );
    } finally {
      connectInFlight.current = false;
    }
  };

  if (!status) {
    return (
      <ProviderAccessStatusFeedback
        check={check}
        provider="Cursor"
        retry={() => void refresh()}
        retryFocusRef={removal.retryFocusRef}
      />
    );
  }

  const reconnect = status.expired || status.reconnectRequired;
  return (
    <div className="space-y-4">
      {error ? (
        <p className="text-[13px] leading-5 text-danger" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="text-[13px] leading-5 text-muted" role="status">
          {notice}
        </p>
      ) : null}
      {status.connected || reconnect ? (
        <CredentialSummary
          description={
            status.expired
              ? "Cursor access expired. Reconnect to use your plan."
              : reconnect
                ? "Reconnect Cursor to use your plan."
                : undefined
          }
          label={status.expired ? "Expired" : reconnect ? "Reconnect required" : "Connected"}
          meta={
            status.expiresAt ? (
              <time dateTime={status.expiresAt}>
                {status.expired ? "Expired on" : "Access expires"} {formatDate(status.expiresAt)}
              </time>
            ) : null
          }
          state={reconnect ? "attention" : "linked"}
          title={status.accountEmail ?? "Cursor account"}
          actions={
            <ProviderRemovalMenu
              action="cursor"
              disabled={isBusy}
              label="Cursor credential actions"
              onRequest={removal.request}
              removal={(current) =>
                current.connected || current.expired || current.reconnectRequired
                  ? {
                      action: "cursor",
                      description:
                        "This removes your Cursor sign-in from your Wallie account. To use your Cursor plan in new sessions, sign in again.",
                      endpoint,
                      fallbackFocusRef: signInRef,
                      tag: current.credentialTag,
                      onRemoved: () => {
                        updateStatus((latest) =>
                          latest.credentialTag === current.credentialTag
                            ? { checkedAt: new Date().toISOString(), connected: false }
                            : latest,
                        );
                        setFlow(null);
                        setError(null);
                        setNotice(null);
                      },
                      successMessage: "Saved Cursor sign-in removed.",
                      subject: current.accountEmail ? (
                        <>
                          <span className="type-secondary block text-muted">Cursor sign-in</span>
                          <strong className="block font-semibold text-foreground">
                            {current.accountEmail}
                          </strong>
                        </>
                      ) : undefined,
                      title: "Disconnect Cursor?",
                    }
                  : null
              }
            />
          }
        />
      ) : (
        <ConnectionEvidence label="Not connected" state="neutral" />
      )}
      {!status.connected ? (
        <div className="flex flex-wrap items-center gap-2">
          {activeFlowId && flow?.loginUrl ? (
            <ButtonAnchor
              className="ui-button"
              href={flow.loginUrl}
              rel="noreferrer"
              target="_blank"
            >
              Open Cursor sign-in
            </ButtonAnchor>
          ) : null}
          <Button
            className="ui-button-primary"
            disabled={isBusy || removal.checking}
            onClick={() => void connect()}
            ref={signInRef}
            type="button"
          >
            <ActionButtonLabel
              idle={reconnect ? "Reconnect Cursor" : "Sign in with Cursor"}
              pending={connecting}
              pendingLabel={flow?.status === "prompted" ? "Waiting for sign-in…" : "Starting…"}
            />
          </Button>
        </div>
      ) : null}
      {removal.feedback}
      {removal.dialog}
    </div>
  );
}

function formatDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

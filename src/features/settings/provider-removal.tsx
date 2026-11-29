"use client";

import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";

import { ActionMenu } from "@/components/ui/action-menu";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useOptionalToast } from "@/components/ui/toast";
import { withAccessDeadline } from "@/features/settings/access-request-deadline";
import { ConnectionReceipt } from "@/features/settings/connection-evidence";
import {
  providerActionError,
  ProviderRequestError,
} from "@/features/settings/provider-access-status";

const actions = {
  key: {
    actionLabel: "Remove API key",
    cancelLabel: "Keep key",
    pendingLabel: "Removing…",
    errorMessage: "Wallie couldn’t confirm that the key was removed.",
  },
  token: {
    actionLabel: "Remove access token",
    cancelLabel: "Keep token",
    pendingLabel: "Removing…",
    errorMessage: "Wallie couldn’t confirm that the token was removed.",
  },
  chatgpt: {
    actionLabel: "Disconnect ChatGPT",
    cancelLabel: "Keep connection",
    pendingLabel: "Disconnecting…",
    errorMessage: "Wallie couldn’t confirm that ChatGPT was disconnected.",
  },
  cursor: {
    actionLabel: "Disconnect Cursor",
    cancelLabel: "Keep connection",
    pendingLabel: "Disconnecting…",
    errorMessage: "Wallie couldn’t confirm that Cursor was disconnected.",
  },
} as const;

type Removal = {
  action: keyof typeof actions;
  description: ReactNode;
  endpoint: string;
  fallbackFocusRef: RefObject<HTMLElement | null>;
  tag?: string;
  onRemoved: () => void;
  successMessage: string;
  subject?: ReactNode;
  title: ReactNode;
};

type ResolveRemoval<T> = (status: T) => Removal | null;

export function useProviderRemoval<T>(
  provider: string,
  status: T | null,
  refresh: (keepVisible?: boolean) => Promise<T | null>,
  mutationLock: RefObject<boolean>,
) {
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkMessage, setCheckMessage] = useState<string | null>(null);
  const inFlight = useRef(false);
  const recoverFocus = useRef(false);
  const retryFocusRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const { pushToast } = useOptionalToast();

  useEffect(() => {
    if (checking || !recoverFocus.current) return;
    recoverFocus.current = false;
    if (triggerRef.current?.isConnected || document.activeElement !== document.body) return;
    const target = status ? removal?.fallbackFocusRef.current : retryFocusRef.current;
    target?.focus();
  }, [checking, removal, status]);

  async function request(resolve: ResolveRemoval<T>, trigger: HTMLButtonElement | null) {
    if (!status || mutationLock.current) return;
    let next = resolve(status);
    if (!next) return;
    mutationLock.current = true;
    setCheckMessage(null);
    if (!next.tag) {
      setChecking(true);
      const current = await refresh(true);
      setChecking(false);
      next = current ? resolve(current) : null;
      if (!next?.tag) {
        mutationLock.current = false;
        if (current) {
          setCheckMessage(
            next
              ? "Wallie couldn’t identify the saved credential. Check access again before removing it."
              : "That credential is no longer saved.",
          );
        }
        return;
      }
    }
    triggerRef.current = trigger;
    setRemoval(next);
    setError(null);
    setOpen(true);
  }

  function close(nextOpen: boolean) {
    if (nextOpen) return;
    setOpen(false);
    if (!error) {
      mutationLock.current = false;
      return;
    }
    recoverFocus.current = true;
    setChecking(true);
    void refresh(true).finally(() => {
      mutationLock.current = false;
      setChecking(false);
    });
  }

  async function confirm() {
    if (!removal?.tag || !open || error || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const response = await withAccessDeadline((signal) =>
        fetch(removal.endpoint, {
          headers: { "If-Match": `"${removal.tag}"` },
          method: "DELETE",
          signal,
        }),
      );
      if (response.status !== 204) throw new ProviderRequestError(response.status);
      removal.onRemoved();
      setOpen(false);
      mutationLock.current = false;
      pushToast({ priority: "polite", title: removal.successMessage, tone: "success" });
    } catch (error) {
      setError(
        error instanceof ProviderRequestError && error.status === 412
          ? "The saved credential changed. Check access and confirm again before removing it."
          : providerActionError(
              error,
              provider,
              `${actions[removal.action].errorMessage} Check access before trying again.`,
            ),
      );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return {
    checking,
    pending,
    request,
    retryFocusRef,
    feedback:
      checking || checkMessage ? (
        <p className="text-xs leading-5 text-muted" role="status">
          {checking ? "Checking saved access…" : checkMessage}
        </p>
      ) : null,
    dialog: removal ? (
      <DestructiveConfirmationDialog
        actionLabel={error ? null : actions[removal.action].actionLabel}
        cancelLabel={error ? "Close and check access" : actions[removal.action].cancelLabel}
        description={
          <>
            {removal.subject ? <ConnectionReceipt>{removal.subject}</ConnectionReceipt> : null}
            <span className="block [overflow-wrap:anywhere]">{removal.description}</span>
          </>
        }
        errorMessage={error}
        onConfirm={() => void confirm()}
        onOpenChange={close}
        open={open}
        pending={pending}
        pendingLabel={actions[removal.action].pendingLabel}
        restoreFocusRef={{
          get current() {
            return triggerRef.current?.isConnected
              ? triggerRef.current
              : (removal.fallbackFocusRef.current ?? retryFocusRef.current);
          },
        }}
        title={<span className="[overflow-wrap:anywhere]">{removal.title}</span>}
      />
    ) : null,
  };
}

export function ProviderRemovalMenu<T>({
  action,
  disabled,
  label,
  removal,
  onRequest,
}: {
  disabled: boolean;
  label: string;
  removal: ResolveRemoval<T>;
  onRequest: (resolve: ResolveRemoval<T>, trigger: HTMLButtonElement | null) => void;
  action: keyof typeof actions;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <ActionMenu className="size-11 sm:size-9" disabled={disabled} label={label} ref={triggerRef}>
      <DropdownMenuItem
        className="text-danger"
        onSelect={() => onRequest(removal, triggerRef.current)}
      >
        {actions[action].actionLabel}
      </DropdownMenuItem>
    </ActionMenu>
  );
}

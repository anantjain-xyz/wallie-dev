"use client";

import { type ReactNode, type RefObject, useRef, useState } from "react";

import { ActionMenu } from "@/components/ui/action-menu";
import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useOptionalToast } from "@/components/ui/toast";
import {
  providerActionError,
  ProviderRequestError,
} from "@/features/settings/provider-access-status";

const actions = {
  key: {
    actionLabel: "Remove API key",
    cancelLabel: "Keep key",
    pendingLabel: "Removing…",
    errorMessage: "Wallie couldn’t confirm that the key was removed. Try again.",
  },
  token: {
    actionLabel: "Remove access token",
    cancelLabel: "Keep token",
    pendingLabel: "Removing…",
    errorMessage: "Wallie couldn’t confirm that the token was removed. Try again.",
  },
  chatgpt: {
    actionLabel: "Disconnect ChatGPT",
    cancelLabel: "Keep connection",
    pendingLabel: "Disconnecting…",
    errorMessage: "Wallie couldn’t confirm the ChatGPT disconnect. Try again.",
  },
  cursor: {
    actionLabel: "Disconnect Cursor",
    cancelLabel: "Keep connection",
    pendingLabel: "Disconnecting…",
    errorMessage: "Wallie couldn’t confirm the Cursor disconnect. Try again.",
  },
} as const;

type Removal = {
  action: keyof typeof actions;
  description: ReactNode;
  endpoint: string;
  fallbackFocusRef: RefObject<HTMLElement | null>;
  onRemoved: () => void;
  successMessage: string;
  title: ReactNode;
};

export function useProviderRemoval(provider: string) {
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const { pushToast } = useOptionalToast();

  function request(next: Removal, trigger: HTMLButtonElement | null) {
    triggerRef.current = trigger;
    setRemoval(next);
    setError(null);
    setOpen(true);
  }

  async function confirm() {
    if (!removal || !open || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(removal.endpoint, { method: "DELETE" });
      if (response.status !== 204) throw new ProviderRequestError(response.status);
      removal.onRemoved();
      setOpen(false);
      pushToast({ priority: "polite", title: removal.successMessage, tone: "success" });
    } catch (error) {
      setError(providerActionError(error, provider, actions[removal.action].errorMessage));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return {
    pending,
    request,
    dialog: removal ? (
      <DestructiveConfirmationDialog
        actionLabel={actions[removal.action].actionLabel}
        cancelLabel={actions[removal.action].cancelLabel}
        description={<span className="[overflow-wrap:anywhere]">{removal.description}</span>}
        errorMessage={error}
        onConfirm={() => void confirm()}
        onOpenChange={setOpen}
        open={open}
        pending={pending}
        pendingLabel={actions[removal.action].pendingLabel}
        restoreFocusRef={{
          get current() {
            return triggerRef.current?.isConnected
              ? triggerRef.current
              : removal.fallbackFocusRef.current;
          },
        }}
        title={<span className="[overflow-wrap:anywhere]">{removal.title}</span>}
      />
    ) : null,
  };
}

export function ProviderRemovalMenu({
  disabled,
  label,
  removal,
  onRequest,
}: {
  disabled: boolean;
  label: string;
  removal: Removal;
  onRequest: ReturnType<typeof useProviderRemoval>["request"];
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <ActionMenu disabled={disabled} label={label} ref={triggerRef}>
      <DropdownMenuItem
        className="text-danger"
        onSelect={() => onRequest(removal, triggerRef.current)}
      >
        {actions[removal.action].actionLabel}
      </DropdownMenuItem>
    </ActionMenu>
  );
}

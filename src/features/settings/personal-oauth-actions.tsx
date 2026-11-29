"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type ReactNode } from "react";

import { DestructiveConfirmationDialog } from "@/components/ui/destructive-confirmation-dialog";
import { useOptionalToast } from "@/components/ui/toast";
import { withAccessDeadline } from "@/features/settings/access-request-deadline";
import { ConnectionReceipt, quietConnectionAction } from "@/features/settings/connection-evidence";
import type { FactoryOAuthManagementCommand } from "@/lib/factory-oauth/management-contracts";

export function DisconnectPersonalClient({
  describedBy,
  grantId,
  identity,
  metadata,
  name,
  workspaceId,
}: {
  describedBy: string;
  grantId: string;
  identity: string;
  metadata: ReactNode;
  name: string;
  workspaceId: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [checking, checkCurrentConnection] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const focusSection = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { pushToast } = useOptionalToast();

  async function disconnect() {
    if (inFlight.current || error) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await withAccessDeadline(async (signal) => {
        const response = await fetch(`/api/workspaces/${workspaceId}/oauth-clients`, {
          body: JSON.stringify({
            action: "revoke-grant",
            grantId,
          } satisfies FactoryOAuthManagementCommand),
          headers: { "content-type": "application/json" },
          method: "POST",
          signal,
        });
        if (response.status === 401) return "signed-out";
        const receipt = (await response.json().catch(() => null)) as { revoked?: boolean } | null;
        if (!response.ok || receipt?.revoked !== true) throw new Error();
        return "revoked";
      });
      if (result === "signed-out") {
        setError("Sign in to Wallie to disconnect this app.");
        return;
      }
      focusSection.current = true;
      setOpen(false);
      pushToast({ priority: "polite", title: `${name} disconnected.`, tone: "success" });
      router.refresh();
    } catch {
      setError(
        "Wallie couldn’t confirm this app was disconnected. Check the connection before trying again.",
      );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <DestructiveConfirmationDialog
      actionLabel={error ? null : "Disconnect app"}
      cancelLabel={error ? "Close and check connection" : "Keep connection"}
      description={
        <>
          This removes the factory access granted by this connection. Other connections are
          unchanged.
          <ConnectionReceipt>{metadata}</ConnectionReceipt>
        </>
      }
      errorMessage={error}
      onConfirm={() => void disconnect()}
      onOpenChange={(value) => {
        if (value && checking) return;
        setOpen(value);
        if (!value && error) {
          focusSection.current = true;
          checkCurrentConnection(() => router.refresh());
        }
        setError(null);
        if (value) focusSection.current = false;
      }}
      open={open}
      pending={pending}
      pendingLabel="Disconnecting…"
      restoreFocusRef={{
        get current() {
          return focusSection.current
            ? (document
                .getElementById("connected-clients")
                ?.querySelector<HTMLElement>("[data-settings-heading]") ?? null)
            : triggerRef.current;
        },
      }}
      title={<span className="[overflow-wrap:anywhere]">Disconnect {name}?</span>}
      trigger={
        <button
          aria-disabled={checking || undefined}
          aria-describedby={describedBy}
          aria-label={`Disconnect app: ${identity}`}
          className={quietConnectionAction}
          ref={triggerRef}
          type="button"
        >
          Disconnect app
        </button>
      }
    />
  );
}

export function ConnectionSupportDetails({ grantId }: { grantId: string }) {
  const [feedback, setFeedback] = useState("");
  return (
    <details className="type-secondary text-muted">
      <summary className="w-fit cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
        Support details
      </summary>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span>
          Connection ID:{" "}
          <code className="type-code select-all [overflow-wrap:anywhere]">{grantId}</code>
        </span>
        <button
          className="ui-button min-h-9"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(grantId);
              setFeedback("Connection ID copied.");
            } catch {
              setFeedback("Copy failed. Select the connection ID and copy it manually.");
            }
          }}
          type="button"
        >
          Copy connection ID
        </button>
      </div>
      <p role="status">{feedback}</p>
    </details>
  );
}

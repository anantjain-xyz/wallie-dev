"use client";

import { useCallback, useRef, useState } from "react";

import { ActionButtonLabel } from "@/components/ui/action-feedback";
import { Button } from "@/components/ui/button";
import { withAccessDeadline } from "@/features/settings/access-request-deadline";
import { ConnectionEvidence } from "@/features/settings/connection-evidence";
import {
  readProviderKeyVerification,
  type ProviderKeyVerification,
} from "@/lib/agent-credentials/provider-key-check-contracts";

const verifyEndpoint = "/api/provider-access/verify";

/** A verification result, and whether it came from saving the key or from "Test key". */
export type ProviderKeyNotice = ProviderKeyVerification & { origin: "save" | "test" };

/** Which saved key "Test key" re-checks on the server. Never carries the key itself. */
export type ProviderKeyTestRequest =
  | { provider: "claude-code" }
  | { provider: "codex" }
  | { provider: "opencode"; providerId?: string };

/** Read the verification a save response carries, tagged as coming from the save. */
export function savedKeyNotice(data: unknown): ProviderKeyNotice | null {
  const verification = readProviderKeyVerification(
    data && typeof data === "object" ? (data as { verification?: unknown }).verification : null,
  );
  return verification ? { ...verification, origin: "save" } : null;
}

/** An error message the verify route wrote; anything else gets a generic message. */
class KeyTestRouteError extends Error {}

export function useProviderKeyTest() {
  const [notice, setNotice] = useState<ProviderKeyNotice | null>(null);
  const [testing, setTesting] = useState(false);
  const inFlight = useRef(false);

  const test = useCallback(async (request: ProviderKeyTestRequest) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setTesting(true);
    setNotice(null);
    try {
      const verification = await withAccessDeadline(async (signal) => {
        const response = await fetch(verifyEndpoint, {
          body: JSON.stringify(request),
          headers: { "Content-Type": "application/json" },
          method: "POST",
          signal,
        });
        const body: unknown = await response.json().catch(() => null);
        if (response.status === 401) {
          throw new KeyTestRouteError("Sign in to Wallie to test this key.");
        }
        if (!response.ok) {
          const error =
            body && typeof body === "object" ? (body as { error?: unknown }).error : null;
          throw new KeyTestRouteError(typeof error === "string" ? error : "");
        }
        return readProviderKeyVerification(
          body && typeof body === "object"
            ? (body as { verification?: unknown }).verification
            : null,
        );
      });
      if (!verification) throw new Error("");
      setNotice({ ...verification, origin: "test" });
    } catch (error) {
      setNotice({
        checkedAt: new Date().toISOString(),
        message:
          error instanceof KeyTestRouteError && error.message
            ? error.message
            : "Wallie couldn’t run the key test.",
        origin: "test",
        retryable: true,
        status: "unverifiable",
      });
    } finally {
      inFlight.current = false;
      setTesting(false);
    }
  }, []);

  return { notice, setNotice, test, testing };
}

export function ProviderKeyTestButton({
  disabled,
  onClick,
  pending,
}: {
  disabled?: boolean;
  onClick: () => void;
  pending: boolean;
}) {
  return (
    <Button
      className="ui-button min-h-9"
      disabled={disabled || pending}
      onClick={onClick}
      type="button"
    >
      <ActionButtonLabel idle="Test key" pending={pending} pendingLabel="Testing…" />
    </Button>
  );
}

/**
 * The three outcomes of a live key check: verified, rejected (only reachable
 * from "Test key"; a rejected save is shown as the save error), or saved but
 * not verified because the provider could not give a verdict.
 */
export function ProviderKeyVerificationNotice({ notice }: { notice: ProviderKeyNotice | null }) {
  if (!notice) return null;

  if (notice.status === "verified") {
    return (
      <div
        className="type-secondary flex flex-wrap items-center gap-2 rounded-content bg-success-soft p-2 text-success"
        data-key-verification="verified"
        role="status"
      >
        <ConnectionEvidence label="Verified" state="checked" />
        <span>{notice.message}</span>
      </div>
    );
  }

  if (notice.status === "rejected") {
    return (
      <div
        className="space-y-1 rounded-r-content border-l-2 border-danger bg-control-hover p-3"
        data-key-verification="rejected"
      >
        <ConnectionEvidence label="Rejected" state="attention" />
        <p className="type-secondary text-foreground" role="alert">
          {notice.message} Replace the key to keep using personal access.
        </p>
      </div>
    );
  }

  const retryHint = notice.retryable
    ? notice.origin === "save"
      ? " Use Test key to try again."
      : " Try again in a moment."
    : "";
  return (
    <div
      className="space-y-1 rounded-r-content border-l-2 border-border bg-control-hover p-3"
      data-key-verification="unverifiable"
    >
      <ConnectionEvidence label="Not verified" state="unavailable" />
      <p className="type-secondary text-foreground" role="status">
        {notice.origin === "save" ? "Saved, but not verified. " : ""}
        {notice.message}
        {retryHint}
      </p>
    </div>
  );
}

"use client";

import { type RefObject, useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { withAccessDeadline } from "@/features/settings/access-request-deadline";
import { ConnectionEvidence } from "@/features/settings/connection-evidence";
import { isProviderStatusStale } from "@/features/settings/provider-status-cache";

export type ConnectionStatus = {
  checkedAt: string;
  connected: boolean;
  credentialTag?: string;
  updatedAt?: string | null;
};

/** A status date in the reader's locale, and in their time zone unless `timeZone` is given. */
export function formatStatusDate(value: string, timeZone?: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    timeZone,
    year: "numeric",
  });
}

type CheckState = "checking" | "ready" | "unavailable" | "signed-out";

/** What a setup page must know about a credential typed into a connection panel. */
export type CredentialDraftState = {
  dirty: boolean;
  pending: boolean;
  unsavedCredential: boolean;
};

/** Reports the panel's draft to the page that shows it, and a clean one when the panel goes. */
export function useReportCredentialDraft(
  onDraftStateChange: ((state: CredentialDraftState) => void) | undefined,
  { dirty, pending, unsavedCredential }: CredentialDraftState,
) {
  useEffect(() => {
    onDraftStateChange?.({ dirty, pending, unsavedCredential });
  }, [dirty, onDraftStateChange, pending, unsavedCredential]);
  useEffect(
    () => () => onDraftStateChange?.({ dirty: false, pending: false, unsavedCredential: false }),
    [onDraftStateChange],
  );
}

export class ProviderRequestError extends Error {
  constructor(
    readonly status: number,
    /** Wallie's own message for a key the provider rejected (422); never provider text. */
    readonly rejection?: string,
  ) {
    super();
  }
}

/** The answer was lost, late or unreadable, so the request may still have taken effect. */
export function isUnconfirmedRequest(error: unknown) {
  return !(error instanceof ProviderRequestError) || error.status >= 500;
}

export async function readProviderJson<T>(response: Response): Promise<T> {
  if (response.status === 422) {
    const body: unknown = await response.json().catch(() => null);
    const error = body && typeof body === "object" ? (body as { error?: unknown }).error : null;
    throw new ProviderRequestError(422, typeof error === "string" ? error : undefined);
  }
  if (!response.ok) throw new ProviderRequestError(response.status);
  const data: unknown = await response.json();
  if (!data || typeof data !== "object") throw new Error();
  return data as T;
}

export function providerActionError(
  error: unknown,
  provider: string,
  fallback: string,
  invalidInput = fallback,
) {
  if (error instanceof ProviderRequestError) {
    if (error.status === 401) return `Sign in to Wallie to manage ${provider} access.`;
    if (error.status === 400) return invalidInput;
    if (error.status === 422 && error.rejection) return error.rejection;
  }
  return fallback;
}

export function useProviderAccessStatus<T extends ConnectionStatus>(
  endpoint: string,
  initialStatus: T | undefined,
  onStatusChange?: (status: T) => void,
) {
  const [revalidate] = useState(() => isProviderStatusStale(initialStatus?.checkedAt));
  const [lastStatus, setLastStatus] = useState(initialStatus ?? null);
  const latest = useRef(initialStatus ?? null);
  const [check, setCheck] = useState<CheckState>(revalidate ? "checking" : "ready");
  const checkId = useRef(0);
  const onStatusChangeRef = useRef(onStatusChange);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  const adoptStatus = useCallback((next: T) => {
    checkId.current += 1;
    latest.current = next;
    setLastStatus(next);
    setCheck("ready");
  }, []);

  const applyStatus = useCallback(
    (next: T) => {
      adoptStatus(next);
      onStatusChangeRef.current?.(next);
    },
    [adoptStatus],
  );

  const updateStatus = useCallback(
    (update: (current: T) => T) => {
      const current = latest.current;
      if (!current) return;
      const next = update(current);
      if (next !== current) applyStatus(next);
    },
    [applyStatus],
  );

  const receiveExternalStatus = useCallback(
    (next: T) => {
      const current = latest.current;
      if (
        current &&
        (Date.parse(next.checkedAt) < Date.parse(current.checkedAt) ||
          (next.checkedAt === current.checkedAt &&
            next.connected === current.connected &&
            next.credentialTag === current.credentialTag &&
            next.updatedAt === current.updatedAt))
      ) {
        return;
      }
      adoptStatus(next);
    },
    [adoptStatus],
  );

  const refresh = useCallback(
    async (keepVisible = false) => {
      const id = ++checkId.current;
      if (!keepVisible) setCheck("checking");
      try {
        const data = await withAccessDeadline(async (signal) =>
          readProviderJson<T>(await fetch(endpoint, { cache: "no-store", signal })),
        );
        if (typeof data.connected !== "boolean" || typeof data.checkedAt !== "string") {
          throw new Error();
        }
        if (id !== checkId.current) return null;
        applyStatus(data);
        return data;
      } catch (error) {
        if (id === checkId.current) {
          setCheck(
            error instanceof ProviderRequestError && error.status === 401
              ? "signed-out"
              : "unavailable",
          );
        }
        return null;
      }
    },
    [applyStatus, endpoint],
  );

  useEffect(() => {
    if (revalidate) void refresh();
    return () => {
      checkId.current += 1;
    };
  }, [refresh, revalidate]);

  return {
    applyStatus,
    check,
    receiveExternalStatus,
    refresh,
    status: check === "ready" ? lastStatus : null,
    updateStatus,
  };
}

export function ProviderAccessStatusFeedback({
  check,
  provider,
  retry,
  retryFocusRef,
}: {
  check: CheckState;
  provider: string;
  retry: () => void;
  retryFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  if (check === "checking") {
    return <ConnectionEvidence announce label={`Checking ${provider} access…`} state="checking" />;
  }
  const message =
    check === "signed-out"
      ? `Sign in to Wallie to manage ${provider} access.`
      : `Couldn’t check ${provider} access.`;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-content border border-danger/40 bg-control-hover p-3">
      <div className="min-w-0 space-y-1">
        <ConnectionEvidence
          label={check === "signed-out" ? "Signed out" : "Status unavailable"}
          state={check === "signed-out" ? "attention" : "unavailable"}
        />
        <p className="type-secondary text-foreground" role="alert">
          {message}
        </p>
      </div>
      <Button
        className="ui-button-primary min-h-11"
        onClick={retry}
        ref={retryFocusRef}
        type="button"
      >
        Retry status check
      </Button>
    </div>
  );
}

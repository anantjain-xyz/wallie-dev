"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Status } from "@/components/ui/status";
import { isProviderStatusStale } from "@/features/settings/provider-status-cache";

type ConnectionStatus = { checkedAt: string; connected: boolean };
type CheckState = "checking" | "ready" | "unavailable" | "signed-out";

export class ProviderRequestError extends Error {
  constructor(readonly status: number) {
    super();
  }
}

export async function readProviderJson<T>(response: Response): Promise<T> {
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
  const [check, setCheck] = useState<CheckState>(revalidate ? "checking" : "ready");
  const checkId = useRef(0);
  const onStatusChangeRef = useRef(onStatusChange);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  const applyStatus = useCallback((next: T) => {
    setLastStatus(next);
    setCheck("ready");
    onStatusChangeRef.current?.(next);
  }, []);

  const refresh = useCallback(async () => {
    const id = ++checkId.current;
    setCheck("checking");
    try {
      const data = await readProviderJson<T>(await fetch(endpoint, { cache: "no-store" }));
      if (typeof data.connected !== "boolean" || typeof data.checkedAt !== "string") {
        throw new Error();
      }
      if (id === checkId.current) applyStatus(data);
    } catch (error) {
      if (id === checkId.current) {
        setCheck(
          error instanceof ProviderRequestError && error.status === 401
            ? "signed-out"
            : "unavailable",
        );
      }
    }
  }, [applyStatus, endpoint]);

  useEffect(() => {
    if (revalidate) void refresh();
    return () => {
      checkId.current += 1;
    };
  }, [refresh, revalidate]);

  return {
    applyStatus,
    check,
    refresh,
    setLastStatus,
    status: check === "ready" ? lastStatus : null,
  };
}

export function ProviderAccessStatusFeedback({
  check,
  provider,
  retry,
}: {
  check: CheckState;
  provider: string;
  retry: () => void;
}) {
  if (check === "checking") {
    return <Status label={`Checking ${provider} access…`} role="status" value="running" />;
  }
  const message =
    check === "signed-out"
      ? `Sign in to Wallie to manage ${provider} access.`
      : `Couldn’t check ${provider} access.`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-[13px] leading-5 text-danger" role="alert">
        {message}
      </p>
      <button className="ui-button min-h-9" onClick={retry} type="button">
        Retry status check
      </button>
    </div>
  );
}

"use client";

import { useCallback, useRef, useState } from "react";

import { idleActionFeedback, type ActionFeedback } from "@/components/ui/action-feedback";
import {
  LONGEST_ROUTE_TIMEOUT_MS,
  RequestDeadlineError,
  withAccessDeadline,
} from "@/features/settings/access-request-deadline";
import type { FlashMessage } from "@/features/settings/settings-types";
import { workspaceActionError } from "@/features/settings/workspace-action-error";

type ApiActionText<TResponse, TArgs extends unknown[]> =
  | string
  | null
  | ((payload: TResponse, args: TArgs) => string | null);

type ApiActionErrorText<TArgs extends unknown[]> =
  | string
  | ((error: unknown, args: TArgs) => string);

type ApiActionOptions<TResponse, TArgs extends unknown[], TResult> = {
  call: (...args: TArgs) => Promise<Response> | Response;
  errorText: ApiActionErrorText<TArgs>;
  onError?: (message: string, error: unknown, args: TArgs) => Promise<TResult> | TResult;
  onSuccess?: (payload: TResponse, args: TArgs, response: Response) => Promise<TResult> | TResult;
  safeError?: {
    messages?: Readonly<Record<string, string>>;
    unconfirmed?: string;
  };
  setFlashMessage: (message: FlashMessage) => void;
  successText?: ApiActionText<TResponse, TArgs>;
};

class ApiResponseError extends Error {
  constructor(
    readonly status: number,
    readonly payload: { code?: string; error?: string } | null,
    message: string,
  ) {
    super(message);
  }
}

/** Throws `unconfirmed` when the answer to a write does not say whether it happened. */
export async function confirmedResponse(request: Promise<Response>, unconfirmed: string) {
  const response = await request.catch(() => null);
  if (
    !response ||
    response.status >= 500 ||
    (response.ok &&
      !(await response
        .clone()
        .json()
        .catch(() => null)))
  ) {
    throw new Error(unconfirmed);
  }
  return response;
}

/** The server's reason for refusing a write, or `unconfirmed` when it may have happened anyway. */
export function writeErrorMessage(error: unknown, unconfirmed: string) {
  return error instanceof ApiResponseError && error.status < 500 ? error.message : unconfirmed;
}

export async function readResponseJson<T>(response: Response) {
  const payload = (await response.json().catch(() => null)) as
    | (T & {
        code?: string;
        error?: string;
        missing?: string[];
      })
    | null;

  if (!response.ok) {
    const detail =
      Array.isArray(payload?.missing) && payload.missing.length
        ? ` Missing: ${payload.missing.join(", ")}.`
        : "";

    throw new ApiResponseError(
      response.status,
      payload,
      (payload?.error ?? "Request failed.") + detail,
    );
  }

  if (!payload) {
    throw new Error("Empty response. Retry.");
  }

  return payload;
}

function resolveSuccessText<TResponse, TArgs extends unknown[]>(
  successText: ApiActionText<TResponse, TArgs> | undefined,
  payload: TResponse,
  args: TArgs,
) {
  if (typeof successText === "function") {
    return successText(payload, args);
  }

  return successText ?? null;
}

export function useApiAction<TResponse, TArgs extends unknown[] = [], TResult = void>({
  call,
  errorText,
  onError,
  onSuccess,
  safeError,
  setFlashMessage,
  successText,
}: ApiActionOptions<TResponse, TArgs, TResult>) {
  const [isBusy, setIsBusy] = useState(false);
  const [feedback, setFeedback] = useState<ActionFeedback>(idleActionFeedback);
  const inFlightRef = useRef(false);

  const run = useCallback(
    async (...args: TArgs): Promise<TResult | undefined> => {
      // React state does not update until the next render. The ref closes the
      // same-frame gap so rapid clicks can never start duplicate requests.
      if (inFlightRef.current) return undefined;
      inFlightRef.current = true;
      setIsBusy(true);
      setFeedback({ message: null, status: "pending" });

      try {
        const { payload, response } = await withAccessDeadline(async () => {
          const response = await call(...args);
          return { payload: await readResponseJson<TResponse>(response), response };
        }, LONGEST_ROUTE_TIMEOUT_MS);
        const result = await onSuccess?.(payload, args, response);
        const message = resolveSuccessText(successText, payload, args);

        if (message) {
          setFlashMessage({ kind: "success", text: message });
        }

        setFeedback({ message, status: "success" });

        return result;
      } catch (error) {
        const fallback = typeof errorText === "function" ? errorText(error, args) : errorText;
        let message = error instanceof Error && error.message ? error.message : fallback;
        if (safeError) {
          if (error instanceof ApiResponseError) {
            const key = error.payload?.code ?? error.payload?.error;
            message =
              workspaceActionError(error.status, error.payload) ??
              (typeof key === "string" &&
              safeError.messages &&
              Object.hasOwn(safeError.messages, key)
                ? safeError.messages[key]
                : undefined) ??
              (error.status >= 500 ? safeError.unconfirmed : undefined) ??
              fallback;
          } else {
            message =
              safeError.unconfirmed ??
              (error instanceof RequestDeadlineError ? error.message : fallback);
          }
        }

        setFlashMessage({ kind: "error", text: message });
        setFeedback({ message, status: "error" });
        return onError?.(message, error, args);
      } finally {
        inFlightRef.current = false;
        setIsBusy(false);
      }
    },
    [call, errorText, onError, onSuccess, safeError, setFlashMessage, successText],
  );

  return { feedback, isBusy, run };
}

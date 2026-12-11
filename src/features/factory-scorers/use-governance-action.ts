"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { z } from "zod";

import type { FlashMessage } from "@/features/settings/settings-types";
import { useApiAction } from "@/features/settings/use-api-action";
import { useSavedValue } from "@/features/settings/use-saved-value";

/**
 * Runs one scorer or evaluation governance command. A saved command unlocks
 * the control as soon as the response arrives: `current` shows the revision it
 * returned while the page refreshes in the background, so the next command
 * sends the right expected revision.
 */
export function useGovernanceAction<
  Command extends { action: string },
  Result extends { action: string },
  Current = undefined,
>({
  endpoint,
  response,
  successText,
  current: server,
  savedCurrent,
}: {
  endpoint: string;
  response: z.ZodType<Result>;
  successText: string;
  current?: Current;
  /** The value a successful command saved, if it changes `current`. */
  savedCurrent?: (result: Result) => Current | undefined;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<FlashMessage | null>(null);
  const [conflict, setConflict] = useState(false);
  const [reloading, startReload] = useTransition();
  const [current, save] = useSavedValue(server as Current);
  const action = useApiAction<unknown, [Command], Result>({
    async call(command) {
      const result = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      if (result.status === 409) setConflict(true);
      return result;
    },
    onSuccess(payload, [command]) {
      const result = response.safeParse(payload);
      if (!result.success || result.data.action !== command.action)
        throw new Error("Could not read the saved scorer action.");
      const next = savedCurrent?.(result.data);
      save(next === undefined ? current : next);
      return result.data;
    },
    errorText: "Could not apply the scorer action.",
    setFlashMessage: setMessage,
    successText,
  });
  return {
    ...action,
    current,
    message,
    setMessage,
    conflict,
    busy: action.isBusy || reloading,
    reload() {
      setConflict(false);
      startReload(() => router.refresh());
    },
  };
}

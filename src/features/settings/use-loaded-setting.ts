"use client";

import { useEffect, useEffectEvent, useState } from "react";

import type { FlashMessage } from "@/features/settings/settings-types";
import { readResponseJson } from "@/features/settings/use-api-action";

/** Loads a setting's saved value when its form opens, and again on `reload`. */
export function useLoadedSetting({
  errorText,
  onLoaded,
  setMessage,
  url,
}: {
  errorText: string | ((error: unknown) => string);
  /** Receives the response body. Throw to report an invalid one as a failed load. */
  onLoaded: (payload: unknown) => void;
  setMessage: (message: FlashMessage | null) => void;
  /** Null when the form already has its value. */
  url: string | null;
}) {
  const [loadRevision, setLoadRevision] = useState(0);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    url ? "loading" : "ready",
  );

  const load = useEffectEvent(async (url: string, signal: AbortSignal) => {
    try {
      const payload = await readResponseJson<unknown>(
        await fetch(url, { cache: "no-store", signal }),
      );
      if (signal.aborted) return;
      onLoaded(payload);
      setLoadState("ready");
    } catch (error) {
      if (signal.aborted) return;
      setLoadState("error");
      setMessage({
        kind: "error",
        text: typeof errorText === "function" ? errorText(error) : errorText,
      });
    }
  });

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void load(url, controller.signal);
    return () => controller.abort();
  }, [loadRevision, url]);

  function reload() {
    setLoadState("loading");
    setMessage(null);
    setLoadRevision((revision) => revision + 1);
  }

  return { loadState, reload };
}
